import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getDb } from '#/lib/db'

/** 品牌 Logo 白名单：仅允许 PNG / JPG / WebP / GIF，严禁 SVG 及其他脚本类型 */
const ALLOWED_LOGO_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const ALLOWED_LOGO_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
])

const MAX_LOGO_BYTES = 2 * 1024 * 1024 // 2 MB

export function resolveLogosDir(): string {
  if (process.env.UPTIME_LOGOS_DIR) {
    return process.env.UPTIME_LOGOS_DIR
  }
  const prodDir = '/app/data'
  if (process.env.NODE_ENV === 'production' || fs.existsSync(prodDir)) {
    return path.join(prodDir, 'logos')
  }
  return path.join(process.cwd(), 'data', 'logos')
}

export function extractExt(filename: string): string {
  const base = path.basename(filename)
  const idx = base.lastIndexOf('.')
  if (idx <= 0 || idx === base.length - 1) return ''
  return base.slice(idx + 1).toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** 魔数检测，防止把 SVG/HTML 改后缀伪装成 PNG */
export function detectImageMagic(buf: Buffer): 'png' | 'jpg' | 'webp' | 'gif' | null {
  if (buf.length < 12) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png'
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg'
  }
  // GIF: GIF87a / GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'gif'
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp'
  }
  return null
}

export function validateLogoFileMeta(
  filename: string,
  mimeType: string,
  buf: Buffer,
): { ok: true; ext: 'png' | 'jpg' | 'webp' | 'gif'; mime: string } | { ok: false; error: string } {
  const ext = extractExt(filename)
  const lowerMime = (mimeType || '').toLowerCase().trim()

  if (ext === 'svg' || ext === 'svgz' || lowerMime.includes('svg')) {
    return { ok: false, error: '为防范 XSS 安全风险，严禁上传 SVG 格式 Logo' }
  }
  if (!ALLOWED_LOGO_EXTS.has(ext)) {
    return {
      ok: false,
      error: '仅支持上传 PNG / JPG / WebP / GIF 格式的品牌 Logo',
    }
  }
  if (lowerMime && !ALLOWED_LOGO_MIMES.has(lowerMime)) {
    return {
      ok: false,
      error: '文件 MIME 类型不受支持，仅允许 png/jpg/webp/gif',
    }
  }
  if (buf.length <= 0) {
    return { ok: false, error: '文件内容为空' }
  }
  if (buf.length > MAX_LOGO_BYTES) {
    return { ok: false, error: '品牌 Logo 大小不能超过 2MB' }
  }

  const magic = detectImageMagic(buf)
  if (!magic) {
    return {
      ok: false,
      error: '文件内容校验失败，仅允许真实 PNG / JPG / WebP / GIF 图片',
    }
  }

  const canonicalMime: Record<'png' | 'jpg' | 'webp' | 'gif', string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
  }
  return { ok: true, ext: magic, mime: canonicalMime[magic] }
}

export interface StoredLogoRow {
  id: string
  original_name: string
  stored_name: string
  mime_type: string
  size: number
  uploader_id: number
  created_at: string
}

export async function saveUploadedLogo(params: {
  file: File
  uploaderId: number
}): Promise<{ id: string; url: string; mimeType: string; size: number }> {
  const originalName = path.basename(params.file.name || 'logo').slice(0, 120)
  const buf = Buffer.from(await params.file.arrayBuffer())
  const checked = validateLogoFileMeta(originalName, params.file.type, buf)
  if (!checked.ok) {
    throw new Error(checked.error)
  }

  const id = `logo_${crypto.randomBytes(10).toString('hex')}`
  const storedName = `${id}.${checked.ext}`
  const dir = resolveLogosDir()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, storedName), buf)

  const db = getDb()
  db.prepare(
    `INSERT INTO uploaded_logos (
      id, original_name, stored_name, mime_type, size, uploader_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    originalName,
    storedName,
    checked.mime,
    buf.length,
    params.uploaderId,
    new Date().toISOString(),
  )

  return {
    id,
    url: `/apps/uptime/api/public/logos/${id}`,
    mimeType: checked.mime,
    size: buf.length,
  }
}

export function getUploadedLogoRecord(id: string): StoredLogoRow | null {
  if (!/^logo_[a-f0-9]{20}$/.test(id)) return null
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM uploaded_logos WHERE id = ?')
    .get(id) as StoredLogoRow | undefined
  return row ?? null
}

export function readUploadedLogoBuffer(record: StoredLogoRow): Buffer | null {
  const dir = resolveLogosDir()
  const safeName = path.basename(record.stored_name)
  const fullPath = path.join(dir, safeName)
  if (!fullPath.startsWith(path.resolve(dir))) return null
  if (!fs.existsSync(fullPath)) return null
  return fs.readFileSync(fullPath)
}
