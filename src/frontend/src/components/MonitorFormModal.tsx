import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { AppSelect } from '#/components/ui/AppSelect'
import { createMonitorApi, updateMonitorApi } from '#/lib/api'
import { useBackLayer } from '#/lib/back-intercept'
import { showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import { useAnimatedPresence } from '#/lib/use-animated-presence'
import type {
  DnsRecordType,
  HttpMethod,
  Monitor,
  MonitorType,
} from '#/lib/types'

interface Props {
  open: boolean
  editing: Monitor | null
  existingGroups: Array<string>
  onClose: () => void
  onSaved: () => void
}

function serializeHeaders(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')
}

function parseHeadersText(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

export function MonitorFormModal({
  open,
  editing,
  existingGroups,
  onClose,
  onSaved,
}: Props) {
  const { t } = useLocale()
  const { rendered, state } = useAnimatedPresence(open, 180)
  useBackLayer(open, onClose)

  const [name, setName] = useState('')
  const [groupName, setGroupName] = useState('核心业务')
  const [type, setType] = useState<MonitorType>('http')
  const [target, setTarget] = useState('')
  const [method, setMethod] = useState<HttpMethod>('GET')
  const [expectedStatus, setExpectedStatus] = useState('200')
  const [keyword, setKeyword] = useState('')
  const [headersText, setHeadersText] = useState('')
  const [dnsRecordType, setDnsRecordType] = useState<DnsRecordType>('A')
  const [dnsExpected, setDnsExpected] = useState('')
  const [intervalSec, setIntervalSec] = useState('60')
  const [timeoutMs, setTimeoutMs] = useState('5000')
  const [retryThreshold, setRetryThreshold] = useState('2')
  const [isEditingMode, setIsEditingMode] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setIsEditingMode(Boolean(editing))
    if (editing) {
      setName(editing.name)
      setGroupName(editing.groupName)
      setType(editing.type)
      setTarget(editing.target)
      setMethod(editing.method)
      setExpectedStatus(String(editing.expectedStatus))
      setKeyword(editing.keyword)
      setHeadersText(serializeHeaders(editing.headers))
      setDnsRecordType(editing.dnsRecordType)
      setDnsExpected(editing.dnsExpected)
      setIntervalSec(String(editing.intervalSec))
      setTimeoutMs(String(editing.timeoutMs))
      setRetryThreshold(String(editing.retryThreshold))
    } else {
      setName('')
      setGroupName(existingGroups[0] || '核心业务')
      setType('http')
      setTarget('')
      setMethod('GET')
      setExpectedStatus('200')
      setKeyword('')
      setHeadersText('')
      setDnsRecordType('A')
      setDnsExpected('')
      setIntervalSec('60')
      setTimeoutMs('5000')
      setRetryThreshold('2')
    }
  }, [open, editing, existingGroups])

  if (!rendered) return null

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim() || !target.trim()) {
      await showToast('warning', '请填写服务名称与探测目标')
      return
    }
    setSaving(true)
    try {
      const payload = {
        name: name.trim(),
        groupName: groupName.trim() || '核心业务',
        type,
        target: target.trim(),
        method,
        expectedStatus: Number(expectedStatus) || 200,
        keyword: keyword.trim(),
        headers: parseHeadersText(headersText),
        dnsRecordType,
        dnsExpected: dnsExpected.trim(),
        intervalSec: Number(intervalSec) || 60,
        timeoutMs: Number(timeoutMs) || 5000,
        retryThreshold: Number(retryThreshold) || 2,
      }
      if (editing) {
        await updateMonitorApi(editing.id, { ...payload, demoMode: false })
        await showToast('success', '监控项已更新')
      } else {
        await createMonitorApi(payload)
        await showToast('success', '监控项已创建')
      }
      onSaved()
      onClose()
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const targetPlaceholder =
    type === 'http'
      ? 'https://api.example.com/health'
      : type === 'tcp'
        ? '10.0.0.12:3306'
        : type === 'dns'
          ? 'www.example.com'
          : 'cron-db-backup'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-4"
      style={{
        paddingTop: 'calc(var(--overlay-top, 0px) + 12px)',
        paddingBottom: 'calc(var(--safe-area-bottom, 0px) + 12px)',
      }}
    >
      <div
        data-state={state}
        onClick={onClose}
        className="up-backdrop fixed inset-0 bg-[var(--mask)]"
      />
      <div
        role="dialog"
        aria-modal="true"
        data-state={state}
        className="up-modal-panel relative z-10 flex w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-[var(--block)]"
        style={{
          boxShadow: 'var(--overlay-shadow)',
          maxHeight:
            'calc(100dvh - 2rem - var(--overlay-top, 0px) - var(--safe-area-bottom, 0px))',
        }}
      >
        <div className="flex items-center justify-between border-b border-[var(--separator)] px-5 py-3.5">
          <h2 className="text-[15px] font-semibold text-[var(--text)]">
            {isEditingMode ? '编辑监控项' : t('newMonitor')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-2)] up-hover-fill"
            aria-label={t('close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex flex-1 flex-col overflow-hidden"
        >
          <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  服务名称 *
                </label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="如：官网入口 API"
                  className="up-input"
                  required
                />
              </div>
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  所属分组
                </label>
                <input
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="核心业务 / 基础设施"
                  className="up-input"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  巡检类型
                </label>
                <AppSelect
                  value={type}
                  onValueChange={(v) => setType(v as MonitorType)}
                  options={[
                    { value: 'http', label: 'HTTP / HTTPS' },
                    { value: 'tcp', label: 'TCP 端口连通性' },
                    { value: 'dns', label: 'DNS 解析校验' },
                    { value: 'heartbeat', label: 'Heartbeat 心跳推入' },
                  ]}
                />
              </div>
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  {type === 'heartbeat' ? '任务标识 *' : '探测目标 *'}
                </label>
                <input
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder={targetPlaceholder}
                  className="up-input"
                  required
                />
              </div>
            </div>

            {type === 'http' && (
              <div className="space-y-3 rounded-xl bg-[var(--block-2)] p-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="min-w-0 space-y-1">
                    <label className="text-xs font-medium text-[var(--text-2)]">
                      请求方法
                    </label>
                    <AppSelect
                      value={method}
                      onValueChange={(v) => setMethod(v as HttpMethod)}
                      options={[
                        { value: 'GET', label: 'GET' },
                        { value: 'HEAD', label: 'HEAD' },
                        { value: 'POST', label: 'POST' },
                      ]}
                    />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <label className="text-xs font-medium text-[var(--text-2)]">
                      期望状态码
                    </label>
                    <input
                      type="number"
                      min={100}
                      max={599}
                      value={expectedStatus}
                      onChange={(e) => setExpectedStatus(e.target.value)}
                      className="up-input"
                    />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <label className="text-xs font-medium text-[var(--text-2)]">
                      响应关键字（可选）
                    </label>
                    <input
                      value={keyword}
                      onChange={(e) => setKeyword(e.target.value)}
                      placeholder='如 "ok"'
                      className="up-input"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[var(--text-2)]">
                    自定义请求头（每行 Key: Value，可选）
                  </label>
                  <textarea
                    value={headersText}
                    onChange={(e) => setHeadersText(e.target.value)}
                    placeholder="X-Health-Key: secret"
                    className="up-textarea min-h-[60px]"
                  />
                </div>
              </div>
            )}

            {type === 'dns' && (
              <div className="grid grid-cols-1 gap-3 rounded-xl bg-[var(--block-2)] p-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <label className="text-xs font-medium text-[var(--text-2)]">
                    记录类型
                  </label>
                  <AppSelect
                    value={dnsRecordType}
                    onValueChange={(v) => setDnsRecordType(v as DnsRecordType)}
                    options={[
                      { value: 'A', label: 'A (IPv4)' },
                      { value: 'AAAA', label: 'AAAA (IPv6)' },
                      { value: 'CNAME', label: 'CNAME' },
                      { value: 'TXT', label: 'TXT' },
                      { value: 'MX', label: 'MX' },
                    ]}
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <label className="text-xs font-medium text-[var(--text-2)]">
                    期望包含值（可选）
                  </label>
                  <input
                    value={dnsExpected}
                    onChange={(e) => setDnsExpected(e.target.value)}
                    placeholder="如 1.2.3.4"
                    className="up-input"
                  />
                </div>
              </div>
            )}

            {type === 'heartbeat' && (
              <div className="rounded-xl bg-[var(--primary-soft)] px-3 py-2.5 text-xs text-[var(--primary-text)]">
                保存后将生成专属免登录推入地址（<code>/apps/uptime/api/public/push/&lt;token&gt;</code>），定时脚本定期请求即可保活。
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  巡检间隔
                </label>
                <AppSelect
                  value={intervalSec}
                  onValueChange={setIntervalSec}
                  options={[
                    { value: '60', label: '60 秒' },
                    { value: '180', label: '180 秒' },
                    { value: '300', label: '300 秒' },
                    { value: '600', label: '600 秒' },
                  ]}
                />
              </div>
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  超时 (ms)
                </label>
                <input
                  type="number"
                  min={1000}
                  max={30000}
                  step={500}
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(e.target.value)}
                  className="up-input"
                />
              </div>
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  连续失败阈值
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={retryThreshold}
                  onChange={(e) => setRetryThreshold(e.target.value)}
                  className="up-input"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--separator)] px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="h-10 md:h-8 shrink-0 whitespace-nowrap rounded-full bg-[var(--fill-button)] px-4 text-sm md:text-[13px] font-medium text-[var(--text)] up-hover-fill"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-10 md:h-8 shrink-0 whitespace-nowrap rounded-full bg-primary px-4 text-sm md:text-[13px] font-medium text-primary-foreground up-hover-primary disabled:opacity-60"
            >
              {saving ? '保存中…' : t('save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
