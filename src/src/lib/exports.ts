import crypto from 'node:crypto'
import { listIncidentsInDateRange } from '#/lib/repo/incidents'
import { querySlaSummaryForRange } from '#/lib/repo/monitors'
import type { IncidentStatus, MonitorStatus } from '#/lib/types'

export interface DownloadPayload {
  filename: string
  contentType: string
  content: string | Uint8Array
  expiresAt: number
}

const STORE_SYMBOL = Symbol.for('uptime.downloads.store')

function getStore(): Map<string, DownloadPayload> {
  const g = globalThis as unknown as Record<
    symbol,
    Map<string, DownloadPayload> | undefined
  >
  return (g[STORE_SYMBOL] ??= new Map())
}

function pruneExpired(): void {
  const store = getStore()
  const now = Date.now()
  for (const [k, v] of store.entries()) {
    if (v.expiresAt <= now) {
      store.delete(k)
    }
  }
}

/** 签发 60 秒一次性短链下载令牌 */
export function createShortDownload(
  payload: Omit<DownloadPayload, 'expiresAt'>,
  ttlMs = 60_000,
): string {
  pruneExpired()
  const token = crypto.randomBytes(18).toString('hex')
  getStore().set(token, {
    ...payload,
    expiresAt: Date.now() + ttlMs,
  })
  return token
}

/** 消费一次性下载令牌 */
export function consumeShortDownload(token: string): DownloadPayload | null {
  pruneExpired()
  const store = getStore()
  const item = store.get(token)
  if (!item) return null
  store.delete(token)
  if (item.expiresAt <= Date.now()) return null
  return item
}

function escapeCsvCell(
  val: string | number | boolean | null | undefined,
): string {
  const s = val === null || val === undefined ? '' : String(val)
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

export function buildCsv(
  headers: Array<string>,
  rows: Array<Array<string | number | boolean | null | undefined>>,
): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ]
  return `\uFEFF${lines.join('\r\n')}`
}

/** 估算中英文混合文本在 Excel 中的显示宽度 */
function displayWidth(val: string | number | null | undefined): number {
  const s = val === null || val === undefined ? '' : String(val)
  let width = 0
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    width += code > 0x7f ? 2 : 1
  }
  return width
}

function computeColWidths(
  aoa: Array<Array<string | number>>,
): Array<{ wch: number }> {
  const colCount = aoa[0]?.length ?? 0
  return Array.from({ length: colCount }, (_, colIdx) => {
    let maxW = 0
    for (const row of aoa) {
      const w = displayWidth(row[colIdx])
      if (w > maxW) maxW = w
    }
    return { wch: Math.min(48, Math.max(10, maxW + 3)) }
  })
}

const MONITOR_STATUS_ZH: Record<MonitorStatus, string> = {
  up: '正常',
  degraded: '波动',
  down: '异常',
  paused: '已暂停',
  pending: '待探测',
}

const INCIDENT_STATUS_ZH: Record<IncidentStatus, string> = {
  investigating: '调查中',
  identified: '已定位',
  monitoring: '监控观察',
  resolved: '已恢复',
  scheduled: '计划中',
  in_progress: '维护中',
  completed: '已完成',
}

/**
 * 服务端生成真正的 .xlsx 双工作表月度 SLA 报表：
 * 1. 「服务 SLA 汇总」：监控名称、分组、类型、总探测次数、成功次数、可用率(%)、平均延迟(ms)、宕机总分钟、当前状态、SSL剩余天数
 * 2. 「故障事件明细」：事件标题、类型、关联服务、级别、状态、开始时间、恢复时间、恢复时长MTTR(分钟)、说明
 */
export async function buildSlaReportXlsx(
  startDate: string,
  endDate: string,
): Promise<Buffer> {
  const mod = (await import('xlsx')) as unknown as Record<string, unknown>
  const XLSX = (mod.default ?? mod) as typeof import('xlsx')

  const summary = querySlaSummaryForRange(startDate, endDate)
  const incidents = listIncidentsInDateRange(startDate, endDate)

  // Sheet 1: 服务 SLA 汇总
  const slaAoa: Array<Array<string | number>> = [
    [
      '监控名称',
      '分组',
      '协议类型',
      '总探测次数',
      '成功次数',
      '可用率 (%)',
      '平均延迟 (ms)',
      '宕机总分钟',
      '当前状态',
      'SSL 剩余天数',
    ],
    ...summary.map((s) => [
      s.name,
      s.groupName,
      s.type.toUpperCase(),
      s.totalChecks,
      s.okChecks,
      s.uptimePct,
      s.avgLatencyMs,
      s.downtimeMinutes,
      MONITOR_STATUS_ZH[s.status] ?? s.status,
      s.sslDaysRemaining !== null ? s.sslDaysRemaining : '-',
    ]),
  ]
  const wsSla = XLSX.utils.aoa_to_sheet(slaAoa)
  wsSla['!cols'] = computeColWidths(slaAoa)

  // Sheet 2: 故障事件明细
  const incAoa: Array<Array<string | number>> = [
    [
      '事件标题',
      '事件类型',
      '关联服务',
      '严重级别',
      '当前状态',
      '开始时间',
      '恢复时间',
      '恢复时长 MTTR (分钟)',
      '事件摘要',
    ],
    ...incidents.map((inc) => [
      inc.title,
      inc.kind === 'maintenance' ? '计划维护' : '故障事件',
      inc.monitorName || '-',
      inc.severity,
      INCIDENT_STATUS_ZH[inc.status] ?? inc.status,
      inc.startedAt.replace('T', ' ').slice(0, 19),
      inc.resolvedAt ? inc.resolvedAt.replace('T', ' ').slice(0, 19) : '-',
      inc.mttrSeconds !== null ? Number((inc.mttrSeconds / 60).toFixed(1)) : '-',
      inc.summary || inc.errorDetail || '',
    ]),
  ]
  const wsInc = XLSX.utils.aoa_to_sheet(incAoa)
  wsInc['!cols'] = computeColWidths(incAoa)

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, wsSla, '服务 SLA 汇总')
  XLSX.utils.book_append_sheet(wb, wsInc, '故障事件明细')

  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
  return Buffer.from(out)
}

export function buildSlaReportCsv(startDate: string, endDate: string): string {
  const summary = querySlaSummaryForRange(startDate, endDate)
  return buildCsv(
    [
      '监控名称',
      '分组',
      '协议类型',
      '总探测次数',
      '成功次数',
      '可用率 (%)',
      '平均延迟 (ms)',
      '宕机总分钟',
      '当前状态',
      'SSL 剩余天数',
    ],
    summary.map((s) => [
      s.name,
      s.groupName,
      s.type.toUpperCase(),
      s.totalChecks,
      s.okChecks,
      s.uptimePct,
      s.avgLatencyMs,
      s.downtimeMinutes,
      MONITOR_STATUS_ZH[s.status] ?? s.status,
      s.sslDaysRemaining !== null ? s.sslDaysRemaining : '-',
    ]),
  )
}
