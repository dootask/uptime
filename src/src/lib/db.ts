import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

const DB_SYMBOL = Symbol.for('uptime.db.singleton')

interface DbGlobal {
  [DB_SYMBOL]?: Database.Database
}

export function resolveDbPath(): string {
  if (process.env.UPTIME_DB_PATH) {
    return process.env.UPTIME_DB_PATH
  }
  const prodDir = '/app/data'
  if (process.env.NODE_ENV === 'production' || fs.existsSync(prodDir)) {
    return path.join(prodDir, 'uptime.db')
  }
  return path.join(process.cwd(), 'data', 'uptime.db')
}

function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS monitors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '核心业务',
      type TEXT NOT NULL,
      target TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT 'GET',
      expected_status INTEGER NOT NULL DEFAULT 200,
      keyword TEXT NOT NULL DEFAULT '',
      headers_json TEXT NOT NULL DEFAULT '{}',
      dns_record_type TEXT NOT NULL DEFAULT 'A',
      dns_expected TEXT NOT NULL DEFAULT '',
      heartbeat_token TEXT UNIQUE,
      interval_sec INTEGER NOT NULL DEFAULT 60,
      timeout_ms INTEGER NOT NULL DEFAULT 5000,
      retry_threshold INTEGER NOT NULL DEFAULT 2,
      paused INTEGER NOT NULL DEFAULT 0,
      demo_mode INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      last_latency_ms INTEGER,
      last_checked_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      ssl_days_remaining INTEGER,
      ssl_expires_at TEXT,
      ssl_issuer TEXT,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monitor_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      status_code INTEGER,
      message TEXT NOT NULL DEFAULT '',
      ssl_days_remaining INTEGER,
      checked_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_monitor_checks_mon_time
      ON monitor_checks(monitor_id, checked_at DESC);

    CREATE TABLE IF NOT EXISTS monitor_daily_stats (
      monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
      stat_date TEXT NOT NULL,
      total_checks INTEGER NOT NULL DEFAULT 0,
      up_checks INTEGER NOT NULL DEFAULT 0,
      degraded_checks INTEGER NOT NULL DEFAULT 0,
      down_checks INTEGER NOT NULL DEFAULT 0,
      avg_latency_ms REAL NOT NULL DEFAULT 0,
      downtime_minutes REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (monitor_id, stat_date)
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'incident',
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'investigating',
      severity TEXT NOT NULL DEFAULT 'major',
      monitor_id TEXT REFERENCES monitors(id) ON DELETE SET NULL,
      monitor_name TEXT NOT NULL DEFAULT '',
      auto_generated INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      error_detail TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      scheduled_start TEXT,
      scheduled_end TEXT,
      resolved_at TEXT,
      mttr_seconds INTEGER,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_incidents_status
      ON incidents(status, started_at DESC);

    CREATE TABLE IF NOT EXISTS incident_updates (
      id TEXT PRIMARY KEY,
      incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      author_id INTEGER NOT NULL DEFAULT 0,
      author_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_incident_updates_inc
      ON incident_updates(incident_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS status_pages (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      logo_file_id TEXT,
      logo_url TEXT NOT NULL DEFAULT '',
      groups_json TEXT NOT NULL DEFAULT '[]',
      show_incidents INTEGER NOT NULL DEFAULT 1,
      published INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS uploaded_logos (
      id TEXT PRIMARY KEY,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      uploader_id INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alert_logs (
      dedup_key TEXT PRIMARY KEY,
      alert_type TEXT NOT NULL,
      monitor_id TEXT,
      incident_id TEXT,
      sent_at TEXT NOT NULL
    );
  `)
}

function isoDateOffset(daysAgo: number): string {
  const d = new Date()
  d.setUTCHours(0, 0, 0, 0)
  d.setUTCDate(d.getUTCDate() - daysAgo)
  return d.toISOString().slice(0, 10)
}

function seedDemoData(db: Database.Database): void {
  if (process.env.UPTIME_SKIP_SEED === 'true') return

  const existing = db
    .prepare('SELECT COUNT(*) as cnt FROM monitors')
    .get() as { cnt: number }
  if (existing.cnt > 0) return

  const seededFlag = db
    .prepare("SELECT 1 FROM app_settings WHERE key = 'demo_seeded'")
    .get()
  if (seededFlag) return

  const now = new Date()
  const nowIso = now.toISOString()

  const sslDate = new Date(now.getTime() + 76 * 86_400_000).toISOString()
  const sslDateSoon = new Date(now.getTime() + 21 * 86_400_000).toISOString()
  const hbToken = `hb_${crypto.randomBytes(12).toString('hex')}`

  const monitors = [
    {
      id: 'mon_demo_portal',
      name: '企业门户与统一登录网关',
      groupName: '核心业务',
      type: 'http',
      target: 'https://www.dootask.com',
      method: 'GET',
      expectedStatus: 200,
      keyword: '',
      dnsRecordType: 'A',
      dnsExpected: '',
      heartbeatToken: null,
      intervalSec: 60,
      timeoutMs: 5000,
      retryThreshold: 2,
      baseLatency: 64,
      sslDays: 76,
      sslExpiresAt: sslDate,
      sslIssuer: "Let's Encrypt R11",
    },
    {
      id: 'mon_demo_api',
      name: '内部审批与协作 API 集群',
      groupName: '核心业务',
      type: 'http',
      target: 'http://127.0.0.1:3000/apps/uptime/api/public/health',
      method: 'GET',
      expectedStatus: 200,
      keyword: 'ok',
      dnsRecordType: 'A',
      dnsExpected: '',
      heartbeatToken: null,
      intervalSec: 60,
      timeoutMs: 4000,
      retryThreshold: 2,
      baseLatency: 18,
      sslDays: 21,
      sslExpiresAt: sslDateSoon,
      sslIssuer: 'DigiCert TLS RSA4096',
    },
    {
      id: 'mon_demo_tcp',
      name: '主业务服务端口连通性 (TCP)',
      groupName: '基础设施',
      type: 'tcp',
      target: '127.0.0.1:3000',
      method: 'GET',
      expectedStatus: 200,
      keyword: '',
      dnsRecordType: 'A',
      dnsExpected: '',
      heartbeatToken: null,
      intervalSec: 180,
      timeoutMs: 3000,
      retryThreshold: 2,
      baseLatency: 5,
      sslDays: null,
      sslExpiresAt: null,
      sslIssuer: null,
    },
    {
      id: 'mon_demo_heartbeat',
      name: '夜间数据库全量备份脚本',
      groupName: '定时脚本',
      type: 'heartbeat',
      target: 'cron-nightly-db-backup',
      method: 'GET',
      expectedStatus: 200,
      keyword: '',
      dnsRecordType: 'A',
      dnsExpected: '',
      heartbeatToken: hbToken,
      intervalSec: 300,
      timeoutMs: 5000,
      retryThreshold: 2,
      baseLatency: 11,
      sslDays: null,
      sslExpiresAt: null,
      sslIssuer: null,
    },
  ]

  const insertMonitor = db.prepare(`
    INSERT INTO monitors (
      id, name, group_name, type, target, method, expected_status, keyword,
      headers_json, dns_record_type, dns_expected, heartbeat_token,
      interval_sec, timeout_ms, retry_threshold, paused, demo_mode, status,
      consecutive_failures, last_latency_ms, last_checked_at, last_error,
      ssl_days_remaining, ssl_expires_at, ssl_issuer, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, 0, 1, 'up', 0, ?, ?, '', ?, ?, ?, 0, ?, ?)
  `)

  const insertCheck = db.prepare(`
    INSERT INTO monitor_checks (
      monitor_id, status, latency_ms, status_code, message, ssl_days_remaining, checked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `)

  const insertDaily = db.prepare(`
    INSERT INTO monitor_daily_stats (
      monitor_id, stat_date, total_checks, up_checks, degraded_checks, down_checks,
      avg_latency_ms, downtime_minutes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const tx = db.transaction(() => {
    for (let mIdx = 0; mIdx < monitors.length; mIdx++) {
      const m = monitors[mIdx]
      insertMonitor.run(
        m.id,
        m.name,
        m.groupName,
        m.type,
        m.target,
        m.method,
        m.expectedStatus,
        m.keyword,
        m.dnsRecordType,
        m.dnsExpected,
        m.heartbeatToken,
        m.intervalSec,
        m.timeoutMs,
        m.retryThreshold,
        m.baseLatency,
        nowIso,
        m.sslDays,
        m.sslExpiresAt,
        m.sslIssuer,
        nowIso,
        nowIso,
      )

      // 30 recent heartbeat checks for sparkline + response chart
      for (let i = 29; i >= 0; i--) {
        const ts = new Date(
          now.getTime() - i * m.intervalSec * 1000,
        ).toISOString()
        const jitter = ((i * 13 + mIdx * 7) % 19) - 6
        const isSpike = mIdx === 0 && i === 9
        const latency = Math.max(
          2,
          m.baseLatency + jitter + (isSpike ? 260 : 0),
        )
        const checkStatus = isSpike ? 'degraded' : 'up'
        const msg = isSpike
          ? '响应耗时略高 (边缘节点回源波动)'
          : m.type === 'heartbeat'
            ? 'Heartbeat push OK'
            : 'OK'
        insertCheck.run(
          m.id,
          checkStatus,
          latency,
          m.type === 'http' ? 200 : null,
          msg,
          m.sslDays,
          ts,
        )
      }

      // 90-day daily SLA stats (covers both 30d KPI/SLA export and 90d status page bars)
      for (let dayAgo = 89; dayAgo >= 0; dayAgo--) {
        const statDate = isoDateOffset(dayAgo)
        const total = Math.round(86400 / m.intervalSec)
        let down = 0
        let degraded = 0
        let downtimeMin = 0

        // Inject realistic minor historical events so charts/bars look authentic
        if (mIdx === 0 && dayAgo === 6) {
          down = 14
          downtimeMin = 14
        } else if (mIdx === 1 && dayAgo === 18) {
          degraded = 6
          downtimeMin = 3
        } else if (mIdx === 2 && dayAgo === 37) {
          down = 3
          downtimeMin = 9
        }
        const up = Math.max(0, total - down - degraded)
        const dayLat = Math.max(
          2,
          m.baseLatency + (((dayAgo * 11 + mIdx * 5) % 15) - 5),
        )
        insertDaily.run(
          m.id,
          statDate,
          total,
          up,
          degraded,
          down,
          dayLat,
          downtimeMin,
        )
      }
    }

    // 2 sample incidents / maintenance notices
    const incStart = new Date(
      now.getTime() - 6 * 86_400_000 - 14 * 60_000,
    ).toISOString()
    const incIdent = new Date(
      now.getTime() - 6 * 86_400_000 - 9 * 60_000,
    ).toISOString()
    const incMon = new Date(
      now.getTime() - 6 * 86_400_000 - 4 * 60_000,
    ).toISOString()
    const incRes = new Date(now.getTime() - 6 * 86_400_000).toISOString()

    db.prepare(
      `INSERT INTO incidents (
        id, kind, title, status, severity, monitor_id, monitor_name, auto_generated,
        summary, error_detail, started_at, resolved_at, mttr_seconds,
        created_by, created_by_name, created_at, updated_at
      ) VALUES (?, 'incident', ?, 'resolved', 'major', ?, ?, 1, ?, ?, ?, ?, ?, 0, '巡检引擎', ?, ?)`,
    ).run(
      'inc_demo_gateway',
      '企业门户华东接入节点短暂超时',
      'mon_demo_portal',
      '企业门户与统一登录网关',
      '华东 BGP 线路出现瞬时丢包导致部分请求响应超时，已自动切流至备用入口并完成恢复。',
      'HTTP timeout after 5000ms (consecutive failures: 2)',
      incStart,
      incRes,
      840,
      incStart,
      incRes,
    )

    const insertUpd = db.prepare(
      `INSERT INTO incident_updates (
        id, incident_id, status, message, author_id, author_name, created_at
      ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
    )
    insertUpd.run(
      'upd_demo_1',
      'inc_demo_gateway',
      'investigating',
      '探针检测到连续 2 次 HTTP 超时，已自动创建故障事件并通知值班团队排查。',
      '巡检引擎',
      incStart,
    )
    insertUpd.run(
      'upd_demo_2',
      'inc_demo_gateway',
      'identified',
      '已定位为华东入口上游运营商链路波动，正在将流量平滑切换至华南双活节点。',
      'SRE 值班组',
      incIdent,
    )
    insertUpd.run(
      'upd_demo_3',
      'inc_demo_gateway',
      'monitoring',
      '备用节点接管完成，接口成功率恢复至 100%，持续观察延迟指标。',
      'SRE 值班组',
      incMon,
    )
    insertUpd.run(
      'upd_demo_4',
      'inc_demo_gateway',
      'resolved',
      '服务已全面恢复稳定，总恢复耗时（MTTR）14 分钟。',
      '巡检引擎',
      incRes,
    )

    // Scheduled maintenance window (upcoming weekend)
    const maintStart = new Date(now.getTime() + 3 * 86_400_000).toISOString()
    const maintEnd = new Date(
      now.getTime() + 3 * 86_400_000 + 2 * 3_600_000,
    ).toISOString()
    db.prepare(
      `INSERT INTO incidents (
        id, kind, title, status, severity, monitor_id, monitor_name, auto_generated,
        summary, error_detail, started_at, scheduled_start, scheduled_end,
        created_by, created_by_name, created_at, updated_at
      ) VALUES (?, 'maintenance', ?, 'scheduled', 'maintenance', ?, ?, 0, ?, '', ?, ?, ?, 0, '平台运维', ?, ?)`,
    ).run(
      'inc_demo_maint',
      '数据库主从集群例行索引与参数优化维护',
      'mon_demo_tcp',
      '主业务服务端口连通性 (TCP)',
      '为提升高峰期查询性能，计划在低峰时段对业务库执行在线索引重建与连接池调优，期间预计存在 1-2 分钟只读闪断。',
      maintStart,
      maintStart,
      maintEnd,
      nowIso,
      nowIso,
    )
    insertUpd.run(
      'upd_demo_5',
      'inc_demo_maint',
      'scheduled',
      '维护窗口已审批排期，请各业务线提前做好低峰期重试配置。',
      '平台运维',
      nowIso,
    )

    // Default published public status page (slug: main)
    db.prepare(
      `INSERT INTO status_pages (
        id, slug, title, subtitle, logo_file_id, logo_url, groups_json,
        show_incidents, published, created_by, created_at, updated_at
      ) VALUES (?, 'main', ?, ?, NULL, '', '[]', 1, 1, 0, ?, ?)`,
    ).run(
      'sp_demo_main',
      '企业核心服务状态页',
      '实时呈现门户网关、协作接口、基础设施与定时作业运行健康度',
      nowIso,
      nowIso,
    )

    db.prepare(
      `INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
       VALUES ('demo_seeded', 'true', ?)`,
    ).run(nowIso)
  })

  tx()
}

export function getDb(): Database.Database {
  const g = globalThis as unknown as DbGlobal
  if (g[DB_SYMBOL]) {
    return g[DB_SYMBOL]
  }

  const dbPath = resolveDbPath()
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  initSchema(db)
  seedDemoData(db)

  g[DB_SYMBOL] = db
  return db
}

export function resetDbForTesting(): void {
  const g = globalThis as unknown as DbGlobal
  if (g[DB_SYMBOL]) {
    try {
      g[DB_SYMBOL].close()
    } catch {
      // ignore
    }
    delete g[DB_SYMBOL]
  }
}
