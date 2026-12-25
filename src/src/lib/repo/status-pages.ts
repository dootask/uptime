import crypto from 'node:crypto'
import { getDb } from '#/lib/db'
import { listIncidents } from '#/lib/repo/incidents'
import { getMonitorDailyStats, listMonitors } from '#/lib/repo/monitors'
import type {
  PublicStatusIncident,
  PublicStatusMonitor,
  PublicStatusPagePayload,
  StatusPageConfig,
} from '#/lib/types'

interface StatusPageRow {
  id: string
  slug: string
  title: string
  subtitle: string
  logo_file_id: string | null
  logo_url: string
  groups_json: string
  show_incidents: number
  published: number
  created_by: number
  created_at: string
  updated_at: string
}

function parseGroups(raw: string): Array<string> {
  try {
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return []
    return arr.map((s) => String(s).trim()).filter(Boolean)
  } catch {
    return []
  }
}

function hydrateStatusPage(row: StatusPageRow): StatusPageConfig {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    logoFileId: row.logo_file_id,
    logoUrl: row.logo_url,
    groups: parseGroups(row.groups_json),
    showIncidents: Boolean(row.show_incidents),
    published: Boolean(row.published),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
}

export function listStatusPages(): Array<StatusPageConfig> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM status_pages ORDER BY created_at ASC')
    .all() as Array<StatusPageRow>
  return rows.map(hydrateStatusPage)
}

export function getStatusPageById(id: string): StatusPageConfig | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM status_pages WHERE id = ?')
    .get(id) as StatusPageRow | undefined
  return row ? hydrateStatusPage(row) : null
}

export function getStatusPageBySlug(slug: string): StatusPageConfig | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM status_pages WHERE slug = ?')
    .get(slug.trim().toLowerCase()) as StatusPageRow | undefined
  return row ? hydrateStatusPage(row) : null
}

export interface UpsertStatusPageInput {
  slug: string
  title: string
  subtitle?: string
  logoFileId?: string | null
  logoUrl?: string
  groups?: Array<string>
  showIncidents?: boolean
  published?: boolean
}

export function createStatusPage(
  input: UpsertStatusPageInput,
  createdBy: number,
): StatusPageConfig {
  const slug = normalizeSlug(input.slug)
  if (!slug) {
    throw new Error('状态页路径标识 (slug) 不能为空且仅支持字母/数字/连字符')
  }
  if (getStatusPageBySlug(slug)) {
    throw new Error(`路径标识 "${slug}" 已被占用`)
  }
  const db = getDb()
  const id = `sp_${crypto.randomBytes(8).toString('hex')}`
  const now = new Date().toISOString()

  db.prepare(
    `INSERT INTO status_pages (
      id, slug, title, subtitle, logo_file_id, logo_url, groups_json,
      show_incidents, published, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    slug,
    input.title.trim(),
    input.subtitle?.trim() ?? '',
    input.logoFileId ?? null,
    input.logoUrl?.trim() ?? '',
    JSON.stringify(input.groups ?? []),
    input.showIncidents === false ? 0 : 1,
    input.published === false ? 0 : 1,
    createdBy,
    now,
    now,
  )

  return getStatusPageById(id)!
}

export function updateStatusPage(
  id: string,
  patch: Partial<UpsertStatusPageInput>,
): StatusPageConfig | null {
  const existing = getStatusPageById(id)
  if (!existing) return null

  let nextSlug = existing.slug
  if (patch.slug !== undefined) {
    const normalized = normalizeSlug(patch.slug)
    if (!normalized) throw new Error('路径标识 (slug) 格式无效')
    const conflict = getStatusPageBySlug(normalized)
    if (conflict && conflict.id !== id) {
      throw new Error(`路径标识 "${normalized}" 已被占用`)
    }
    nextSlug = normalized
  }

  const db = getDb()
  const now = new Date().toISOString()
  db.prepare(
    `UPDATE status_pages SET
      slug = ?,
      title = ?,
      subtitle = ?,
      logo_file_id = ?,
      logo_url = ?,
      groups_json = ?,
      show_incidents = ?,
      published = ?,
      updated_at = ?
     WHERE id = ?`,
  ).run(
    nextSlug,
    patch.title?.trim() || existing.title,
    patch.subtitle !== undefined ? patch.subtitle.trim() : existing.subtitle,
    patch.logoFileId !== undefined ? patch.logoFileId : existing.logoFileId,
    patch.logoUrl !== undefined ? patch.logoUrl.trim() : existing.logoUrl,
    JSON.stringify(patch.groups ?? existing.groups),
    patch.showIncidents !== undefined
      ? patch.showIncidents
        ? 1
        : 0
      : existing.showIncidents
        ? 1
        : 0,
    patch.published !== undefined
      ? patch.published
        ? 1
        : 0
      : existing.published
        ? 1
        : 0,
    now,
    id,
  )

  return getStatusPageById(id)
}

export function deleteStatusPage(id: string): boolean {
  const db = getDb()
  const info = db.prepare('DELETE FROM status_pages WHERE id = ?').run(id)
  return info.changes > 0
}

/**
 * 构造对外免登录状态页的最小脱敏数据结构（绝不泄露内网 target/URL/请求头/心跳 Token/内部报错堆栈）。
 */
export function buildPublicStatusPagePayload(
  slug: string,
): PublicStatusPagePayload | null {
  const page = getStatusPageBySlug(slug)
  if (!page || !page.published) return null

  const { items: allMonitors } = listMonitors()
  const selectedGroups = new Set(page.groups)
  const visibleMonitors = allMonitors.filter((m) => {
    if (selectedGroups.size === 0) return true
    return selectedGroups.has(m.groupName)
  })
  const visibleIds = new Set(visibleMonitors.map((m) => m.id))

  const groupMap = new Map<string, Array<PublicStatusMonitor>>()
  let sumUptime90d = 0

  for (const m of visibleMonitors) {
    const daily90 = getMonitorDailyStats(m.id, 90)
    const validDays = daily90.filter((d) => d.totalChecks > 0)
    const totalChecks90 = validDays.reduce((s, d) => s + d.totalChecks, 0)
    const okChecks90 = validDays.reduce(
      (s, d) => s + d.upChecks + d.degradedChecks,
      0,
    )
    const uptime90d =
      totalChecks90 > 0
        ? Number(((okChecks90 / totalChecks90) * 100).toFixed(2))
        : m.status === 'down'
          ? 0
          : 100
    sumUptime90d += uptime90d

    const pubMon: PublicStatusMonitor = {
      id: m.id,
      name: m.name,
      groupName: m.groupName,
      status: m.status,
      uptime90d,
      daily90: daily90.map((d) => ({
        date: d.date,
        uptimePct: d.uptimePct,
        downtimeMinutes: d.downtimeMinutes,
        status: d.status,
      })),
    }

    const list = groupMap.get(m.groupName) ?? []
    list.push(pubMon)
    groupMap.set(m.groupName, list)
  }

  const allIncidents = page.showIncidents ? listIncidents({ limit: 15 }) : []
  const visibleIncidents: Array<PublicStatusIncident> = allIncidents
    .filter((inc) => !inc.monitorId || visibleIds.has(inc.monitorId))
    .map((inc) => ({
      id: inc.id,
      kind: inc.kind,
      title: inc.title,
      status: inc.status,
      severity: inc.severity,
      monitorName: inc.monitorName,
      summary: inc.summary,
      startedAt: inc.startedAt,
      scheduledStart: inc.scheduledStart,
      scheduledEnd: inc.scheduledEnd,
      resolvedAt: inc.resolvedAt,
      mttrSeconds: inc.mttrSeconds,
      updates: inc.updates.map((u) => ({
        id: u.id,
        status: u.status,
        message: u.message,
        createdAt: u.createdAt,
      })),
    }))

  const hasDown = visibleMonitors.some((m) => m.status === 'down')
  const hasDegraded = visibleMonitors.some((m) => m.status === 'degraded')
  const hasActiveMaint = visibleIncidents.some(
    (i) => i.kind === 'maintenance' && i.status === 'in_progress',
  )

  let overallStatus: PublicStatusPagePayload['overallStatus'] = 'operational'
  if (hasDown) overallStatus = 'outage'
  else if (hasActiveMaint) overallStatus = 'maintenance'
  else if (hasDegraded) overallStatus = 'degraded'

  const overallUptime90d =
    visibleMonitors.length > 0
      ? Number((sumUptime90d / visibleMonitors.length).toFixed(2))
      : 100

  return {
    slug: page.slug,
    title: page.title,
    subtitle: page.subtitle,
    logoUrl: page.logoUrl,
    overallStatus,
    overallUptime90d,
    updatedAt: new Date().toISOString(),
    groups: Array.from(groupMap.entries()).map(([name, monitors]) => ({
      name,
      monitors,
    })),
    showIncidents: page.showIncidents,
    incidents: visibleIncidents,
  }
}
