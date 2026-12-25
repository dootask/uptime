import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import type {
  CheckStatus,
  DailyStat,
  DnsRecordType,
  HeartbeatBar,
  HttpMethod,
  Monitor,
  MonitorDetail,
  MonitorKpi,
  MonitorStatus,
  MonitorType,
} from '#/lib/types'
import { countUnresolvedIncidents, listIncidentsByMonitor } from '#/lib/repo/incidents'

interface MonitorRow {
  id: string
  name: string
  group_name: string
  type: MonitorType
  target: string
  method: HttpMethod
  expected_status: number
  keyword: string
  headers_json: string
  dns_record_type: DnsRecordType
  dns_expected: string
  heartbeat_token: string | null
  interval_sec: number
  timeout_ms: number
  retry_threshold: number
  paused: number
  demo_mode: number
  status: MonitorStatus
  consecutive_failures: number
  last_latency_ms: number | null
  last_checked_at: string | null
  last_error: string
  ssl_days_remaining: number | null
  ssl_expires_at: string | null
  ssl_issuer: string | null
  created_by: number
  created_at: string
  updated_at: string
}

interface CheckRow {
  id: number
  monitor_id: string
  status: CheckStatus
  latency_ms: number
  status_code: number | null
  message: string
  checked_at: string
}

interface DailyRow {
  monitor_id: string
  stat_date: string
  total_checks: number
  up_checks: number
  degraded_checks: number
  down_checks: number
  avg_latency_ms: number
  downtime_minutes: number
}

function safeParseHeaders(raw: string): Record<string, string> {
  try {
    const obj = JSON.parse(raw) as unknown
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (k.trim() && typeof v === 'string') {
        out[k.trim()] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

function isoDateDaysAgo(days: number): string {
  const d = new Date()
  d.setUTCHours(0, 0, 0, 0)
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

function hydrateMonitor(row: MonitorRow): Monitor {
  const db = getDb()

  // Recent 30 checks (ascending by checked_at for left-to-right bars)
  const checksDesc = db
    .prepare(
      `SELECT id, monitor_id, status, latency_ms, status_code, message, checked_at
       FROM monitor_checks
       WHERE monitor_id = ?
       ORDER BY checked_at DESC, id DESC
       LIMIT 30`,
    )
    .all(row.id) as Array<CheckRow>

  const recentHeartbeats: Array<HeartbeatBar> = checksDesc
    .reverse()
    .map((c) => ({
      id: c.id,
      status: c.status,
      latencyMs: c.latency_ms,
      statusCode: c.status_code,
      message: c.message,
      checkedAt: c.checked_at,
    }))

  // 24h uptime from monitor_checks
  const since24h = new Date(Date.now() - 86_400_000).toISOString()
  const stats24h = db
    .prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status != 'down' THEN 1 ELSE 0 END) as ok_cnt,
        AVG(CASE WHEN latency_ms > 0 THEN latency_ms ELSE NULL END) as avg_lat
       FROM monitor_checks
       WHERE monitor_id = ? AND checked_at >= ?`,
    )
    .get(row.id, since24h) as {
    total: number
    ok_cnt: number | null
    avg_lat: number | null
  }

  // 30d uptime from monitor_daily_stats
  const since30d = isoDateDaysAgo(29)
  const stats30d = db
    .prepare(
      `SELECT
        SUM(total_checks) as total,
        SUM(up_checks + degraded_checks) as ok_cnt,
        AVG(CASE WHEN avg_latency_ms > 0 THEN avg_latency_ms ELSE NULL END) as avg_lat
       FROM monitor_daily_stats
       WHERE monitor_id = ? AND stat_date >= ?`,
    )
    .get(row.id, since30d) as {
    total: number | null
    ok_cnt: number | null
    avg_lat: number | null
  }

  const uptime24h =
    stats24h.total > 0
      ? Number((((stats24h.ok_cnt ?? 0) / stats24h.total) * 100).toFixed(2))
      : row.status === 'down'
        ? 0
        : 100

  const uptime30d =
    (stats30d.total ?? 0) > 0
      ? Number(
          (((stats30d.ok_cnt ?? 0) / (stats30d.total ?? 1)) * 100).toFixed(2),
        )
      : uptime24h

  const avgLatencyMs = Math.round(
    stats24h.avg_lat ?? stats30d.avg_lat ?? row.last_latency_ms ?? 0,
  )

  return {
    id: row.id,
    name: row.name,
    groupName: row.group_name,
    type: row.type,
    target: row.target,
    method: row.method,
    expectedStatus: row.expected_status,
    keyword: row.keyword,
    headers: safeParseHeaders(row.headers_json),
    dnsRecordType: row.dns_record_type,
    dnsExpected: row.dns_expected,
    heartbeatToken: row.heartbeat_token,
    intervalSec: row.interval_sec,
    timeoutMs: row.timeout_ms,
    retryThreshold: row.retry_threshold,
    paused: Boolean(row.paused),
    demoMode: Boolean(row.demo_mode),
    status: row.paused ? 'paused' : row.status,
    consecutiveFailures: row.consecutive_failures,
    lastLatencyMs: row.last_latency_ms,
    lastCheckedAt: row.last_checked_at,
    lastError: row.last_error,
    sslDaysRemaining: row.ssl_days_remaining,
    sslExpiresAt: row.ssl_expires_at,
    sslIssuer: row.ssl_issuer,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    avgLatencyMs,
    uptime24h,
    uptime30d,
    recentHeartbeats,
  }
}

export function listMonitors(filters?: {
  status?: string
  type?: string
  group?: string
  keyword?: string
}): { items: Array<Monitor>; kpi: MonitorKpi; groups: Array<string> } {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM monitors ORDER BY created_at ASC')
    .all() as Array<MonitorRow>

  const all = rows.map(hydrateMonitor)
  const groups = Array.from(new Set(all.map((m) => m.groupName))).sort((a, b) =>
    a.localeCompare(b, 'zh-CN'),
  )

  const total = all.length
  const up = all.filter(
    (m) => !m.paused && (m.status === 'up' || m.status === 'degraded'),
  ).length
  const down = all.filter((m) => !m.paused && m.status === 'down').length
  const paused = all.filter((m) => m.paused).length
  const expiringSslCount = all.filter(
    (m) => m.sslDaysRemaining !== null && m.sslDaysRemaining <= 30,
  ).length
  const avgUptime30d =
    total > 0
      ? Number(
          (all.reduce((sum, m) => sum + m.uptime30d, 0) / total).toFixed(2),
        )
      : 100

  let filtered = all
  if (filters?.status && filters.status !== 'all') {
    filtered = filtered.filter((m) => m.status === filters.status)
  }
  if (filters?.type && filters.type !== 'all') {
    filtered = filtered.filter((m) => m.type === filters.type)
  }
  if (filters?.group && filters.group !== 'all') {
    filtered = filtered.filter((m) => m.groupName === filters.group)
  }
  if (filters?.keyword?.trim()) {
    const q = filters.keyword.trim().toLowerCase()
    filtered = filtered.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.target.toLowerCase().includes(q) ||
        m.groupName.toLowerCase().includes(q),
    )
  }

  return {
    items: filtered,
    groups,
    kpi: {
      total,
      up,
      down,
      paused,
      avgUptime30d,
      expiringSslCount,
      unresolvedIncidents: countUnresolvedIncidents(),
    },
  }
}

export function getMonitorById(id: string): Monitor | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM monitors WHERE id = ?')
    .get(id) as MonitorRow | undefined
  return row ? hydrateMonitor(row) : null
}

export function getMonitorByHeartbeatToken(token: string): Monitor | null {
  if (!token.trim()) return null
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM monitors WHERE heartbeat_token = ?')
    .get(token.trim()) as MonitorRow | undefined
  return row ? hydrateMonitor(row) : null
}

export function getMonitorDailyStats(
  monitorId: string,
  days = 90,
): Array<DailyStat> {
  const db = getDb()
  const startDate = isoDateDaysAgo(days - 1)
  const rows = db
    .prepare(
      `SELECT * FROM monitor_daily_stats
       WHERE monitor_id = ? AND stat_date >= ?
       ORDER BY stat_date ASC`,
    )
    .all(monitorId, startDate) as Array<DailyRow>

  const map = new Map(rows.map((r) => [r.stat_date, r]))
  const out: Array<DailyStat> = []

  for (let i = days - 1; i >= 0; i--) {
    const d = isoDateDaysAgo(i)
    const r = map.get(d)
    if (!r || r.total_checks <= 0) {
      out.push({
        date: d,
        totalChecks: 0,
        upChecks: 0,
        degradedChecks: 0,
        downChecks: 0,
        uptimePct: 100,
        avgLatencyMs: 0,
        downtimeMinutes: 0,
        status: 'none',
      })
      continue
    }
    const okChecks = r.up_checks + r.degraded_checks
    const uptimePct = Number(((okChecks / r.total_checks) * 100).toFixed(2))
    let status: DailyStat['status'] = 'up'
    if (r.down_checks > 0 && uptimePct < 99.0) {
      status = 'down'
    } else if (r.down_checks > 0 || r.degraded_checks > 0) {
      status = 'degraded'
    }
    out.push({
      date: d,
      totalChecks: r.total_checks,
      upChecks: r.up_checks,
      degradedChecks: r.degraded_checks,
      downChecks: r.down_checks,
      uptimePct,
      avgLatencyMs: Math.round(r.avg_latency_ms),
      downtimeMinutes: Number(r.downtime_minutes.toFixed(1)),
      status,
    })
  }
  return out
}

export function getMonitorDetail(id: string): MonitorDetail | null {
  const mon = getMonitorById(id)
  if (!mon) return null
  const db = getDb()
  const checks = (
    db
      .prepare(
        `SELECT id, monitor_id, status, latency_ms, status_code, message, checked_at
         FROM monitor_checks
         WHERE monitor_id = ?
         ORDER BY checked_at DESC, id DESC
         LIMIT 60`,
      )
      .all(id) as Array<CheckRow>
  ).map((c) => ({
    id: c.id,
    status: c.status,
    latencyMs: c.latency_ms,
    statusCode: c.status_code,
    message: c.message,
    checkedAt: c.checked_at,
  }))

  return {
    ...mon,
    checks,
    dailyStats: getMonitorDailyStats(id, 90),
    recentIncidents: listIncidentsByMonitor(id, 10),
  }
}

export interface CreateMonitorInput {
  name: string
  groupName?: string
  type: MonitorType
  target: string
  method?: HttpMethod
  expectedStatus?: number
  keyword?: string
  headers?: Record<string, string>
  dnsRecordType?: DnsRecordType
  dnsExpected?: string
  intervalSec?: number
  timeoutMs?: number
  retryThreshold?: number
  paused?: boolean
}

const VALID_INTERVALS = new Set([60, 180, 300, 600])

export function createMonitor(
  input: CreateMonitorInput,
  createdBy: number,
): Monitor {
  const db = getDb()
  const id = `mon_${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()
  const intervalSec = VALID_INTERVALS.has(Number(input.intervalSec))
    ? Number(input.intervalSec)
    : 60
  const timeoutMs = Math.min(
    30_000,
    Math.max(1000, Number(input.timeoutMs) || 5000),
  )
  const retryThreshold = Math.min(
    10,
    Math.max(1, Number(input.retryThreshold) || 2),
  )
  const heartbeatToken =
    input.type === 'heartbeat'
      ? `hb_${crypto.randomBytes(12).toString('hex')}`
      : null

  db.prepare(
    `INSERT INTO monitors (
      id, name, group_name, type, target, method, expected_status, keyword,
      headers_json, dns_record_type, dns_expected, heartbeat_token,
      interval_sec, timeout_ms, retry_threshold, paused, demo_mode, status,
      consecutive_failures, last_latency_ms, last_checked_at, last_error,
      created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, NULL, NULL, '', ?, ?, ?)`,
  ).run(
    id,
    input.name.trim(),
    input.groupName?.trim() || '核心业务',
    input.type,
    input.target.trim(),
    input.method ?? 'GET',
    Number(input.expectedStatus) || 200,
    input.keyword?.trim() ?? '',
    JSON.stringify(input.headers ?? {}),
    input.dnsRecordType ?? 'A',
    input.dnsExpected?.trim() ?? '',
    heartbeatToken,
    intervalSec,
    timeoutMs,
    retryThreshold,
    input.paused ? 1 : 0,
    input.paused ? 'paused' : 'pending',
    createdBy,
    now,
    now,
  )

  return getMonitorById(id)!
}

export function updateMonitor(
  id: string,
  patch: Partial<CreateMonitorInput> & { demoMode?: boolean },
): Monitor | null {
  const existing = getMonitorById(id)
  if (!existing) return null

  const db = getDb()
  const now = new Date().toISOString()
  const nextType = patch.type ?? existing.type
  const nextPaused = patch.paused ?? existing.paused
  const nextStatus: MonitorStatus = nextPaused
    ? 'paused'
    : existing.status === 'paused'
      ? 'pending'
      : existing.status
  const intervalSec =
    patch.intervalSec !== undefined && VALID_INTERVALS.has(Number(patch.intervalSec))
      ? Number(patch.intervalSec)
      : existing.intervalSec
  const timeoutMs =
    patch.timeoutMs !== undefined
      ? Math.min(30_000, Math.max(1000, Number(patch.timeoutMs) || 5000))
      : existing.timeoutMs
  const retryThreshold =
    patch.retryThreshold !== undefined
      ? Math.min(10, Math.max(1, Number(patch.retryThreshold) || 2))
      : existing.retryThreshold

  const heartbeatToken =
    nextType === 'heartbeat'
      ? existing.heartbeatToken || `hb_${crypto.randomBytes(12).toString('hex')}`
      : null

  db.prepare(
    `UPDATE monitors SET
      name = ?,
      group_name = ?,
      type = ?,
      target = ?,
      method = ?,
      expected_status = ?,
      keyword = ?,
      headers_json = ?,
      dns_record_type = ?,
      dns_expected = ?,
      heartbeat_token = ?,
      interval_sec = ?,
      timeout_ms = ?,
      retry_threshold = ?,
      paused = ?,
      demo_mode = ?,
      status = ?,
      updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name?.trim() || existing.name,
    patch.groupName?.trim() || existing.groupName,
    nextType,
    patch.target?.trim() || existing.target,
    patch.method ?? existing.method,
    patch.expectedStatus !== undefined
      ? Number(patch.expectedStatus) || 200
      : existing.expectedStatus,
    patch.keyword !== undefined ? patch.keyword.trim() : existing.keyword,
    JSON.stringify(patch.headers ?? existing.headers),
    patch.dnsRecordType ?? existing.dnsRecordType,
    patch.dnsExpected !== undefined
      ? patch.dnsExpected.trim()
      : existing.dnsExpected,
    heartbeatToken,
    intervalSec,
    timeoutMs,
    retryThreshold,
    nextPaused ? 1 : 0,
    patch.demoMode !== undefined
      ? patch.demoMode
        ? 1
        : 0
      : existing.demoMode
        ? 1
        : 0,
    nextStatus,
    now,
    id,
  )

  return getMonitorById(id)
}

export function deleteMonitor(id: string): boolean {
  const db = getDb()
  const info = db.prepare('DELETE FROM monitors WHERE id = ?').run(id)
  return info.changes > 0
}

export interface RecordedCheckResult {
  monitor: Monitor
  previousStatus: MonitorStatus
  nextStatus: MonitorStatus
  flippedToDown: boolean
  flippedToUp: boolean
}

/**
 * 写入单次探测结果，按连续失败防抖阈值计算最新状态，并同步更新每日 SLA 聚合。
 */
export function recordProbeResult(
  monitorId: string,
  outcome: {
    status: CheckStatus
    latencyMs: number
    statusCode: number | null
    message: string
    sslDaysRemaining?: number | null
    sslExpiresAt?: string | null
    sslIssuer?: string | null
  },
  checkedAt = new Date().toISOString(),
): RecordedCheckResult | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM monitors WHERE id = ?')
    .get(monitorId) as MonitorRow | undefined
  if (!row) return null

  const previousStatus: MonitorStatus = row.paused ? 'paused' : row.status
  let consecutiveFailures = row.consecutive_failures
  let nextStatus: MonitorStatus

  if (outcome.status === 'down') {
    consecutiveFailures += 1
    nextStatus =
      consecutiveFailures >= Math.max(1, row.retry_threshold)
        ? 'down'
        : 'degraded'
  } else {
    consecutiveFailures = 0
    nextStatus = outcome.status === 'degraded' ? 'degraded' : 'up'
  }

  const statDate = checkedAt.slice(0, 10)
  const downtimeDeltaMin =
    outcome.status === 'down' ? Number((row.interval_sec / 60).toFixed(2)) : 0

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO monitor_checks (
        monitor_id, status, latency_ms, status_code, message, ssl_days_remaining, checked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      monitorId,
      outcome.status,
      Math.max(0, Math.round(outcome.latencyMs)),
      outcome.statusCode,
      outcome.message.slice(0, 500),
      outcome.sslDaysRemaining ?? null,
      checkedAt,
    )

    // Keep at most 500 recent raw check logs per monitor to avoid unbounded SQLite growth
    db.prepare(
      `DELETE FROM monitor_checks
       WHERE monitor_id = ? AND id NOT IN (
         SELECT id FROM monitor_checks WHERE monitor_id = ? ORDER BY id DESC LIMIT 500
       )`,
    ).run(monitorId, monitorId)

    // Upsert daily SLA rollup
    const existingDay = db
      .prepare(
        `SELECT * FROM monitor_daily_stats WHERE monitor_id = ? AND stat_date = ?`,
      )
      .get(monitorId, statDate) as DailyRow | undefined

    if (!existingDay) {
      db.prepare(
        `INSERT INTO monitor_daily_stats (
          monitor_id, stat_date, total_checks, up_checks, degraded_checks, down_checks,
          avg_latency_ms, downtime_minutes
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
      ).run(
        monitorId,
        statDate,
        outcome.status === 'up' ? 1 : 0,
        outcome.status === 'degraded' ? 1 : 0,
        outcome.status === 'down' ? 1 : 0,
        Math.max(0, outcome.latencyMs),
        downtimeDeltaMin,
      )
    } else {
      const nextTotal = existingDay.total_checks + 1
      const nextAvgLat =
        (existingDay.avg_latency_ms * existingDay.total_checks +
          Math.max(0, outcome.latencyMs)) /
        nextTotal
      db.prepare(
        `UPDATE monitor_daily_stats SET
          total_checks = ?,
          up_checks = up_checks + ?,
          degraded_checks = degraded_checks + ?,
          down_checks = down_checks + ?,
          avg_latency_ms = ?,
          downtime_minutes = downtime_minutes + ?
         WHERE monitor_id = ? AND stat_date = ?`,
      ).run(
        nextTotal,
        outcome.status === 'up' ? 1 : 0,
        outcome.status === 'degraded' ? 1 : 0,
        outcome.status === 'down' ? 1 : 0,
        nextAvgLat,
        downtimeDeltaMin,
        monitorId,
        statDate,
      )
    }

    const nextSslDays =
      outcome.sslDaysRemaining !== undefined && outcome.sslDaysRemaining !== null
        ? outcome.sslDaysRemaining
        : row.ssl_days_remaining
    const nextSslExpires =
      outcome.sslExpiresAt !== undefined && outcome.sslExpiresAt !== null
        ? outcome.sslExpiresAt
        : row.ssl_expires_at
    const nextSslIssuer =
      outcome.sslIssuer !== undefined && outcome.sslIssuer !== null
        ? outcome.sslIssuer
        : row.ssl_issuer

    db.prepare(
      `UPDATE monitors SET
        status = ?,
        consecutive_failures = ?,
        last_latency_ms = ?,
        last_checked_at = ?,
        last_error = ?,
        ssl_days_remaining = ?,
        ssl_expires_at = ?,
        ssl_issuer = ?,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      row.paused ? 'paused' : nextStatus,
      consecutiveFailures,
      Math.max(0, Math.round(outcome.latencyMs)),
      checkedAt,
      outcome.status === 'down' ? outcome.message.slice(0, 500) : '',
      nextSslDays,
      nextSslExpires,
      nextSslIssuer,
      checkedAt,
      monitorId,
    )
  })

  tx()

  const flippedToDown = previousStatus !== 'down' && nextStatus === 'down'
  const flippedToUp =
    previousStatus === 'down' &&
    (nextStatus === 'up' || nextStatus === 'degraded')

  return {
    monitor: getMonitorById(monitorId)!,
    previousStatus,
    nextStatus,
    flippedToDown,
    flippedToUp,
  }
}

/** 筛选本轮巡检周期到点需要自动探测的监控项（跳过已暂停和演示模拟项） */
export function listDueMonitorsForScheduler(nowMs = Date.now()): Array<Monitor> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT * FROM monitors WHERE paused = 0 AND demo_mode = 0 ORDER BY last_checked_at ASC',
    )
    .all() as Array<MonitorRow>

  const due: Array<Monitor> = []
  for (const r of rows) {
    if (!r.last_checked_at) {
      due.push(hydrateMonitor(r))
      continue
    }
    const elapsedMs = nowMs - new Date(r.last_checked_at).getTime()
    if (elapsedMs >= r.interval_sec * 1000 - 2000) {
      due.push(hydrateMonitor(r))
    }
  }
  return due
}

/** 汇总指定日期区间内各监控项的 SLA 报表指标 */
export function querySlaSummaryForRange(
  startDate: string,
  endDate: string,
): Array<{
  monitorId: string
  name: string
  groupName: string
  type: MonitorType
  status: MonitorStatus
  totalChecks: number
  okChecks: number
  uptimePct: number
  avgLatencyMs: number
  downtimeMinutes: number
  sslDaysRemaining: number | null
}> {
  const db = getDb()
  const monitors = db
    .prepare('SELECT * FROM monitors ORDER BY group_name ASC, name ASC')
    .all() as Array<MonitorRow>

  const stmt = db.prepare(
    `SELECT
      SUM(total_checks) as total_checks,
      SUM(up_checks + degraded_checks) as ok_checks,
      AVG(CASE WHEN avg_latency_ms > 0 THEN avg_latency_ms ELSE NULL END) as avg_lat,
      SUM(downtime_minutes) as downtime_min
     FROM monitor_daily_stats
     WHERE monitor_id = ? AND stat_date >= ? AND stat_date <= ?`,
  )

  return monitors.map((m) => {
    const agg = stmt.get(m.id, startDate, endDate) as {
      total_checks: number | null
      ok_checks: number | null
      avg_lat: number | null
      downtime_min: number | null
    }
    const totalChecks = agg.total_checks ?? 0
    const okChecks = agg.ok_checks ?? 0
    const uptimePct =
      totalChecks > 0
        ? Number(((okChecks / totalChecks) * 100).toFixed(2))
        : m.status === 'down'
          ? 0
          : 100
    return {
      monitorId: m.id,
      name: m.name,
      groupName: m.group_name,
      type: m.type,
      status: m.paused ? 'paused' : m.status,
      totalChecks,
      okChecks,
      uptimePct,
      avgLatencyMs: Math.round(agg.avg_lat ?? m.last_latency_ms ?? 0),
      downtimeMinutes: Number((agg.downtime_min ?? 0).toFixed(1)),
      sslDaysRemaining: m.ssl_days_remaining,
    }
  })
}
