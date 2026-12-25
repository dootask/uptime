import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { getDb, resetDbForTesting } from '#/lib/db'
import {
  setBadgeSetterForTesting,
  setGroupNotifySenderForTesting,
  setNotifySenderForTesting,
  setOncallFetcherForTesting,
  setTokenVerifierForTesting,
} from '#/lib/dootask-server'
import { buildEmbedIframeCode, parseEmbedSearchParams } from '#/lib/embed'
import {
  handleAddIncidentUpdate,
  handleConsumeDownload,
  handleCreateIncident,
  handleCreateMonitor,
  handleCreateStatusPage,
  handleExportSla,
  handleGetPublicLogo,
  handleGetPublicStatusPage,
  handleListMonitors,
  handleMe,
  handleProbeMonitorNow,
  handlePublicHeartbeatPush,
  handleUpdateSettings,
  handleUploadLogo,
} from '#/lib/handlers/uptime'
import {
  setProberForTesting,
  validateHostnameStatic,
  validateProbeTargetInput,
} from '#/lib/prober'

let tmpDir = ''

function makeReq(
  url: string,
  options?: {
    method?: string
    token?: string
    body?: unknown
  },
): Request {
  const headers = new Headers()
  if (options?.token) {
    headers.set('Authorization', `Bearer ${options.token}`)
  }
  let body: BodyInit | undefined
  if (options?.body !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(options.body)
  }
  return new Request(url, {
    method: options?.method ?? 'GET',
    headers,
    body,
  })
}

// Valid minimal 1x1 PNG binary
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uptime-test-'))
  process.env.UPTIME_DB_PATH = path.join(tmpDir, 'uptime.db')
  process.env.UPTIME_LOGOS_DIR = path.join(tmpDir, 'logos')
  process.env.UPTIME_SKIP_SEED = 'false'
  process.env.UPTIME_ALLOW_PRIVATE_NET = 'true'
  process.env.UPTIME_FORCE_AUTH = 'true'
  resetDbForTesting()

  setTokenVerifierForTesting(async (token) => {
    if (token === 'dta_admin') {
      return {
        userid: 1001,
        nickname: '运维管理员',
        email: 'admin@corp.test',
        identity: ['admin'],
      }
    }
    if (token === 'dta_member') {
      return {
        userid: 2002,
        nickname: '普通成员',
        email: 'member@corp.test',
        identity: [],
      }
    }
    return null
  })
  setNotifySenderForTesting(async () => true)
  setGroupNotifySenderForTesting(async () => true)
  setBadgeSetterForTesting(async () => {})
  setOncallFetcherForTesting(async () => [])
  setProberForTesting(null)
})

afterEach(() => {
  resetDbForTesting()
  setTokenVerifierForTesting(null)
  setNotifySenderForTesting(null)
  setGroupNotifySenderForTesting(null)
  setBadgeSetterForTesting(null)
  setOncallFetcherForTesting(null)
  setProberForTesting(null)
  delete process.env.UPTIME_FORCE_AUTH
  delete process.env.UPTIME_ALLOW_PRIVATE_NET
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

describe('Seed & Auth / Permission Boundaries', () => {
  it('seeds 4 realistic demo monitors, 2 notices, and 1 main status page idempotently', async () => {
    getDb()
    // Re-calling getDb does not duplicate seed
    const db = getDb()
    const monCount = (
      db.prepare('SELECT COUNT(*) as c FROM monitors').get() as { c: number }
    ).c
    const incCount = (
      db.prepare('SELECT COUNT(*) as c FROM incidents').get() as { c: number }
    ).c
    const spCount = (
      db.prepare('SELECT COUNT(*) as c FROM status_pages').get() as {
        c: number
      }
    ).c
    expect(monCount).toBe(4)
    expect(incCount).toBe(2)
    expect(spCount).toBe(1)
  })

  it('rejects unauthenticated requests to internal /api/* with HTTP 401', async () => {
    const res1 = await handleMe(makeReq('http://localhost/apps/uptime/api/me'))
    expect(res1.status).toBe(401)

    const res2 = await handleListMonitors(
      makeReq('http://localhost/apps/uptime/api/monitors', {
        token: 'dta_invalid',
      }),
    )
    expect(res2.status).toBe(401)

    const res3 = await handleExportSla(
      makeReq('http://localhost/apps/uptime/api/exports/sla', {
        method: 'POST',
        body: {},
      }),
    )
    expect(res3.status).toBe(401)
  })

  it('enforces admin-only writes (403 for regular member) while allowing reads', async () => {
    const readRes = await handleListMonitors(
      makeReq('http://localhost/apps/uptime/api/monitors', {
        token: 'dta_member',
      }),
    )
    expect(readRes.status).toBe(200)

    const writeRes = await handleCreateMonitor(
      makeReq('http://localhost/apps/uptime/api/monitors', {
        method: 'POST',
        token: 'dta_member',
        body: {
          name: 'Test Service',
          type: 'http',
          target: 'https://example.com',
        },
      }),
    )
    expect(writeRes.status).toBe(403)
  })
})

describe('SSRF Protection Boundaries', () => {
  it('always blocks cloud metadata & link-local ranges even when UPTIME_ALLOW_PRIVATE_NET=true', async () => {
    process.env.UPTIME_ALLOW_PRIVATE_NET = 'true'
    expect(validateHostnameStatic('169.254.169.254').ok).toBe(false)
    expect(validateHostnameStatic('169.254.170.2').ok).toBe(false)
    expect(validateHostnameStatic('metadata.google.internal').ok).toBe(false)
    expect(validateHostnameStatic('100.100.100.200').ok).toBe(false)
    expect(validateHostnameStatic('::ffff:169.254.169.254').ok).toBe(false)
    expect(validateHostnameStatic('fe80::1').ok).toBe(false)

    // Private intranet IS allowed by default (UPTIME_ALLOW_PRIVATE_NET=true)
    expect(validateHostnameStatic('10.0.1.25').ok).toBe(true)
    expect(validateHostnameStatic('192.168.10.8').ok).toBe(true)

    // API rejects creating a metadata monitor
    const res = await handleCreateMonitor(
      makeReq('http://localhost/apps/uptime/api/monitors', {
        method: 'POST',
        token: 'dta_admin',
        body: {
          name: 'Metadata Attack',
          type: 'http',
          target: 'http://169.254.169.254/latest/meta-data/',
        },
      }),
    )
    expect(res.status).toBe(400)
  })

  it('blocks private intranet targets when UPTIME_ALLOW_PRIVATE_NET=false', () => {
    process.env.UPTIME_ALLOW_PRIVATE_NET = 'false'
    expect(validateProbeTargetInput('http', 'http://10.0.0.5:8080/health').ok).toBe(
      false,
    )
    expect(validateProbeTargetInput('tcp', '192.168.1.10:3306').ok).toBe(false)
    expect(validateProbeTargetInput('http', 'http://127.0.0.1:3000').ok).toBe(
      false,
    )
    expect(validateProbeTargetInput('http', 'https://www.dootask.com').ok).toBe(
      true,
    )
  })
})

describe('Probing, Debounce, Auto Incident, MTTR, SSL Alerts & Oncall Integration', () => {
  it('debounces failures by retryThreshold, auto-creates/resolves incident, notifies recipients + oncall + groups, and updates badge', async () => {
    const sentUsers: Array<{ uid: number; text: string }> = []
    const sentGroups: Array<{ gid: number; text: string }> = []
    const badgeUpdates: Array<{ uid: number; count: number }> = []

    setNotifySenderForTesting(async (uid, text) => {
      sentUsers.push({ uid, text })
      return true
    })
    setGroupNotifySenderForTesting(async (gid, text) => {
      sentGroups.push({ gid, text })
      return true
    })
    setBadgeSetterForTesting(async (uid, count) => {
      badgeUpdates.push({ uid, count })
    })
    setOncallFetcherForTesting(async () => [
      { userid: 3003, nickname: '值班工程师' },
    ])

    // Configure alert policy with fixed user + group + oncall enabled
    const cfgRes = await handleUpdateSettings(
      makeReq('http://localhost/apps/uptime/api/settings', {
        method: 'PATCH',
        token: 'dta_admin',
        body: {
          enabled: true,
          sslAlertEnabled: true,
          recipientUsers: [{ userid: 1001, nickname: '运维管理员' }],
          recipientGroups: [{ dialogId: 888, name: 'SRE 告警群' }],
          oncallEnabled: true,
          oncallScheduleSlug: 'sre-core',
        },
      }),
    )
    expect(cfgRes.status).toBe(200)

    // Create HTTP monitor with retryThreshold=2
    const createRes = await handleCreateMonitor(
      makeReq('http://localhost/apps/uptime/api/monitors', {
        method: 'POST',
        token: 'dta_admin',
        body: {
          name: '支付核心接口',
          groupName: '核心业务',
          type: 'http',
          target: 'https://pay.corp.example/health',
          intervalSec: 60,
          timeoutMs: 3000,
          retryThreshold: 2,
        },
      }),
    )
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as { monitor: { id: string } }
    const monId = created.monitor.id

    // 1st failure -> degraded (debounced, no incident yet)
    setProberForTesting(async () => ({
      status: 'down',
      latencyMs: 3001,
      statusCode: null,
      message: 'HTTP timeout',
      sslDaysRemaining: null,
      sslExpiresAt: null,
      sslIssuer: null,
    }))
    const p1 = (await (
      await handleProbeMonitorNow(
        makeReq(`http://localhost/apps/uptime/api/monitors/${monId}/probe`, {
          method: 'POST',
          token: 'dta_admin',
        }),
        monId,
      )
    ).json()) as {
      monitor: { status: string; consecutiveFailures: number }
      flippedToDown: boolean
    }
    expect(p1.monitor.status).toBe('degraded')
    expect(p1.monitor.consecutiveFailures).toBe(1)
    expect(p1.flippedToDown).toBe(false)
    expect(sentUsers.length).toBe(0)

    // 2nd consecutive failure -> flips to down, auto-creates incident, alerts 1001 + 3003 (oncall) + group 888, badge = 1
    const p2 = (await (
      await handleProbeMonitorNow(
        makeReq(`http://localhost/apps/uptime/api/monitors/${monId}/probe`, {
          method: 'POST',
          token: 'dta_admin',
        }),
        monId,
      )
    ).json()) as {
      monitor: { status: string }
      flippedToDown: boolean
      incident: { id: string; status: string } | null
    }
    expect(p2.monitor.status).toBe('down')
    expect(p2.flippedToDown).toBe(true)
    expect(p2.incident?.status).toBe('investigating')
    expect(sentUsers.some((m) => m.uid === 1001 && m.text.includes('服务宕机告警'))).toBe(true)
    expect(sentUsers.some((m) => m.uid === 3003 && m.text.includes('open-micro-app'))).toBe(true)
    expect(sentGroups.some((m) => m.gid === 888 && m.text.includes('支付核心接口'))).toBe(true)
    expect(badgeUpdates.some((b) => b.uid === 1001 && b.count === 1)).toBe(true)

    // Next probe succeeds with SSL expiring in 12 days -> auto-resolves incident with MTTR, triggers recovery alert + SSL 14d alert
    const sslExp = new Date(Date.now() + 12 * 86_400_000).toISOString()
    setProberForTesting(async () => ({
      status: 'up',
      latencyMs: 42,
      statusCode: 200,
      message: 'HTTP 200 OK',
      sslDaysRemaining: 12,
      sslExpiresAt: sslExp,
      sslIssuer: "Let's Encrypt",
    }))
    const p3 = (await (
      await handleProbeMonitorNow(
        makeReq(`http://localhost/apps/uptime/api/monitors/${monId}/probe`, {
          method: 'POST',
          token: 'dta_admin',
        }),
        monId,
      )
    ).json()) as {
      monitor: { status: string; sslDaysRemaining: number }
      flippedToUp: boolean
      incident: { status: string; mttrSeconds: number | null } | null
    }
    expect(p3.monitor.status).toBe('up')
    expect(p3.monitor.sslDaysRemaining).toBe(12)
    expect(p3.flippedToUp).toBe(true)
    expect(p3.incident?.status).toBe('resolved')
    expect(p3.incident?.mttrSeconds).not.toBeNull()
    expect(sentUsers.some((m) => m.text.includes('服务已恢复'))).toBe(true)
    expect(sentUsers.some((m) => m.text.includes('SSL 证书即将到期'))).toBe(true)
    expect(badgeUpdates.at(-1)?.count).toBe(0)

    // 4th probe with same 12d SSL should NOT send duplicate SSL alert
    const prevCount = sentUsers.length
    await handleProbeMonitorNow(
      makeReq(`http://localhost/apps/uptime/api/monitors/${monId}/probe`, {
        method: 'POST',
        token: 'dta_admin',
      }),
      monId,
    )
    expect(sentUsers.length).toBe(prevCount)
  })

  it('accepts unauthenticated Heartbeat push via /api/public/push/:token', async () => {
    const createRes = await handleCreateMonitor(
      makeReq('http://localhost/apps/uptime/api/monitors', {
        method: 'POST',
        token: 'dta_admin',
        body: {
          name: '财务对账脚本',
          groupName: '定时脚本',
          type: 'heartbeat',
          target: 'cron-finance-reconcile',
          intervalSec: 300,
        },
      }),
    )
    const { monitor } = (await createRes.json()) as {
      monitor: { id: string; heartbeatToken: string }
    }
    expect(monitor.heartbeatToken).toBeTruthy()

    const pushRes = await handlePublicHeartbeatPush(
      new Request(
        `http://localhost/apps/uptime/api/public/push/${monitor.heartbeatToken}?status=up&ping=25&msg=all-good`,
      ),
      monitor.heartbeatToken,
    )
    expect(pushRes.status).toBe(200)
    const pushJson = (await pushRes.json()) as { ok: boolean; status: string }
    expect(pushJson.ok).toBe(true)
    expect(pushJson.status).toBe('up')
  })
})

describe('Public Status Page, Embed Mode & Brand Logo Upload Security', () => {
  it('returns sanitized 90-day public status payload without auth and never leaks internal target/headers', async () => {
    const res = handleGetPublicStatusPage('main')
    expect(res.status).toBe(200)
    const payload = (await res.json()) as {
      slug: string
      overallStatus: string
      groups: Array<{
        name: string
        monitors: Array<Record<string, unknown>>
      }>
    }
    expect(payload.slug).toBe('main')
    expect(payload.overallStatus).toBe('operational')
    const firstMon = payload.groups[0].monitors[0]
    expect(Array.isArray(firstMon.daily90)).toBe(true)
    expect((firstMon.daily90 as Array<unknown>).length).toBe(90)
    // Sanitization check: internal fields must NOT exist
    expect('target' in firstMon).toBe(false)
    expect('headers' in firstMon).toBe(false)
    expect('heartbeatToken' in firstMon).toBe(false)
    expect('lastError' in firstMon).toBe(false)
  })

  it('rejects SVG logos and fake PNGs, accepts valid PNG logo', async () => {
    // 1. Reject .svg
    const svgFd = new FormData()
    svgFd.append(
      'file',
      new File(['<svg><script>alert(1)</script></svg>'], 'evil.svg', {
        type: 'image/svg+xml',
      }),
    )
    const svgRes = await handleUploadLogo(
      new Request('http://localhost/apps/uptime/api/logos', {
        method: 'POST',
        headers: { Authorization: 'Bearer dta_admin' },
        body: svgFd,
      }),
    )
    expect(svgRes.status).toBe(400)

    // 2. Reject fake .png with SVG bytes
    const fakeFd = new FormData()
    fakeFd.append(
      'file',
      new File(['<svg onload="alert(1)"></svg>'], 'spoof.png', {
        type: 'image/png',
      }),
    )
    const fakeRes = await handleUploadLogo(
      new Request('http://localhost/apps/uptime/api/logos', {
        method: 'POST',
        headers: { Authorization: 'Bearer dta_admin' },
        body: fakeFd,
      }),
    )
    expect(fakeRes.status).toBe(400)

    // 3. Accept real PNG
    const okFd = new FormData()
    okFd.append(
      'file',
      new File([VALID_PNG_BYTES], 'brand.png', { type: 'image/png' }),
    )
    const okRes = await handleUploadLogo(
      new Request('http://localhost/apps/uptime/api/logos', {
        method: 'POST',
        headers: { Authorization: 'Bearer dta_admin' },
        body: okFd,
      }),
    )
    expect(okRes.status).toBe(201)
    const { logo } = (await okRes.json()) as {
      logo: { id: string; url: string }
    }
    const pubLogo = handleGetPublicLogo(logo.id)
    expect(pubLogo.status).toBe(200)
    expect(pubLogo.headers.get('Content-Type')).toBe('image/png')
    expect(pubLogo.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })

  it('generates and parses ?embed=1 iframe URLs cleanly', () => {
    const code = buildEmbedIframeCode('https://oa.example.com', 'main', {
      hideHeader: true,
      theme: 'dark',
      lang: 'en',
    })
    expect(code).toContain(
      'https://oa.example.com/apps/uptime/s/main?embed=1&hideHeader=1&theme=dark&lang=en',
    )
    expect(code).toContain('color-scheme:dark;')
    const parsed = parseEmbedSearchParams('?embed=1&hideHeader=1&theme=dark&lang=en')
    expect(parsed).toEqual({
      embed: true,
      hideHeader: true,
      theme: 'dark',
      lang: 'en',
    })
  })

  it('supports creating status page & manual incident timeline updates', async () => {
    const spRes = await handleCreateStatusPage(
      makeReq('http://localhost/apps/uptime/api/status-pages', {
        method: 'POST',
        token: 'dta_admin',
        body: {
          slug: 'external-api',
          title: '开放平台状态页',
          groups: ['核心业务'],
          showIncidents: true,
          published: true,
        },
      }),
    )
    expect(spRes.status).toBe(201)

    const incRes = await handleCreateIncident(
      makeReq('http://localhost/apps/uptime/api/incidents', {
        method: 'POST',
        token: 'dta_admin',
        body: {
          kind: 'incident',
          title: '消息队列短暂积压',
          severity: 'minor',
          summary: '正在扩容消费者实例',
        },
      }),
    )
    expect(incRes.status).toBe(201)
    const { incident } = (await incRes.json()) as {
      incident: { id: string }
    }

    const updRes = await handleAddIncidentUpdate(
      makeReq(`http://localhost/apps/uptime/api/incidents/${incident.id}/updates`, {
        method: 'POST',
        token: 'dta_admin',
        body: {
          status: 'resolved',
          message: '扩容完成，积压已清零。',
        },
      }),
      incident.id,
    )
    expect(updRes.status).toBe(201)
    const { incident: updated } = (await updRes.json()) as {
      incident: { status: string; updates: Array<unknown> }
    }
    expect(updated.status).toBe('resolved')
    expect(updated.updates.length).toBe(2)
  })
})

describe('Monthly SLA True Excel (.xlsx) & CSV Export', () => {
  it('generates dual-worksheet .xlsx binary via 60s one-time download token and supports CSV fallback', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const start = new Date(Date.now() - 29 * 86_400_000)
      .toISOString()
      .slice(0, 10)

    const signRes = await handleExportSla(
      makeReq('http://localhost/apps/uptime/api/exports/sla', {
        method: 'POST',
        token: 'dta_member',
        body: { startDate: start, endDate: today, format: 'xlsx' },
      }),
    )
    expect(signRes.status).toBe(200)
    const signed = (await signRes.json()) as {
      downloadUrl: string
      filename: string
      format: string
      expiresIn: number
    }
    expect(signed.format).toBe('xlsx')
    expect(signed.filename.endsWith('.xlsx')).toBe(true)
    expect(signed.expiresIn).toBe(60)

    const token = signed.downloadUrl.split('/').pop()!
    const dlRes = handleConsumeDownload(token)
    expect(dlRes.status).toBe(200)
    expect(dlRes.headers.get('Content-Type')).toContain('spreadsheetml.sheet')

    const buf = Buffer.from(await dlRes.arrayBuffer())
    // ZIP/XLSX magic header PK\x03\x04
    expect(buf[0]).toBe(0x50)
    expect(buf[1]).toBe(0x4b)

    const wb = XLSX.read(buf, { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['服务 SLA 汇总', '故障事件明细'])
    const slaRows = XLSX.utils.sheet_to_json<Array<unknown>>(
      wb.Sheets['服务 SLA 汇总'],
      { header: 1 },
    )
    expect(slaRows.length).toBe(5) // header + 4 seeded monitors
    expect(slaRows[0]).toContain('可用率 (%)')

    const incRows = XLSX.utils.sheet_to_json<Array<unknown>>(
      wb.Sheets['故障事件明细'],
      { header: 1 },
    )
    expect(incRows.length).toBeGreaterThanOrEqual(2)

    // One-time token cannot be consumed twice
    expect(handleConsumeDownload(token).status).toBe(404)

    // CSV compatibility mode
    const csvSign = (await (
      await handleExportSla(
        makeReq('http://localhost/apps/uptime/api/exports/sla', {
          method: 'POST',
          token: 'dta_member',
          body: { startDate: start, endDate: today, format: 'csv' },
        }),
      )
    ).json()) as { downloadUrl: string; format: string }
    expect(csvSign.format).toBe('csv')
    const csvRes = handleConsumeDownload(csvSign.downloadUrl.split('/').pop()!)
    expect(csvRes.status).toBe(200)
    const csvText = await csvRes.text()
    expect(csvText).toContain('监控名称')
  })
})
