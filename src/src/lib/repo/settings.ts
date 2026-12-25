import { getDb } from '#/lib/db'
import type { AlertSettings, GroupLite, UserLite } from '#/lib/types'

export interface BotConfig {
  userid: number | null
  token: string | null
  name: string
}

const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  enabled: true,
  sslAlertEnabled: true,
  sslAlertDays: [30, 14, 7],
  recipientUsers: [],
  recipientGroups: [],
  oncallEnabled: false,
  oncallScheduleSlug: '',
  oncallBaseUrl: 'http://oncall:3000/apps/oncall/api/current-oncall',
}

function readJsonSetting<T>(key: string): T | null {
  const db = getDb()
  const row = db
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get(key) as { value_json: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.value_json) as T
  } catch {
    return null
  }
}

function writeJsonSetting(key: string, value: unknown): void {
  const db = getDb()
  db.prepare(
    `INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)`,
  ).run(key, JSON.stringify(value), new Date().toISOString())
}

export function getBotConfig(): BotConfig {
  const raw = readJsonSetting<Partial<BotConfig>>('bot_config')
  return {
    userid: typeof raw?.userid === 'number' ? raw.userid : null,
    token: typeof raw?.token === 'string' && raw.token ? raw.token : null,
    name:
      typeof raw?.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : '服务巡检助手',
  }
}

export function setBotConfig(cfg: BotConfig): void {
  writeJsonSetting('bot_config', cfg)
}

export function getKnownAdminIds(): Array<number> {
  const raw = readJsonSetting<Array<number>>('known_admin_ids')
  if (!Array.isArray(raw)) return []
  return raw.filter((n) => Number.isInteger(n) && n > 0)
}

export function rememberAdminId(userid: number): void {
  if (!Number.isInteger(userid) || userid <= 0) return
  const current = getKnownAdminIds()
  if (current.includes(userid)) return
  writeJsonSetting('known_admin_ids', [...current, userid])
}

export function getAlertSettings(): AlertSettings {
  const raw = readJsonSetting<Partial<AlertSettings>>('alert_settings')
  if (!raw) return { ...DEFAULT_ALERT_SETTINGS }

  const recipientUsers: Array<UserLite> = Array.isArray(raw.recipientUsers)
    ? raw.recipientUsers
        .filter((u) => u && Number(u.userid) > 0)
        .map((u) => ({
          userid: Number(u.userid),
          nickname: String(u.nickname || `用户#${u.userid}`),
          email: u.email ? String(u.email) : undefined,
          avatar: u.avatar ? String(u.avatar) : undefined,
        }))
    : []

  const recipientGroups: Array<GroupLite> = Array.isArray(raw.recipientGroups)
    ? raw.recipientGroups
        .filter((g) => g && Number(g.dialogId) > 0)
        .map((g) => ({
          dialogId: Number(g.dialogId),
          name: String(g.name || `群组 #${g.dialogId}`),
        }))
    : []

  const sslAlertDays =
    Array.isArray(raw.sslAlertDays) && raw.sslAlertDays.length > 0
      ? Array.from(
          new Set(
            raw.sslAlertDays
              .map((d) => Number(d))
              .filter((d) => Number.isInteger(d) && d > 0 && d <= 180),
          ),
        ).sort((a, b) => b - a)
      : [30, 14, 7]

  return {
    enabled: raw.enabled !== false,
    sslAlertEnabled: raw.sslAlertEnabled !== false,
    sslAlertDays,
    recipientUsers,
    recipientGroups,
    oncallEnabled: Boolean(raw.oncallEnabled),
    oncallScheduleSlug: String(raw.oncallScheduleSlug ?? '').trim(),
    oncallBaseUrl:
      typeof raw.oncallBaseUrl === 'string' && raw.oncallBaseUrl.trim()
        ? raw.oncallBaseUrl.trim()
        : DEFAULT_ALERT_SETTINGS.oncallBaseUrl,
  }
}

export function updateAlertSettings(
  patch: Partial<AlertSettings>,
): AlertSettings {
  const prev = getAlertSettings()
  const next: AlertSettings = {
    enabled: patch.enabled ?? prev.enabled,
    sslAlertEnabled: patch.sslAlertEnabled ?? prev.sslAlertEnabled,
    sslAlertDays: patch.sslAlertDays ?? prev.sslAlertDays,
    recipientUsers: patch.recipientUsers ?? prev.recipientUsers,
    recipientGroups: patch.recipientGroups ?? prev.recipientGroups,
    oncallEnabled: patch.oncallEnabled ?? prev.oncallEnabled,
    oncallScheduleSlug:
      patch.oncallScheduleSlug !== undefined
        ? patch.oncallScheduleSlug.trim()
        : prev.oncallScheduleSlug,
    oncallBaseUrl:
      patch.oncallBaseUrl !== undefined && patch.oncallBaseUrl.trim()
        ? patch.oncallBaseUrl.trim()
        : prev.oncallBaseUrl,
  }
  writeJsonSetting('alert_settings', next)
  return getAlertSettings()
}
