import { getBotConfig, setBotConfig } from '#/lib/repo/settings'
import type { UserLite } from '#/lib/types'

const TOKEN_TTL_MS = 60_000
const DEFAULT_BOT_NAME = '服务巡检助手'

function serverUrl(): string {
  return (process.env.DOOTASK_SERVER || 'http://nginx').replace(/\/+$/, '')
}

function appId(): string {
  return process.env.DOOTASK_APP_ID || 'uptime'
}

export function normalizeAvatar(raw?: string): string | undefined {
  if (!raw) return undefined
  let s = raw.trim()
  if (!s) return undefined
  s = s.replace(/^\{\{RemoteURL\}\}\/?/, '/')
  const origin = serverUrl().replace(/\/+$/, '')
  if (origin && s.startsWith(origin)) s = s.slice(origin.length)
  s = s.replace(/^https?:\/\/(nginx|localhost|127\.0\.0\.1)(:\d+)?/i, '')
  return s || undefined
}

type DTClient = {
  get: <T = unknown>(api: string, params?: unknown) => Promise<T>
  post: <T = unknown>(api: string, body?: unknown) => Promise<T>
  sendBotMessage: <T = unknown>(message: {
    userid: number
    text: string
    bot_type?: string
    bot_name?: string
    silence?: boolean
  }) => Promise<T>
  setAppBadge: (
    userid: number,
    options: { count?: number; dot?: boolean; menuKey?: string },
  ) => Promise<unknown>
  getUserInfo: (noCache?: boolean) => Promise<{
    userid: number
    identity?: Array<string>
    nickname?: string
    email?: string
    userimg?: string
  }>
}

async function makeClient(
  token: string,
  extra?: { appid?: string; secret?: string },
): Promise<DTClient | null> {
  try {
    const mod = await import('@dootask/tools')
    const Ctor = (
      mod as unknown as { DooTaskClient: new (o: unknown) => DTClient }
    ).DooTaskClient
    return new Ctor({
      token,
      server: serverUrl(),
      timeoutMs: 8000,
      ...(extra ?? {}),
    })
  } catch {
    return null
  }
}

export interface VerifiedUser {
  userid: number
  nickname: string
  email?: string
  avatar?: string
  identity: Array<string>
}

interface ServerState {
  tokenCache: Map<string, { value: VerifiedUser; expiresAt: number }>
  customTokenVerifier: ((token: string) => Promise<VerifiedUser | null>) | null
  customNotifySender:
    | ((
        userid: number,
        text: string,
        operatorToken: string | null,
      ) => Promise<boolean>)
    | null
  customGroupNotifySender:
    | ((
        dialogId: number,
        text: string,
        operatorToken: string | null,
      ) => Promise<boolean>)
    | null
  customBadgeSetter: ((userid: number, count: number) => Promise<void>) | null
  customOncallFetcher:
    | ((
        baseUrl: string,
        scheduleSlug: string,
        token: string | null,
      ) => Promise<Array<UserLite>>)
    | null
}

const SERVER_STATE_KEY = Symbol.for('uptime.server-state')

function serverState(): ServerState {
  const g = globalThis as unknown as Record<symbol, ServerState | undefined>
  return (g[SERVER_STATE_KEY] ??= {
    tokenCache: new Map(),
    customTokenVerifier: null,
    customNotifySender: null,
    customGroupNotifySender: null,
    customBadgeSetter: null,
    customOncallFetcher: null,
  })
}

export function setTokenVerifierForTesting(
  fn: ((token: string) => Promise<VerifiedUser | null>) | null,
): void {
  const s = serverState()
  s.customTokenVerifier = fn
  s.tokenCache.clear()
}

export function setNotifySenderForTesting(
  fn:
    | ((
        userid: number,
        text: string,
        operatorToken: string | null,
      ) => Promise<boolean>)
    | null,
): void {
  serverState().customNotifySender = fn
}

export function setGroupNotifySenderForTesting(
  fn:
    | ((
        dialogId: number,
        text: string,
        operatorToken: string | null,
      ) => Promise<boolean>)
    | null,
): void {
  serverState().customGroupNotifySender = fn
}

export function setBadgeSetterForTesting(
  fn: ((userid: number, count: number) => Promise<void>) | null,
): void {
  serverState().customBadgeSetter = fn
}

export function setOncallFetcherForTesting(
  fn:
    | ((
        baseUrl: string,
        scheduleSlug: string,
        token: string | null,
      ) => Promise<Array<UserLite>>)
    | null,
): void {
  serverState().customOncallFetcher = fn
}

export async function verifyUserToken(
  token: string | null,
): Promise<VerifiedUser | null> {
  if (!token) return null
  const s = serverState()
  if (s.customTokenVerifier) {
    return s.customTokenVerifier(token)
  }

  const now = Date.now()
  const hit = s.tokenCache.get(token)
  if (hit && hit.expiresAt > now) {
    return hit.value
  }

  try {
    const client = await makeClient(token)
    if (!client) return null
    const info = await client.getUserInfo(true)
    const userid = Number(info.userid)
    if (!Number.isFinite(userid) || userid <= 0) return null

    const value: VerifiedUser = {
      userid,
      nickname: info.nickname?.trim() || `用户#${userid}`,
      email: info.email || undefined,
      avatar: normalizeAvatar(info.userimg),
      identity: Array.isArray(info.identity) ? info.identity : [],
    }
    s.tokenCache.set(token, { value, expiresAt: now + TOKEN_TTL_MS })
    return value
  } catch {
    return null
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchBotToken(
  client: DTClient,
  botUserId: number,
): Promise<string | null> {
  try {
    const dlg = await client.post<{ id?: number }>('/api/dialog/open/user', {
      userid: botUserId,
    })
    const dialogId = Number(dlg.id) || null
    if (!dialogId) return null

    await client.post('/api/dialog/msg/sendtext', {
      dialog_id: dialogId,
      text: '/token',
    })

    for (let i = 0; i < 6; i++) {
      await delay(1500)
      const res = await client.get<{
        list?: Array<{
          type?: string
          msg?: { type?: string; data?: { token?: string } }
        }>
      }>('/api/dialog/msg/list', { dialog_id: dialogId, take: 10 })
      const list = Array.isArray(res.list) ? res.list : []
      for (const m of list) {
        if (
          m.type === 'template' &&
          m.msg?.type === '/token' &&
          m.msg.data?.token
        ) {
          return String(m.msg.data.token)
        }
      }
    }
    return null
  } catch (e) {
    console.error('[uptime] fetchBotToken failed:', (e as Error).message)
    return null
  }
}

let ensureBotInFlight: Promise<{
  userid: number | null
  token: string
} | null> | null = null

export async function ensureBot(
  operatorToken: string | null,
): Promise<{ userid: number | null; token: string } | null> {
  const cached = getBotConfig()
  if (cached.token) {
    return { userid: cached.userid, token: cached.token }
  }
  if (!operatorToken) return null

  if (ensureBotInFlight) return ensureBotInFlight

  ensureBotInFlight = (async () => {
    try {
      const client = await makeClient(operatorToken)
      if (!client) return null
      const name = cached.name || DEFAULT_BOT_NAME

      let botId: number | null = null
      try {
        const list = await client.get<{
          list?: Array<{ id?: number; name?: string }>
        }>('/api/users/bot/list')
        const found = (list.list ?? []).find((b) => b.name === name)
        if (found) botId = Number(found.id) || null
      } catch {
        // fallback to create
      }

      if (!botId) {
        const created = await client.post<{ id?: number }>(
          '/api/users/bot/edit',
          { name },
        )
        botId = Number(created.id) || null
      }
      if (!botId) return null

      const token = await fetchBotToken(client, botId)
      if (!token) return null

      setBotConfig({ userid: botId, token, name })
      return { userid: botId, token }
    } catch (e) {
      console.error('[uptime] ensureBot failed:', (e as Error).message)
      return null
    } finally {
      ensureBotInFlight = null
    }
  })()

  return ensureBotInFlight
}

export async function notifyUser(
  userid: number,
  text: string,
  operatorToken: string | null = null,
): Promise<boolean> {
  if (!userid || userid <= 0 || !text) return false
  const s = serverState()
  if (s.customNotifySender) {
    return s.customNotifySender(userid, text, operatorToken)
  }

  try {
    const bot = await ensureBot(operatorToken)
    if (bot?.token) {
      const client = await makeClient(bot.token)
      if (client) {
        const dlg = await client.post<{ id?: number }>(
          '/api/dialog/open/user',
          { userid },
        )
        const dialogId = Number(dlg.id) || null
        if (dialogId) {
          await client.post('/api/dialog/msg/sendtext', {
            dialog_id: dialogId,
            text,
            text_type: 'md',
          })
          return true
        }
      }
    }

    if (operatorToken) {
      const client = await makeClient(operatorToken)
      if (client) {
        await client.sendBotMessage({
          userid,
          text,
          bot_name: DEFAULT_BOT_NAME,
        })
        return true
      }
    }
    return false
  } catch (e) {
    console.error('[uptime] notifyUser failed:', (e as Error).message)
    return false
  }
}

export async function notifyGroup(
  dialogId: number,
  text: string,
  operatorToken: string | null = null,
): Promise<boolean> {
  if (!dialogId || dialogId <= 0 || !text) return false
  const s = serverState()
  if (s.customGroupNotifySender) {
    return s.customGroupNotifySender(dialogId, text, operatorToken)
  }

  try {
    const bot = await ensureBot(operatorToken)
    const token = bot?.token || operatorToken
    if (!token) return false
    const client = await makeClient(token)
    if (!client) return false
    await client.post('/api/dialog/msg/sendtext', {
      dialog_id: dialogId,
      text,
      text_type: 'md',
    })
    return true
  } catch (e) {
    console.error('[uptime] notifyGroup failed:', (e as Error).message)
    return false
  }
}

export async function syncUserBadge(
  userid: number,
  count: number,
): Promise<void> {
  const s = serverState()
  if (s.customBadgeSetter) {
    await s.customBadgeSetter(userid, count)
    return
  }

  const secret = process.env.APP_SECRET?.trim()
  if (!secret || !userid || userid <= 0) return
  try {
    const client = await makeClient('', { appid: appId(), secret })
    if (!client) return
    if (count > 0) {
      await client.setAppBadge(userid, { count, menuKey: 'home' })
    } else {
      await client.setAppBadge(userid, {
        count: 0,
        dot: false,
        menuKey: 'home',
      })
    }
  } catch (e) {
    console.error('[uptime] syncUserBadge failed:', (e as Error).message)
  }
}

/** 构造 DooTask 聊天卡片内的 .open-micro-app 深链按钮 */
export function buildOpenUptimeCard(
  query: Record<string, string>,
  label: string,
): string {
  const id = appId()
  const encoded = JSON.stringify(query)
  return `> <div class="open-micro-app" data-app-id="${id}" data-app-key="home" data-app-query='${encoded}'>${label}</div>`
}

/**
 * 可选联动 oncall 插件的当前值班接口（GET /apps/oncall/api/current-oncall?schedule=<slug>），
 * 失败或未安装时静默降级返回空数组，不阻塞告警发送。
 */
export async function fetchCurrentOncallUsers(
  baseUrl: string,
  scheduleSlug: string,
  operatorToken: string | null = null,
): Promise<Array<UserLite>> {
  const custom = serverState().customOncallFetcher
  if (custom) return custom(baseUrl, scheduleSlug, operatorToken)

  try {
    const url = new URL(
      baseUrl || 'http://oncall:3000/apps/oncall/api/current-oncall',
    )
    if (scheduleSlug.trim()) {
      url.searchParams.set('schedule', scheduleSlug.trim())
    }
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (operatorToken) {
      headers.Authorization = `Bearer ${operatorToken}`
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    const res = await fetch(url.toString(), {
      headers,
      signal: controller.signal,
    }).finally(() => clearTimeout(timer))

    if (!res.ok) return []
    const json = (await res.json()) as {
      items?: Array<{
        primaryUserId?: number
        primaryName?: string
        primaryAvatar?: string
        backupUserId?: number | null
        backupName?: string
        backupAvatar?: string
      }>
    }
    const seen = new Map<number, UserLite>()
    for (const item of json.items ?? []) {
      const pid = Number(item.primaryUserId)
      if (pid > 0 && !seen.has(pid)) {
        seen.set(pid, {
          userid: pid,
          nickname: item.primaryName || `值班人#${pid}`,
          avatar: item.primaryAvatar || undefined,
        })
      }
      const bid = Number(item.backupUserId)
      if (bid > 0 && !seen.has(bid)) {
        seen.set(bid, {
          userid: bid,
          nickname: item.backupName || `备值班#${bid}`,
          avatar: item.backupAvatar || undefined,
        })
      }
    }
    return Array.from(seen.values())
  } catch {
    return []
  }
}
