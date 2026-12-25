import { getConfiguredAdminIds } from '#/lib/auth'
import { getDb } from '#/lib/db'
import {
  buildOpenUptimeCard,
  fetchCurrentOncallUsers,
  notifyGroup,
  notifyUser,
  syncUserBadge,
} from '#/lib/dootask-server'
import { executeProbe } from '#/lib/prober'
import {
  countUnresolvedIncidents,
  ensureAutoIncidentForMonitor,
  resolveAutoIncidentsForMonitor,
} from '#/lib/repo/incidents'
import {
  listDueMonitorsForScheduler,
  listMonitors,
  recordProbeResult,
} from '#/lib/repo/monitors'
import { getAlertSettings, getKnownAdminIds } from '#/lib/repo/settings'
import type { Incident, Monitor } from '#/lib/types'

function hasAlertSent(dedupKey: string): boolean {
  const db = getDb()
  const row = db
    .prepare('SELECT 1 FROM alert_logs WHERE dedup_key = ?')
    .get(dedupKey)
  return Boolean(row)
}

function markAlertSent(params: {
  dedupKey: string
  alertType: string
  monitorId?: string | null
  incidentId?: string | null
}): void {
  const db = getDb()
  db.prepare(
    `INSERT OR IGNORE INTO alert_logs (dedup_key, alert_type, monitor_id, incident_id, sent_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    params.dedupKey,
    params.alertType,
    params.monitorId ?? null,
    params.incidentId ?? null,
    new Date().toISOString(),
  )
}

export async function refreshAllUserBadges(
  extraUserIds: Array<number> = [],
): Promise<void> {
  const settings = getAlertSettings()
  const count = countUnresolvedIncidents()
  const targets = new Set<number>([
    ...getConfiguredAdminIds(),
    ...getKnownAdminIds(),
    ...settings.recipientUsers.map((u) => u.userid),
    ...extraUserIds.filter((id) => Number.isInteger(id) && id > 0),
  ])

  for (const uid of targets) {
    try {
      await syncUserBadge(uid, count)
    } catch {
      // ignore badge sync errors
    }
  }
}

async function resolveAlertTargets(operatorToken: string | null): Promise<{
  userIds: Array<number>
  groupIds: Array<number>
}> {
  const settings = getAlertSettings()
  const userIds = new Set<number>(settings.recipientUsers.map((u) => u.userid))
  const groupIds = new Set<number>(
    settings.recipientGroups.map((g) => g.dialogId),
  )

  if (settings.oncallEnabled) {
    const oncallUsers = await fetchCurrentOncallUsers(
      settings.oncallBaseUrl,
      settings.oncallScheduleSlug,
      operatorToken,
    )
    for (const u of oncallUsers) {
      if (u.userid > 0) userIds.add(u.userid)
    }
  }

  // Fallback to configured/known admins if no explicit recipient configured
  if (userIds.size === 0 && groupIds.size === 0) {
    for (const id of [...getConfiguredAdminIds(), ...getKnownAdminIds()]) {
      if (id > 0) userIds.add(id)
    }
  }

  return {
    userIds: Array.from(userIds),
    groupIds: Array.from(groupIds),
  }
}

async function dispatchAlertMarkdown(
  md: string,
  operatorToken: string | null,
): Promise<number> {
  const { userIds, groupIds } = await resolveAlertTargets(operatorToken)
  let delivered = 0
  for (const uid of userIds) {
    const ok = await notifyUser(uid, md, operatorToken)
    if (ok) delivered += 1
  }
  for (const gid of groupIds) {
    const ok = await notifyGroup(gid, md, operatorToken)
    if (ok) delivered += 1
  }
  return delivered
}

export async function dispatchFlipAlerts(params: {
  monitor: Monitor
  incident: Incident
  kind: 'down' | 'recovered'
  operatorToken: string | null
}): Promise<number> {
  const settings = getAlertSettings()
  if (!settings.enabled) return 0

  const timeStr = new Date().toLocaleString('zh-CN', { hour12: false })
  let md: string

  if (params.kind === 'down') {
    md = [
      `**【服务宕机告警】${params.monitor.name}**`,
      `- **所属分组**：${params.monitor.groupName}`,
      `- **探针类型**：${params.monitor.type.toUpperCase()}`,
      `- **异常摘要**：${params.monitor.lastError || params.incident.errorDetail || '探测连续失败'}`,
      `- **触发时间**：${timeStr}`,
      '',
      buildOpenUptimeCard(
        { tab: 'incidents', incidentId: params.incident.id },
        '查看故障详情并处置',
      ),
    ].join('\n')
  } else {
    const mttrMin =
      params.incident.mttrSeconds !== null
        ? Math.max(1, Math.round(params.incident.mttrSeconds / 60))
        : 1
    md = [
      `**【服务已恢复】${params.monitor.name}**`,
      `- **所属分组**：${params.monitor.groupName}`,
      `- **恢复耗时 (MTTR)**：约 ${mttrMin} 分钟`,
      `- **当前延迟**：${params.monitor.lastLatencyMs ?? 0} ms`,
      `- **恢复时间**：${timeStr}`,
      '',
      buildOpenUptimeCard(
        { tab: 'incidents', incidentId: params.incident.id },
        '查看恢复记录与复盘',
      ),
    ].join('\n')
  }

  return dispatchAlertMarkdown(md, params.operatorToken)
}

export function matchSslAlertTier(
  daysRemaining: number | null,
  tiers: Array<number> = [30, 14, 7],
): string | null {
  if (daysRemaining === null || !Number.isFinite(daysRemaining)) return null
  if (daysRemaining <= 0) return 'expired'
  const sortedAsc = [...tiers].sort((a, b) => a - b)
  for (const tier of sortedAsc) {
    if (daysRemaining <= tier) return `d${tier}`
  }
  return null
}

export async function checkAndSendSslAlert(
  monitor: Monitor,
  operatorToken: string | null = null,
): Promise<boolean> {
  const settings = getAlertSettings()
  if (!settings.enabled || !settings.sslAlertEnabled) return false

  const tier = matchSslAlertTier(monitor.sslDaysRemaining, settings.sslAlertDays)
  if (!tier) return false

  const expDay = monitor.sslExpiresAt?.slice(0, 10) ?? 'unknown'
  const dedupKey = `ssl:${monitor.id}:${tier}:${expDay}`
  if (hasAlertSent(dedupKey)) return false

  markAlertSent({
    dedupKey,
    alertType: 'ssl_expiry',
    monitorId: monitor.id,
  })

  const days = monitor.sslDaysRemaining ?? 0
  const headline =
    days <= 0
      ? `【SSL 证书已过期】${monitor.name}`
      : `【SSL 证书即将到期】${monitor.name}（剩余 ${days} 天）`

  const md = [
    `**${headline}**`,
    `- **监控分组**：${monitor.groupName}`,
    `- **到期时间**：${expDay}`,
    ...(monitor.sslIssuer ? [`- **签发机构**：${monitor.sslIssuer}`] : []),
    '',
    buildOpenUptimeCard({ monitorId: monitor.id }, '查看服务监控详情'),
  ].join('\n')

  await dispatchAlertMarkdown(md, operatorToken)
  return true
}

/** 对指定监控项执行一次完整探测并处理状态翻转、故障自动建单/恢复、SSL 告警与角标同步 */
export async function probeAndHandleMonitor(
  monitor: Monitor,
  operatorToken: string | null = null,
): Promise<{
  monitor: Monitor
  flippedToDown: boolean
  flippedToUp: boolean
  incident: Incident | null
}> {
  const outcome = await executeProbe(monitor)
  const recorded = recordProbeResult(monitor.id, outcome)
  if (!recorded) {
    return { monitor, flippedToDown: false, flippedToUp: false, incident: null }
  }

  let incident: Incident | null = null

  if (recorded.flippedToDown) {
    const ensured = ensureAutoIncidentForMonitor({
      monitorId: recorded.monitor.id,
      monitorName: recorded.monitor.name,
      errorDetail: outcome.message,
    })
    incident = ensured.incident
    if (ensured.created) {
      await dispatchFlipAlerts({
        monitor: recorded.monitor,
        incident: ensured.incident,
        kind: 'down',
        operatorToken,
      })
    }
    await refreshAllUserBadges()
  } else if (recorded.flippedToUp) {
    const resolved = resolveAutoIncidentsForMonitor(recorded.monitor.id)
    if (resolved.length > 0) {
      incident = resolved[0]
      await dispatchFlipAlerts({
        monitor: recorded.monitor,
        incident: resolved[0],
        kind: 'recovered',
        operatorToken,
      })
    }
    await refreshAllUserBadges()
  }

  if (recorded.monitor.sslDaysRemaining !== null) {
    await checkAndSendSslAlert(recorded.monitor, operatorToken)
  }

  return {
    monitor: recorded.monitor,
    flippedToDown: recorded.flippedToDown,
    flippedToUp: recorded.flippedToUp,
    incident,
  }
}

export interface ProbeTickResult {
  probed: number
  flippedDown: number
  flippedUp: number
  sslAlerts: number
}

/** 后台每分钟调度入口：限流并发（最多 5 并发），绝不阻塞事件循环 */
export async function runProbeTick(): Promise<ProbeTickResult> {
  const due = listDueMonitorsForScheduler()
  let probed = 0
  let flippedDown = 0
  let flippedUp = 0
  let sslAlerts = 0

  const CONCURRENCY = 5
  for (let i = 0; i < due.length; i += CONCURRENCY) {
    const batch = due.slice(i, i + CONCURRENCY)
    const results = await Promise.all(
      batch.map((m) =>
        probeAndHandleMonitor(m, null).catch(() => null),
      ),
    )
    for (const r of results) {
      if (!r) continue
      probed += 1
      if (r.flippedToDown) flippedDown += 1
      if (r.flippedToUp) flippedUp += 1
    }
  }

  // Also scan SSL expiry across all active non-paused monitors
  const { items } = listMonitors()
  for (const m of items) {
    if (!m.paused && m.sslDaysRemaining !== null && m.sslDaysRemaining <= 30) {
      const sent = await checkAndSendSslAlert(m, null).catch(() => false)
      if (sent) sslAlerts += 1
    }
  }

  return { probed, flippedDown, flippedUp, sslAlerts }
}

export async function sendTestAlert(
  userid: number,
  operatorToken: string | null,
): Promise<boolean> {
  const md = [
    '**【服务巡检测试告警】DooTask 机器人告警通道已连通**',
    '- **说明**：当监控项状态翻转（正常→异常 / 异常→恢复）或 HTTPS 证书进入 30 / 14 / 7 天到期阈值时，系统将自动推送告警卡片至指定成员/群组。',
    '- **角标同步**：插件菜单角标将实时反映当前未解决的故障事件数量。',
    '',
    buildOpenUptimeCard({ tab: 'monitors' }, '打开服务巡检总览'),
  ].join('\n')
  return notifyUser(userid, md, operatorToken)
}
