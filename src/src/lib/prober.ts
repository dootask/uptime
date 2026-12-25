import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import type { TLSSocket } from 'node:tls'
import type { CheckStatus, DnsRecordType, HttpMethod, Monitor } from '#/lib/types'

const MAX_BODY_BYTES = 256 * 1024 // 256 KB strict cap to protect memory & event loop
const MAX_REDIRECTS = 3

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
  'fd00:ec2::254',
])

export function allowPrivateNet(): boolean {
  return process.env.UPTIME_ALLOW_PRIVATE_NET !== 'false'
}

function parseIpv4(ip: string): Array<number> | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const nums = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return -1
    const n = Number(p)
    return n >= 0 && n <= 255 ? n : -1
  })
  return nums.every((n) => n >= 0) ? nums : null
}

/** 无论 UPTIME_ALLOW_PRIVATE_NET 如何配置，始终禁止的云元数据与链路本地段 */
export function isAlwaysBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!ip) return true
  if (BLOCKED_METADATA_HOSTS.has(ip)) return true

  // IPv4-mapped IPv6 (e.g. ::ffff:169.254.169.254)
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
  if (v4Mapped) {
    return isAlwaysBlockedIp(v4Mapped[1])
  }

  const v4 = parseIpv4(ip)
  if (v4) {
    const [a, b, c, d] = v4
    // 169.254.0.0/16 (Link-local & AWS/GCP/Azure metadata)
    if (a === 169 && b === 254) return true
    // 100.100.100.200 (Alibaba Cloud metadata)
    if (a === 100 && b === 100 && c === 100 && d === 200) return true
    // 0.0.0.0/8
    if (a === 0) return true
    return false
  }

  // IPv6 link-local fe80::/10 & AWS IMDSv2 fd00:ec2::/32
  if (
    ip.startsWith('fe8') ||
    ip.startsWith('fe9') ||
    ip.startsWith('fea') ||
    ip.startsWith('feb') ||
    ip.startsWith('fd00:ec2:')
  ) {
    return true
  }
  return false
}

/** 内网/回环段判断（当 UPTIME_ALLOW_PRIVATE_NET=false 时禁止） */
export function isPrivateOrLoopbackIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (ip === '::1' || ip === '::' || ip === 'localhost') return true

  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
  if (v4Mapped) {
    return isPrivateOrLoopbackIp(v4Mapped[1])
  }

  const v4 = parseIpv4(ip)
  if (v4) {
    const [a, b] = v4
    if (a === 127) return true // 127.0.0.0/8
    if (a === 10) return true // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
    if (a === 192 && b === 168) return true // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
    return false
  }

  // IPv6 ULA fc00::/7
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true
  return false
}

export function validateHostnameStatic(
  rawHost: string,
  allowPrivate = allowPrivateNet(),
): { ok: true; host: string } | { ok: false; error: string } {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (!host) {
    return { ok: false, error: '目标主机名不能为空' }
  }

  if (
    BLOCKED_METADATA_HOSTS.has(host) ||
    host.endsWith('.metadata.google.internal')
  ) {
    return {
      ok: false,
      error: `SSRF 安全策略拦截：禁止探测云元数据地址 (${host})`,
    }
  }

  if (net.isIP(host)) {
    if (isAlwaysBlockedIp(host)) {
      return {
        ok: false,
        error: `SSRF 安全策略拦截：禁止探测链路本地或云元数据网段 (${host})`,
      }
    }
    if (!allowPrivate && isPrivateOrLoopbackIp(host)) {
      return {
        ok: false,
        error: `当前已禁用内网探测（UPTIME_ALLOW_PRIVATE_NET=false），禁止访问私网地址 (${host})`,
      }
    }
    return { ok: true, host }
  }

  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost'))) {
    return {
      ok: false,
      error: '当前已禁用内网探测，禁止访问 localhost',
    }
  }

  return { ok: true, host }
}

/** 结合静态检查与 DNS 解析结果复核 SSRF 边界（防止 DNS 重绑定到 169.254.169.254） */
export async function resolveAndValidateHost(
  rawHost: string,
  allowPrivate = allowPrivateNet(),
): Promise<{ ok: true; host: string } | { ok: false; error: string }> {
  const staticCheck = validateHostnameStatic(rawHost, allowPrivate)
  if (!staticCheck.ok) return staticCheck

  const host = staticCheck.host
  if (net.isIP(host)) {
    return { ok: true, host }
  }

  try {
    const records = await dns.promises.lookup(host, { all: true })
    for (const r of records) {
      if (isAlwaysBlockedIp(r.address)) {
        return {
          ok: false,
          error: `SSRF 安全策略拦截：域名 ${host} 解析到受限元数据/链路本地地址 (${r.address})`,
        }
      }
      if (!allowPrivate && isPrivateOrLoopbackIp(r.address)) {
        return {
          ok: false,
          error: `当前已禁用内网探测，域名 ${host} 解析到私网地址 (${r.address})`,
        }
      }
    }
  } catch {
    // 若 DNS 解析失败，交给后续具体协议探针按正常不可达处理
  }
  return { ok: true, host }
}

export function validateProbeTargetInput(
  type: Monitor['type'],
  target: string,
  allowPrivate = allowPrivateNet(),
): { ok: true } | { ok: false; error: string } {
  const trimmed = target.trim()
  if (!trimmed) return { ok: false, error: '监控目标不能为空' }

  if (type === 'heartbeat') {
    if (trimmed.length > 120) {
      return { ok: false, error: '心跳标识长度不能超过 120 字符' }
    }
    return { ok: true }
  }

  if (type === 'http') {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return { ok: false, error: '请输入合法的 HTTP/HTTPS URL' }
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, error: 'HTTP 监控仅支持 http:// 或 https:// 协议' }
    }
    const hostCheck = validateHostnameStatic(url.hostname, allowPrivate)
    return hostCheck.ok ? { ok: true } : hostCheck
  }

  if (type === 'tcp') {
    const parsed = parseTcpTarget(trimmed)
    if (!parsed) {
      return {
        ok: false,
        error: 'TCP 目标格式应为 host:port（端口范围 1-65535）',
      }
    }
    const hostCheck = validateHostnameStatic(parsed.host, allowPrivate)
    return hostCheck.ok ? { ok: true } : hostCheck
  }

  if (type === 'dns') {
    const hostCheck = validateHostnameStatic(trimmed, allowPrivate)
    return hostCheck.ok ? { ok: true } : hostCheck
  }

  return { ok: false, error: '不支持的监控类型' }
}

export function parseTcpTarget(
  target: string,
): { host: string; port: number } | null {
  const trimmed = target.trim()
  // Support [ipv6]:port or host:port
  const m6 = /^\[([^\]]+)\]:(\d+)$/.exec(trimmed)
  if (m6) {
    const port = Number(m6[2])
    if (port >= 1 && port <= 65535) return { host: m6[1], port }
    return null
  }
  const idx = trimmed.lastIndexOf(':')
  if (idx <= 0) return null
  const host = trimmed.slice(0, idx).trim()
  const port = Number(trimmed.slice(idx + 1).trim())
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host, port }
}

export interface ProbeOutcome {
  status: CheckStatus
  latencyMs: number
  statusCode: number | null
  message: string
  sslDaysRemaining: number | null
  sslExpiresAt: string | null
  sslIssuer: string | null
}

type CustomProberFn = (monitor: Monitor) => Promise<ProbeOutcome>
const PROBER_TEST_KEY = Symbol.for('uptime.prober.test-override')

export function setProberForTesting(fn: CustomProberFn | null): void {
  const g = globalThis as unknown as Record<symbol, CustomProberFn | null>
  g[PROBER_TEST_KEY] = fn
}

function getTestProber(): CustomProberFn | null {
  const g = globalThis as unknown as Record<
    symbol,
    CustomProberFn | null | undefined
  >
  return g[PROBER_TEST_KEY] ?? null
}

async function probeHttp(
  urlStr: string,
  options: {
    method: HttpMethod
    expectedStatus: number
    keyword: string
    headers: Record<string, string>
    timeoutMs: number
  },
  redirectsLeft = MAX_REDIRECTS,
): Promise<ProbeOutcome> {
  let url: URL
  try {
    url = new URL(urlStr)
  } catch {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: '无效的 HTTP 目标地址',
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: '仅支持 http/https 协议',
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }

  const hostCheck = await resolveAndValidateHost(url.hostname)
  if (!hostCheck.ok) {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: hostCheck.error,
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }

  const start = Date.now()
  const isHttps = url.protocol === 'https:'
  const mod = isHttps ? https : http

  return new Promise<ProbeOutcome>((resolve) => {
    let settled = false
    const finish = (outcome: ProbeOutcome) => {
      if (settled) return
      settled = true
      resolve(outcome)
    }

    const req = mod.request(
      url,
      {
        method: options.method || 'GET',
        timeout: Math.min(30_000, Math.max(1000, options.timeoutMs || 5000)),
        headers: {
          'User-Agent': 'DooTask-Uptime-Prober/0.1.0',
          Accept: '*/*',
          ...options.headers,
        },
        rejectUnauthorized: true,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0

        // Follow redirects with SSRF re-validation
        if (
          statusCode >= 300 &&
          statusCode < 400 &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          res.resume()
          try {
            const nextUrl = new URL(res.headers.location, url).toString()
            void probeHttp(nextUrl, options, redirectsLeft - 1).then(finish)
            return
          } catch {
            // fall through
          }
        }

        // Extract TLS certificate expiry for HTTPS
        let sslDaysRemaining: number | null = null
        let sslExpiresAt: string | null = null
        let sslIssuer: string | null = null
        if (isHttps) {
          try {
            const tlsSock = res.socket as TLSSocket
            const cert = tlsSock.getPeerCertificate?.()
            if (cert && cert.valid_to) {
              const expDate = new Date(cert.valid_to)
              if (!Number.isNaN(expDate.getTime())) {
                sslExpiresAt = expDate.toISOString()
                sslDaysRemaining = Math.floor(
                  (expDate.getTime() - Date.now()) / 86_400_000,
                )
              }
              const issuerObj = cert.issuer as
                | Record<string, string>
                | undefined
              sslIssuer =
                issuerObj?.O || issuerObj?.CN || null
            }
          } catch {
            // ignore cert parse error
          }
        }

        const chunks: Array<Buffer> = []
        let totalBytes = 0
        const needBody = Boolean(options.keyword.trim())

        res.on('data', (chunk: Buffer) => {
          if (!needBody) return
          if (totalBytes >= MAX_BODY_BYTES) return
          const remain = MAX_BODY_BYTES - totalBytes
          const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk
          chunks.push(slice)
          totalBytes += slice.length
        })

        res.on('end', () => {
          const latencyMs = Math.max(1, Date.now() - start)
          const expected = options.expectedStatus || 200
          if (statusCode !== expected) {
            finish({
              status: 'down',
              latencyMs,
              statusCode,
              message: `状态码不匹配：期望 ${expected}，实际 ${statusCode}`,
              sslDaysRemaining,
              sslExpiresAt,
              sslIssuer,
            })
            return
          }

          if (needBody) {
            const text = Buffer.concat(chunks).toString('utf8')
            if (!text.includes(options.keyword.trim())) {
              finish({
                status: 'down',
                latencyMs,
                statusCode,
                message: `响应体未包含关键字「${options.keyword.trim()}」`,
                sslDaysRemaining,
                sslExpiresAt,
                sslIssuer,
              })
              return
            }
          }

          const isSlow = latencyMs > Math.max(1500, options.timeoutMs * 0.7)
          finish({
            status: isSlow ? 'degraded' : 'up',
            latencyMs,
            statusCode,
            message: isSlow
              ? `HTTP ${statusCode}（响应较慢 ${latencyMs}ms）`
              : `HTTP ${statusCode} OK`,
            sslDaysRemaining,
            sslExpiresAt,
            sslIssuer,
          })
        })

        res.on('error', (err) => {
          finish({
            status: 'down',
            latencyMs: Math.max(1, Date.now() - start),
            statusCode,
            message: `读取响应失败：${err.message}`,
            sslDaysRemaining,
            sslExpiresAt,
            sslIssuer,
          })
        })
      },
    )

    req.on('timeout', () => {
      req.destroy()
      finish({
        status: 'down',
        latencyMs: Math.max(1, Date.now() - start),
        statusCode: null,
        message: `HTTP 请求超时（>${options.timeoutMs}ms）`,
        sslDaysRemaining: null,
        sslExpiresAt: null,
        sslIssuer: null,
      })
    })

    req.on('error', (err) => {
      finish({
        status: 'down',
        latencyMs: Math.max(1, Date.now() - start),
        statusCode: null,
        message: `HTTP 探测失败：${err.message}`,
        sslDaysRemaining: null,
        sslExpiresAt: null,
        sslIssuer: null,
      })
    })

    req.end()
  })
}

async function probeTcp(
  target: string,
  timeoutMs: number,
): Promise<ProbeOutcome> {
  const parsed = parseTcpTarget(target)
  if (!parsed) {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: 'TCP 目标格式错误，需为 host:port',
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }

  const hostCheck = await resolveAndValidateHost(parsed.host)
  if (!hostCheck.ok) {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: hostCheck.error,
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }

  const start = Date.now()
  const safeTimeout = Math.min(30_000, Math.max(1000, timeoutMs || 5000))

  return new Promise<ProbeOutcome>((resolve) => {
    let settled = false
    const finish = (outcome: ProbeOutcome) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(outcome)
    }

    const socket = net.createConnection({
      host: parsed.host,
      port: parsed.port,
    })
    socket.setTimeout(safeTimeout)

    socket.on('connect', () => {
      const latencyMs = Math.max(1, Date.now() - start)
      finish({
        status: 'up',
        latencyMs,
        statusCode: null,
        message: `TCP ${parsed.host}:${parsed.port} 连通`,
        sslDaysRemaining: null,
        sslExpiresAt: null,
        sslIssuer: null,
      })
    })

    socket.on('timeout', () => {
      finish({
        status: 'down',
        latencyMs: Math.max(1, Date.now() - start),
        statusCode: null,
        message: `TCP 连接超时（>${safeTimeout}ms）`,
        sslDaysRemaining: null,
        sslExpiresAt: null,
        sslIssuer: null,
      })
    })

    socket.on('error', (err) => {
      finish({
        status: 'down',
        latencyMs: Math.max(1, Date.now() - start),
        statusCode: null,
        message: `TCP 连接失败：${err.message}`,
        sslDaysRemaining: null,
        sslExpiresAt: null,
        sslIssuer: null,
      })
    })
  })
}

async function probeDns(
  host: string,
  recordType: DnsRecordType,
  expected: string,
  timeoutMs: number,
): Promise<ProbeOutcome> {
  const staticCheck = validateHostnameStatic(host)
  if (!staticCheck.ok) {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: staticCheck.error,
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }

  const start = Date.now()
  const safeTimeout = Math.min(30_000, Math.max(1000, timeoutMs || 5000))

  const doResolve = async (): Promise<Array<string>> => {
    switch (recordType) {
      case 'AAAA':
        return dns.promises.resolve6(staticCheck.host)
      case 'CNAME':
        return dns.promises.resolveCname(staticCheck.host)
      case 'TXT': {
        const rows = await dns.promises.resolveTxt(staticCheck.host)
        return rows.map((parts) => parts.join(''))
      }
      case 'MX': {
        const rows = await dns.promises.resolveMx(staticCheck.host)
        return rows.map((r) => `${r.priority} ${r.exchange}`)
      }
      case 'A':
      default:
        return dns.promises.resolve4(staticCheck.host)
    }
  }

  try {
    const records = await Promise.race([
      doResolve(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`DNS 查询超时（>${safeTimeout}ms）`)), safeTimeout),
      ),
    ])
    const latencyMs = Math.max(1, Date.now() - start)

    if (!records || records.length === 0) {
      return {
        status: 'down',
        latencyMs,
        statusCode: null,
        message: `DNS ${recordType} 未返回记录`,
        sslDaysRemaining: null,
        sslExpiresAt: null,
        sslIssuer: null,
      }
    }

    const exp = expected.trim()
    if (exp && !records.some((r) => r.includes(exp))) {
      return {
        status: 'down',
        latencyMs,
        statusCode: null,
        message: `DNS ${recordType} 返回 [${records.slice(0, 3).join(', ')}]，未匹配期望值「${exp}」`,
        sslDaysRemaining: null,
        sslExpiresAt: null,
        sslIssuer: null,
      }
    }

    return {
      status: 'up',
      latencyMs,
      statusCode: null,
      message: `DNS ${recordType} OK: ${records.slice(0, 3).join(', ')}`,
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Math.max(1, Date.now() - start),
      statusCode: null,
      message: `DNS 探测失败：${(err as Error).message}`,
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }
}

function probeHeartbeatFreshness(monitor: Monitor): ProbeOutcome {
  if (!monitor.lastCheckedAt) {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: '尚未收到任何心跳上报',
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }
  const lastMs = new Date(monitor.lastCheckedAt).getTime()
  const elapsedSec = Math.round((Date.now() - lastMs) / 1000)
  const graceSec = monitor.intervalSec * Math.max(1, monitor.retryThreshold) + 30
  if (elapsedSec > graceSec) {
    return {
      status: 'down',
      latencyMs: 0,
      statusCode: null,
      message: `心跳超时：距上次上报已过去 ${elapsedSec}s（阈值为 ${graceSec}s）`,
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }
  }
  return {
    status: 'up',
    latencyMs: monitor.lastLatencyMs ?? 1,
    statusCode: null,
    message: `心跳保活正常（${elapsedSec}s 前收到上报）`,
    sslDaysRemaining: null,
    sslExpiresAt: null,
    sslIssuer: null,
  }
}

/** 对单个监控项执行真实探测 */
export async function executeProbe(monitor: Monitor): Promise<ProbeOutcome> {
  const override = getTestProber()
  if (override) return override(monitor)

  switch (monitor.type) {
    case 'http':
      return probeHttp(monitor.target, {
        method: monitor.method,
        expectedStatus: monitor.expectedStatus,
        keyword: monitor.keyword,
        headers: monitor.headers,
        timeoutMs: monitor.timeoutMs,
      })
    case 'tcp':
      return probeTcp(monitor.target, monitor.timeoutMs)
    case 'dns':
      return probeDns(
        monitor.target,
        monitor.dnsRecordType,
        monitor.dnsExpected,
        monitor.timeoutMs,
      )
    case 'heartbeat':
      return probeHeartbeatFreshness(monitor)
  }
}
