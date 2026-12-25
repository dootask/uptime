import {
  badRequest,
  notFound,
  readJson,
  requireAdmin,
  requireUser,
  tokenFrom,
} from '#/lib/auth'
import {
  buildSlaReportCsv,
  buildSlaReportXlsx,
  consumeShortDownload,
  createShortDownload,
} from '#/lib/exports'
import {
  dispatchFlipAlerts,
  probeAndHandleMonitor,
  refreshAllUserBadges,
  sendTestAlert,
} from '#/lib/notifications'
import { allowPrivateNet, validateProbeTargetInput } from '#/lib/prober'
import {
  addIncidentTimelineUpdate,
  countUnresolvedIncidents,
  createIncident,
  deleteIncident,
  getIncidentById,
  listIncidents,
  resolveAutoIncidentsForMonitor,
} from '#/lib/repo/incidents'
import {
  createMonitor,
  deleteMonitor,
  getMonitorByHeartbeatToken,
  getMonitorById,
  getMonitorDetail,
  listMonitors,
  recordProbeResult,
  updateMonitor,
} from '#/lib/repo/monitors'
import {
  getAlertSettings,
  getBotConfig,
  updateAlertSettings,
} from '#/lib/repo/settings'
import {
  buildPublicStatusPagePayload,
  createStatusPage,
  deleteStatusPage,
  listStatusPages,
  updateStatusPage,
} from '#/lib/repo/status-pages'
import {
  getUploadedLogoRecord,
  readUploadedLogoBuffer,
  saveUploadedLogo,
} from '#/lib/uploads'
import type {
  AlertSettings,
  CheckStatus,
  DnsRecordType,
  HttpMethod,
  IncidentKind,
  IncidentSeverity,
  IncidentStatus,
  MonitorType,
} from '#/lib/types'

const VALID_MONITOR_TYPES = new Set<MonitorType>([
  'http',
  'tcp',
  'dns',
  'heartbeat',
])
const VALID_HTTP_METHODS = new Set<HttpMethod>(['GET', 'HEAD', 'POST'])
const VALID_DNS_TYPES = new Set<DnsRecordType>(['A', 'AAAA', 'CNAME', 'TXT', 'MX'])
const VALID_INCIDENT_STATUSES = new Set<IncidentStatus>([
  'investigating',
  'identified',
  'monitoring',
  'resolved',
  'scheduled',
  'in_progress',
  'completed',
])
const VALID_SEVERITIES = new Set<IncidentSeverity>([
  'minor',
  'major',
  'critical',
  'maintenance',
])

function isValidYmd(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s)
}

function defaultExportRange(): { startDate: string; endDate: string } {
  const end = new Date()
  const start = new Date(end.getTime() - 29 * 86_400_000)
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  }
}

// ============================================================
// Public Health & Identity
// ============================================================

export function handlePublicHealth(): Response {
  return Response.json({
    ok: true,
    service: 'uptime',
    version: process.env.UPTIME_VERSION || '0.1.0',
    time: new Date().toISOString(),
  })
}

export async function handleMe(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const bot = getBotConfig()
  return Response.json({
    user,
    version: process.env.UPTIME_VERSION || '0.1.0',
    unresolvedIncidents: countUnresolvedIncidents(),
    botReady: Boolean(bot.token),
    allowPrivateNet: allowPrivateNet(),
  })
}

// ============================================================
// Monitors
// ============================================================

export async function handleListMonitors(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const result = listMonitors({
    status: url.searchParams.get('status') ?? undefined,
    type: url.searchParams.get('type') ?? undefined,
    group: url.searchParams.get('group') ?? undefined,
    keyword: url.searchParams.get('keyword') ?? undefined,
  })
  return Response.json(result)
}

export async function handleGetMonitor(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const detail = getMonitorDetail(id)
  if (!detail) return notFound('监控项不存在')
  return Response.json({ monitor: detail })
}

export async function handleCreateMonitor(request: Request): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const body = await readJson<{
    name?: string
    groupName?: string
    type?: MonitorType
    target?: string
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
  }>(request)

  if (!body || !body.name?.trim()) {
    return badRequest('监控名称不能为空')
  }
  const type = body.type
  if (!type || !VALID_MONITOR_TYPES.has(type)) {
    return badRequest('无效的监控类型，支持 http / tcp / dns / heartbeat')
  }
  const target = body.target?.trim() ?? ''
  const targetCheck = validateProbeTargetInput(type, target)
  if (!targetCheck.ok) {
    return badRequest(targetCheck.error, 'SSRF_OR_INVALID_TARGET')
  }

  const monitor = createMonitor(
    {
      name: body.name,
      groupName: body.groupName,
      type,
      target,
      method:
        body.method && VALID_HTTP_METHODS.has(body.method) ? body.method : 'GET',
      expectedStatus: body.expectedStatus,
      keyword: body.keyword,
      headers: body.headers,
      dnsRecordType:
        body.dnsRecordType && VALID_DNS_TYPES.has(body.dnsRecordType)
          ? body.dnsRecordType
          : 'A',
      dnsExpected: body.dnsExpected,
      intervalSec: body.intervalSec,
      timeoutMs: body.timeoutMs,
      retryThreshold: body.retryThreshold,
      paused: body.paused,
    },
    admin.userid,
  )

  return Response.json({ monitor }, { status: 201 })
}

export async function handleUpdateMonitor(
  request: Request,
  id: string,
): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const existing = getMonitorById(id)
  if (!existing) return notFound('监控项不存在')

  const body = await readJson<{
    name?: string
    groupName?: string
    type?: MonitorType
    target?: string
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
    demoMode?: boolean
  }>(request)

  if (!body) return badRequest('请求体格式错误')

  const nextType =
    body.type && VALID_MONITOR_TYPES.has(body.type) ? body.type : existing.type
  const nextTarget =
    body.target !== undefined ? body.target.trim() : existing.target

  if (body.target !== undefined || body.type !== undefined) {
    const check = validateProbeTargetInput(nextType, nextTarget)
    if (!check.ok) {
      return badRequest(check.error, 'SSRF_OR_INVALID_TARGET')
    }
  }

  const updated = updateMonitor(id, {
    name: body.name,
    groupName: body.groupName,
    type: nextType,
    target: nextTarget,
    method:
      body.method && VALID_HTTP_METHODS.has(body.method)
        ? body.method
        : undefined,
    expectedStatus: body.expectedStatus,
    keyword: body.keyword,
    headers: body.headers,
    dnsRecordType:
      body.dnsRecordType && VALID_DNS_TYPES.has(body.dnsRecordType)
        ? body.dnsRecordType
        : undefined,
    dnsExpected: body.dnsExpected,
    intervalSec: body.intervalSec,
    timeoutMs: body.timeoutMs,
    retryThreshold: body.retryThreshold,
    paused: body.paused,
    demoMode: body.demoMode,
  })

  return Response.json({ monitor: updated })
}

export async function handleDeleteMonitor(
  request: Request,
  id: string,
): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const ok = deleteMonitor(id)
  if (!ok) return notFound('监控项不存在')
  return Response.json({ deleted: true })
}

export async function handleProbeMonitorNow(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const existing = getMonitorById(id)
  if (!existing) return notFound('监控项不存在')

  const operatorToken = tokenFrom(request)
  const result = await probeAndHandleMonitor(existing, operatorToken)
  const detail = getMonitorDetail(id)

  return Response.json({
    monitor: detail ?? result.monitor,
    flippedToDown: result.flippedToDown,
    flippedToUp: result.flippedToUp,
    incident: result.incident,
  })
}

// ============================================================
// Public Heartbeat Push (/api/public/push/:token)
// ============================================================

export async function handlePublicHeartbeatPush(
  request: Request,
  token: string,
): Promise<Response> {
  const monitor = getMonitorByHeartbeatToken(token)
  if (!monitor || monitor.type !== 'heartbeat') {
    return notFound('无效的心跳 Token')
  }
  if (monitor.paused) {
    return Response.json({ ok: true, paused: true, monitorId: monitor.id })
  }

  const url = new URL(request.url)
  let rawStatus = url.searchParams.get('status') ?? 'up'
  let msg = url.searchParams.get('msg') ?? 'Heartbeat push OK'
  let ping = Number(url.searchParams.get('ping') ?? '0')

  if (request.method === 'POST') {
    const body = await readJson<{
      status?: string
      msg?: string
      message?: string
      ping?: number
      latencyMs?: number
    }>(request)
    if (body) {
      if (typeof body.status === 'string') rawStatus = body.status
      if (typeof body.msg === 'string') msg = body.msg
      else if (typeof body.message === 'string') msg = body.message
      if (typeof body.ping === 'number') ping = body.ping
      else if (typeof body.latencyMs === 'number') ping = body.latencyMs
    }
  }

  const normalizedStatus: CheckStatus =
    rawStatus === 'down'
      ? 'down'
      : rawStatus === 'degraded'
        ? 'degraded'
        : 'up'
  const latencyMs =
    Number.isFinite(ping) && ping > 0 ? Math.min(60_000, Math.round(ping)) : 1

  const recorded = recordProbeResult(monitor.id, {
    status: normalizedStatus,
    latencyMs,
    statusCode: null,
    message: msg.slice(0, 300),
  })

  if (recorded?.flippedToUp) {
    const resolved = resolveAutoIncidentsForMonitor(recorded.monitor.id)
    if (resolved.length > 0) {
      void dispatchFlipAlerts({
        monitor: recorded.monitor,
        incident: resolved[0],
        kind: 'recovered',
        operatorToken: null,
      })
    }
    void refreshAllUserBadges()
  }

  return Response.json({
    ok: true,
    status: recorded?.nextStatus ?? normalizedStatus,
    receivedAt: new Date().toISOString(),
  })
}

// ============================================================
// Incidents & Maintenance
// ============================================================

export async function handleListIncidents(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const items = listIncidents({
    kind: url.searchParams.get('kind') ?? undefined,
    status: url.searchParams.get('status') ?? undefined,
    monitorId: url.searchParams.get('monitorId') ?? undefined,
  })
  return Response.json({
    items,
    unresolvedCount: countUnresolvedIncidents(),
  })
}

export async function handleGetIncident(
  request: Request,
  id: string,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const incident = getIncidentById(id)
  if (!incident) return notFound('故障或维护记录不存在')
  return Response.json({ incident })
}

export async function handleCreateIncident(request: Request): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const body = await readJson<{
    kind?: IncidentKind
    title?: string
    severity?: IncidentSeverity
    status?: IncidentStatus
    monitorId?: string | null
    summary?: string
    errorDetail?: string
    scheduledStart?: string | null
    scheduledEnd?: string | null
    initialMessage?: string
  }>(request)

  if (!body || !body.title?.trim()) {
    return badRequest('标题不能为空')
  }

  const kind: IncidentKind =
    body.kind === 'maintenance' ? 'maintenance' : 'incident'
  const severity: IncidentSeverity =
    body.severity && VALID_SEVERITIES.has(body.severity)
      ? body.severity
      : kind === 'maintenance'
        ? 'maintenance'
        : 'major'
  const status: IncidentStatus | undefined =
    body.status && VALID_INCIDENT_STATUSES.has(body.status)
      ? body.status
      : undefined

  let monitorName = ''
  if (body.monitorId) {
    const mon = getMonitorById(body.monitorId)
    if (mon) monitorName = mon.name
  }

  const incident = createIncident({
    kind,
    title: body.title,
    severity,
    status,
    monitorId: body.monitorId || null,
    monitorName,
    autoGenerated: false,
    summary: body.summary,
    errorDetail: body.errorDetail,
    scheduledStart: body.scheduledStart || null,
    scheduledEnd: body.scheduledEnd || null,
    initialMessage: body.initialMessage,
    createdBy: admin.userid,
    createdByName: admin.nickname,
  })

  await refreshAllUserBadges([admin.userid])

  return Response.json(
    { incident, unresolvedCount: countUnresolvedIncidents() },
    { status: 201 },
  )
}

export async function handleAddIncidentUpdate(
  request: Request,
  id: string,
): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const body = await readJson<{
    status?: IncidentStatus
    message?: string
  }>(request)

  if (!body || !body.message?.trim()) {
    return badRequest('更新内容不能为空')
  }
  if (!body.status || !VALID_INCIDENT_STATUSES.has(body.status)) {
    return badRequest('无效的状态值')
  }

  const updated = addIncidentTimelineUpdate(id, {
    status: body.status,
    message: body.message,
    authorId: admin.userid,
    authorName: admin.nickname,
  })
  if (!updated) return notFound('故障或维护记录不存在')

  await refreshAllUserBadges([admin.userid])
  return Response.json(
    { incident: updated, unresolvedCount: countUnresolvedIncidents() },
    { status: 201 },
  )
}

export async function handleDeleteIncident(
  request: Request,
  id: string,
): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const ok = deleteIncident(id)
  if (!ok) return notFound('记录不存在')
  await refreshAllUserBadges([admin.userid])
  return Response.json({
    deleted: true,
    unresolvedCount: countUnresolvedIncidents(),
  })
}

// ============================================================
// Status Pages (Internal CRUD + Public View + Logo Upload)
// ============================================================

export async function handleListStatusPages(
  request: Request,
): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  return Response.json({ items: listStatusPages() })
}

export async function handleCreateStatusPage(
  request: Request,
): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const body = await readJson<{
    slug?: string
    title?: string
    subtitle?: string
    logoFileId?: string | null
    logoUrl?: string
    groups?: Array<string>
    showIncidents?: boolean
    published?: boolean
  }>(request)

  if (!body || !body.slug?.trim() || !body.title?.trim()) {
    return badRequest('状态页路径标识 (slug) 与标题不能为空')
  }

  try {
    const page = createStatusPage(
      {
        slug: body.slug,
        title: body.title,
        subtitle: body.subtitle,
        logoFileId: body.logoFileId ?? null,
        logoUrl: body.logoUrl ?? '',
        groups: Array.isArray(body.groups) ? body.groups : [],
        showIncidents: body.showIncidents,
        published: body.published,
      },
      admin.userid,
    )
    return Response.json({ statusPage: page }, { status: 201 })
  } catch (err) {
    return badRequest((err as Error).message)
  }
}

export async function handleUpdateStatusPage(
  request: Request,
  id: string,
): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const body = await readJson<{
    slug?: string
    title?: string
    subtitle?: string
    logoFileId?: string | null
    logoUrl?: string
    groups?: Array<string>
    showIncidents?: boolean
    published?: boolean
  }>(request)

  if (!body) return badRequest('请求体格式错误')

  try {
    const page = updateStatusPage(id, {
      slug: body.slug,
      title: body.title,
      subtitle: body.subtitle,
      logoFileId: body.logoFileId,
      logoUrl: body.logoUrl,
      groups: Array.isArray(body.groups) ? body.groups : undefined,
      showIncidents: body.showIncidents,
      published: body.published,
    })
    if (!page) return notFound('状态页不存在')
    return Response.json({ statusPage: page })
  } catch (err) {
    return badRequest((err as Error).message)
  }
}

export async function handleDeleteStatusPage(
  request: Request,
  id: string,
): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const ok = deleteStatusPage(id)
  if (!ok) return notFound('状态页不存在')
  return Response.json({ deleted: true })
}

export function handleGetPublicStatusPage(slug: string): Response {
  const payload = buildPublicStatusPagePayload(slug)
  if (!payload) {
    return notFound('状态页不存在或未发布')
  }
  return Response.json(payload, {
    headers: { 'Cache-Control': 'public, max-age=15' },
  })
}

export async function handleUploadLogo(request: Request): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return badRequest('请使用 multipart/form-data 上传图片文件')
  }
  const file = formData.get('file')
  if (!(file instanceof File)) {
    return badRequest('缺少上传文件字段 file')
  }

  try {
    const saved = await saveUploadedLogo({ file, uploaderId: admin.userid })
    return Response.json({ logo: saved }, { status: 201 })
  } catch (err) {
    return badRequest((err as Error).message, 'INVALID_LOGO')
  }
}

export function handleGetPublicLogo(id: string): Response {
  const record = getUploadedLogoRecord(id)
  if (!record) return notFound('Logo 不存在')
  const buf = readUploadedLogoBuffer(record)
  if (!buf) return notFound('Logo 文件缺失')

  return new Response(new Uint8Array(buf), {
    status: 200,
    headers: {
      'Content-Type': record.mime_type,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=86400',
    },
  })
}

// ============================================================
// Settings & Test Alert
// ============================================================

export async function handleGetSettings(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const bot = getBotConfig()
  return Response.json({
    settings: getAlertSettings(),
    botReady: Boolean(bot.token),
    allowPrivateNet: allowPrivateNet(),
  })
}

export async function handleUpdateSettings(request: Request): Promise<Response> {
  const admin = await requireAdmin(request)
  if (admin instanceof Response) return admin

  const body = await readJson<Partial<AlertSettings>>(request)
  if (!body) return badRequest('请求体格式错误')

  const updated = updateAlertSettings(body)
  return Response.json({ settings: updated })
}

export async function handleTestAlert(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const operatorToken = tokenFrom(request)
  const sent = await sendTestAlert(user.userid, operatorToken)
  return Response.json({
    sent,
    message: sent
      ? '测试告警已发送至您的 DooTask 对话'
      : '未检测到 DooTask 机器人通道（本地开发模式可忽略）',
  })
}

// ============================================================
// Monthly SLA Excel (.xlsx) & CSV Export (60s short download token)
// ============================================================

export async function handleExportSla(request: Request): Promise<Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user

  const url = new URL(request.url)
  const body = await readJson<{
    startDate?: string
    endDate?: string
    format?: 'xlsx' | 'csv'
  }>(request)

  const formatParam = body?.format ?? url.searchParams.get('format')
  const format: 'xlsx' | 'csv' = formatParam === 'csv' ? 'csv' : 'xlsx'

  const defaults = defaultExportRange()
  const startDate =
    body?.startDate && isValidYmd(body.startDate)
      ? body.startDate
      : defaults.startDate
  const endDate =
    body?.endDate && isValidYmd(body.endDate) ? body.endDate : defaults.endDate

  if (startDate > endDate) {
    return badRequest('开始日期不能晚于结束日期')
  }

  if (format === 'csv') {
    const csv = buildSlaReportCsv(startDate, endDate)
    const filename = `uptime-sla-${startDate}_${endDate}.csv`
    const token = createShortDownload({
      filename,
      contentType: 'text/csv; charset=utf-8',
      content: csv,
    })
    return Response.json({
      downloadUrl: `/apps/uptime/api/downloads/${token}`,
      filename,
      format: 'csv',
      expiresIn: 60,
    })
  }

  const buffer = await buildSlaReportXlsx(startDate, endDate)
  const filename = `uptime-sla-${startDate}_${endDate}.xlsx`
  const token = createShortDownload({
    filename,
    contentType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    content: buffer,
  })
  return Response.json({
    downloadUrl: `/apps/uptime/api/downloads/${token}`,
    filename,
    format: 'xlsx',
    expiresIn: 60,
  })
}

export function handleConsumeDownload(token: string): Response {
  const payload = consumeShortDownload(token)
  if (!payload) {
    return notFound('下载链接无效或已过期')
  }
  const body =
    typeof payload.content === 'string'
      ? payload.content
      : new Uint8Array(payload.content)
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': payload.contentType,
      'Content-Disposition': `attachment; filename="${encodeURIComponent(payload.filename)}"`,
      'Cache-Control': 'no-store',
    },
  })
}
