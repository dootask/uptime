import { verifyUserToken } from '#/lib/dootask-server'
import { rememberAdminId } from '#/lib/repo/settings'
import type { AuthUser } from '#/lib/types'

export function getConfiguredAdminIds(): Array<number> {
  return (process.env.UPTIME_ADMINS || '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0)
}

export function resolveIsAdmin(
  userid: number,
  identity: Array<string>,
  configuredAdmins: Array<number>,
): boolean {
  const isSysAdmin = identity.includes('admin')
  if (configuredAdmins.length > 0) {
    return configuredAdmins.includes(userid) || isSysAdmin
  }
  return isSysAdmin
}

/** 仅认 Authorization: Bearer <token>，严禁信任前端自报头 */
export function tokenFrom(request: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

export function unauthorized(error = '未提供有效的身份令牌'): Response {
  return Response.json({ error, code: 'UNAUTHORIZED' }, { status: 401 })
}

export function forbidden(error = '仅监控管理员可执行此操作'): Response {
  return Response.json({ error, code: 'FORBIDDEN' }, { status: 403 })
}

export function badRequest(
  error: string,
  code = 'BAD_REQUEST',
  details?: unknown,
): Response {
  const body: Record<string, unknown> = { error, code }
  if (details !== undefined) body.details = details
  return Response.json(body, { status: 400 })
}

export function notFound(error = '资源不存在', code = 'NOT_FOUND'): Response {
  return Response.json({ error, code }, { status: 404 })
}

export async function requireUser(
  request: Request,
): Promise<AuthUser | Response> {
  const token = tokenFrom(request)
  const configured = getConfiguredAdminIds()

  if (token) {
    const verified = await verifyUserToken(token)
    if (!verified) {
      return unauthorized('身份令牌无效或已过期')
    }
    const isAdmin = resolveIsAdmin(
      verified.userid,
      verified.identity,
      configured,
    )
    if (isAdmin) {
      rememberAdminId(verified.userid)
    }
    return {
      userid: verified.userid,
      nickname: verified.nickname,
      email: verified.email,
      avatar: verified.avatar,
      isAdmin,
    }
  }

  // 非生产模式且未显式强制鉴权时允许本地开发演示
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.UPTIME_FORCE_AUTH !== 'true'
  ) {
    const fallbackId = configured[0] ?? 1
    return {
      userid: fallbackId,
      nickname: '演示管理员',
      email: 'admin@local',
      avatar: '',
      isAdmin: true,
    }
  }

  return unauthorized('未提供有效的身份令牌')
}

export async function requireAdmin(
  request: Request,
): Promise<AuthUser | Response> {
  const user = await requireUser(request)
  if (user instanceof Response) return user
  if (!user.isAdmin) {
    return forbidden('仅巡检管理员可执行此操作')
  }
  return user
}

export async function readJson<T = Record<string, unknown>>(
  request: Request,
): Promise<T | null> {
  try {
    return (await request.json()) as T
  } catch {
    return null
  }
}
