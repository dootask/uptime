import { useCallback, useEffect, useState } from 'react'
import {
  Bell,
  Code2,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  ImagePlus,
  Plus,
  Send,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { UserChip } from '#/components/UptimeBadges'
import { AppSelect } from '#/components/ui/AppSelect'
import {
  createStatusPageApi,
  deleteStatusPageApi,
  exportSlaReportApi,
  fetchSettings,
  fetchSlaExportData,
  fetchStatusPages,
  sendTestAlertApi,
  updateSettingsApi,
  updateStatusPageApi,
  uploadExportBase64Api,
  uploadLogoApi,
} from '#/lib/api'
import { buildSlaReportXlsxBase64 } from '#/lib/export'
import { useBackLayer } from '#/lib/back-intercept'
import {
  confirmAction,
  downloadDooTaskFile,
  pickDooTaskGroups,
  pickDooTaskUsers,
  showToast,
} from '#/lib/dootask'
import {
  buildEmbedIframeCode,
  buildPublicStatusUrl,
  type EmbedTheme,
} from '#/lib/embed'
import { useLocale } from '#/lib/i18n'
import { useAnimatedPresence } from '#/lib/use-animated-presence'
import type { AlertSettings, StatusPageConfig } from '#/lib/types'

interface Props {
  active?: boolean
  isAdmin: boolean
  availableGroups: Array<string>
}

function defaultRange() {
  const end = new Date()
  const start = new Date(end.getTime() - 29 * 86_400_000)
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  }
}

export function StatusAlertsView({
  active = true,
  isAdmin,
  availableGroups,
}: Props) {
  const { t } = useLocale()
  const [pages, setPages] = useState<Array<StatusPageConfig>>([])
  const [settings, setSettings] = useState<AlertSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)

  // Embed preview options
  const [embedHideHeader, setEmbedHideHeader] = useState(false)
  const [embedTheme, setEmbedTheme] = useState<EmbedTheme>('auto')
  const [embedLang, setEmbedLang] = useState<'' | 'zh' | 'en'>('')

  // Status page modal
  const [pageModalOpen, setPageModalOpen] = useState(false)
  const [editingPage, setEditingPage] = useState<StatusPageConfig | null>(null)

  // Alert saving
  const [savingAlert, setSavingAlert] = useState(false)
  const [testingAlert, setTestingAlert] = useState(false)

  // SLA Export
  const range = defaultRange()
  const [startDate, setStartDate] = useState(range.startDate)
  const [endDate, setEndDate] = useState(range.endDate)
  const [exporting, setExporting] = useState(false)

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [pRes, sRes] = await Promise.all([
        fetchStatusPages(),
        fetchSettings(),
      ])
      setPages(pRes.items ?? [])
      setSettings(sRes.settings)
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setLoading(false)
      setHasLoaded(true)
    }
  }, [])

  useEffect(() => {
    if (!active) return
    void loadAll()
  }, [active, loadAll])

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://dootask'

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      await showToast('success', `${label}已复制`)
    } catch {
      await showToast('info', text)
    }
  }

  async function handleDeletePage(page: StatusPageConfig) {
    const ok = await confirmAction({
      title: '删除公开状态页',
      content: `确定删除状态页「${page.title} (/s/${page.slug})」吗？`,
      okType: 'danger',
    })
    if (!ok) return
    try {
      await deleteStatusPageApi(page.id)
      await showToast('success', '状态页已删除')
      await loadAll()
    } catch (err) {
      await showToast('error', (err as Error).message)
    }
  }

  async function handlePickUsers() {
    if (!settings) return
    const picked = await pickDooTaskUsers({
      selected: settings.recipientUsers.map((u) => u.userid),
    })
    if (picked === null) {
      await showToast('info', '请在 DooTask 客户端内使用选人组件')
      return
    }
    setSettings({ ...settings, recipientUsers: picked })
  }

  async function handlePickGroups() {
    if (!settings) return
    const picked = await pickDooTaskGroups({
      selected: settings.recipientGroups.map((g) => g.dialogId),
    })
    if (picked === null) {
      await showToast('info', '请在 DooTask 客户端内使用选群组件')
      return
    }
    setSettings({ ...settings, recipientGroups: picked })
  }

  async function handleSaveSettings() {
    if (!settings) return
    setSavingAlert(true)
    try {
      const res = await updateSettingsApi(settings)
      setSettings(res.settings)
      await showToast('success', '告警策略已保存')
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setSavingAlert(false)
    }
  }

  async function handleTestAlert() {
    setTestingAlert(true)
    try {
      const res = await sendTestAlertApi()
      await showToast(res.sent ? 'success' : 'info', res.message)
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setTestingAlert(false)
    }
  }

  async function handleExport(format: 'xlsx' | 'csv') {
    setExporting(true)
    try {
      if (format === 'xlsx') {
        const data = await fetchSlaExportData({ startDate, endDate })
        const contentBase64 = buildSlaReportXlsxBase64(
          data.summary ?? [],
          data.incidents ?? [],
        )
        const filename = `uptime-sla-${data.startDate}_${data.endDate}.xlsx`
        const res = await uploadExportBase64Api({
          filename,
          contentBase64,
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })
        await downloadDooTaskFile(res.downloadUrl || res.url, res.filename)
        await showToast('success', `已生成 ${res.filename}`)
      } else {
        const res = await exportSlaReportApi({ startDate, endDate, format: 'csv' })
        await downloadDooTaskFile(res.downloadUrl, res.filename)
        await showToast('success', `已生成 ${res.filename}`)
      }
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setExporting(false)
    }
  }

  if (!hasLoaded && loading) {
    return (
      <div className="space-y-4">
        <div className="h-44 animate-pulse rounded-2xl bg-[var(--block)]" />
        <div className="h-44 animate-pulse rounded-2xl bg-[var(--block)]" />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* 1. 免登录公开状态页 */}
      <section className="space-y-3 rounded-2xl bg-[var(--block)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[var(--brand)]" />
            <h2 className="text-sm font-semibold text-[var(--text)]">
              {t('statusPageSection')}
            </h2>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setEditingPage(null)
                setPageModalOpen(true)
              }}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground up-hover-primary"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('newStatusPage')}
            </button>
          )}
        </div>

        {/* iframe 嵌入全局选项 */}
        <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-[var(--block-2)] px-3 py-2.5 text-xs">
          <span className="font-medium text-[var(--text-2)]">
            {t('embedSettingsTitle')}：
          </span>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[var(--text)]">
            <button
              type="button"
              role="switch"
              aria-checked={embedHideHeader}
              onClick={() => setEmbedHideHeader((v) => !v)}
              className="up-switch"
            />
            <span>{t('embedHideHeader')}</span>
          </label>
          <AppSelect
            variant="pill"
            value={embedTheme}
            onValueChange={(v) => setEmbedTheme(v as EmbedTheme)}
            className="w-[104px]"
            options={[
              { value: 'auto', label: t('embedThemeAuto') },
              { value: 'light', label: t('embedThemeLight') },
              { value: 'dark', label: t('embedThemeDark') },
            ]}
          />
          <AppSelect
            variant="pill"
            value={embedLang}
            onValueChange={(v) => setEmbedLang(v as '' | 'zh' | 'en')}
            className="w-[96px]"
            options={[
              { value: '', label: t('embedLangAuto') },
              { value: 'zh', label: '中文' },
              { value: 'en', label: 'English' },
            ]}
          />
        </div>

        <div className="space-y-2.5">
          {pages.map((p) => {
            const directUrl = buildPublicStatusUrl(origin, p.slug)
            const iframeCode = buildEmbedIframeCode(origin, p.slug, {
              hideHeader: embedHideHeader,
              theme: embedTheme,
              lang: embedLang,
            })
            return (
              <div
                key={p.id}
                className="rounded-xl bg-[var(--block-2)] p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {p.logoUrl ? (
                      <img
                        src={p.logoUrl}
                        alt={p.title}
                        className="h-9 w-9 shrink-0 rounded-lg bg-[var(--block)] object-contain p-1"
                      />
                    ) : (
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--primary-soft)] text-[var(--primary-text)]">
                        <Globe className="h-4 w-4" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-[var(--text)]">
                          {p.title}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            p.published
                              ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]'
                              : 'bg-[var(--fill)] text-[var(--text-3)]'
                          }`}
                        >
                          {p.published ? '已发布' : '未发布'}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[11px] text-[var(--text-3)]">
                        /apps/uptime/s/{p.slug}
                        {p.groups.length > 0
                          ? ` · 分组：${p.groups.join(' / ')}`
                          : ' · 展示全部分组'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <a
                      href={`/apps/uptime/s/${encodeURIComponent(p.slug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--fill-button)] px-2.5 text-xs font-medium text-[var(--text)] up-hover-fill"
                    >
                      <ExternalLink className="h-3 w-3" />
                      {t('openPublicPage')}
                    </a>
                    <button
                      type="button"
                      onClick={() => void copyText(directUrl, '状态页直链')}
                      className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--fill-button)] px-2.5 text-xs font-medium text-[var(--text)] up-hover-fill"
                    >
                      <Copy className="h-3 w-3" />
                      {t('copyDirectLink')}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(iframeCode, 'iframe 嵌入代码')
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--primary-soft)] px-2.5 text-xs font-medium text-[var(--primary-text)]"
                    >
                      <Code2 className="h-3 w-3" />
                      {t('copyEmbedCode')}
                    </button>
                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPage(p)
                            setPageModalOpen(true)
                          }}
                          className="inline-flex h-7 items-center rounded-full bg-[var(--fill-button)] px-2.5 text-xs font-medium text-[var(--text)] up-hover-fill"
                        >
                          {t('edit')}
                        </button>
                        {p.slug !== 'main' && (
                          <button
                            type="button"
                            onClick={() => void handleDeletePage(p)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger-text)]"
                            aria-label={t('delete')}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* 2. DooTask 告警策略与 oncall 联动 */}
      {settings && (
        <section className="space-y-4 rounded-2xl bg-[var(--block)] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-[var(--brand)]" />
              <h2 className="text-sm font-semibold text-[var(--text)]">
                {t('alertPolicySection')}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={testingAlert}
                onClick={() => void handleTestAlert()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--fill-button)] px-3 text-xs font-medium text-[var(--text)] up-hover-fill disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                {testingAlert ? '发送中…' : t('testAlertBtn')}
              </button>
              {isAdmin && (
                <button
                  type="button"
                  disabled={savingAlert}
                  onClick={() => void handleSaveSettings()}
                  className="inline-flex h-8 items-center rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground up-hover-primary disabled:opacity-60"
                >
                  {savingAlert ? '保存中…' : t('saveSettingsBtn')}
                </button>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--block-2)] px-3.5 py-2.5">
              <span className="text-xs font-medium text-[var(--text)]">
                {t('alertEnabledLabel')}
              </span>
              <button
                type="button"
                role="switch"
                disabled={!isAdmin}
                aria-checked={settings.enabled}
                onClick={() =>
                  setSettings({ ...settings, enabled: !settings.enabled })
                }
                className="up-switch"
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--block-2)] px-3.5 py-2.5">
              <span className="text-xs font-medium text-[var(--text)]">
                {t('sslAlertEnabledLabel')}
              </span>
              <button
                type="button"
                role="switch"
                disabled={!isAdmin}
                aria-checked={settings.sslAlertEnabled}
                onClick={() =>
                  setSettings({
                    ...settings,
                    sslAlertEnabled: !settings.sslAlertEnabled,
                  })
                }
                className="up-switch"
              />
            </div>

            {/* 固定接收成员 */}
            <div className="space-y-2 rounded-xl bg-[var(--block-2)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">
                  {t('recipientsLabel')}
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => void handlePickUsers()}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--fill-button)] px-2.5 text-xs font-medium text-[var(--text)] up-hover-fill"
                  >
                    <Users className="h-3 w-3" />
                    {t('pickMembers')}
                  </button>
                )}
              </div>
              {settings.recipientUsers.length === 0 ? (
                <div className="text-[11px] text-[var(--text-3)]">
                  未指定时默认发送给已配置的巡检管理员
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {settings.recipientUsers.map((u) => (
                    <UserChip
                      key={u.userid}
                      user={u}
                      onRemove={
                        isAdmin
                          ? () =>
                              setSettings({
                                ...settings,
                                recipientUsers: settings.recipientUsers.filter(
                                  (item) => item.userid !== u.userid,
                                ),
                              })
                          : undefined
                      }
                    />
                  ))}
                </div>
              )}
            </div>

            {/* 告警通知群组 */}
            <div className="space-y-2 rounded-xl bg-[var(--block-2)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">
                  {t('recipientGroupsLabel')}
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => void handlePickGroups()}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--fill-button)] px-2.5 text-xs font-medium text-[var(--text)] up-hover-fill"
                  >
                    <Users className="h-3 w-3" />
                    {t('pickGroups')}
                  </button>
                )}
              </div>
              {settings.recipientGroups.length === 0 ? (
                <div className="text-[11px] text-[var(--text-3)]">
                  暂未绑定告警群组，可点击「选择群组」推送至运维群
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {settings.recipientGroups.map((g) => (
                    <span
                      key={g.dialogId}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--fill)] px-2.5 py-1 text-xs text-[var(--text)]"
                    >
                      <span>{g.name}</span>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() =>
                            setSettings({
                              ...settings,
                              recipientGroups: settings.recipientGroups.filter(
                                (item) => item.dialogId !== g.dialogId,
                              ),
                            })
                          }
                          className="text-[var(--text-3)] hover:text-[var(--danger-text)]"
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* 可选联动 oncall 插件 */}
            <div className="space-y-2.5 rounded-xl bg-[var(--block-2)] p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-[var(--text)]">
                    {t('oncallSectionLabel')}
                  </div>
                  <div className="text-[11px] text-[var(--text-3)]">
                    触发故障告警时自动读取 oncall 插件当前值班人并同步推送；未安装时自动降级。
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  disabled={!isAdmin}
                  aria-checked={settings.oncallEnabled}
                  onClick={() =>
                    setSettings({
                      ...settings,
                      oncallEnabled: !settings.oncallEnabled,
                    })
                  }
                  className="up-switch"
                />
              </div>
              {settings.oncallEnabled && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-2)]">
                      {t('oncallScheduleSlugLabel')}
                    </label>
                    <input
                      disabled={!isAdmin}
                      value={settings.oncallScheduleSlug}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          oncallScheduleSlug: e.target.value,
                        })
                      }
                      placeholder="留空查全部，或填如 sre-core"
                      className="up-input"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-2)]">
                      oncall 只读接口地址
                    </label>
                    <input
                      disabled={!isAdmin}
                      value={settings.oncallBaseUrl}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          oncallBaseUrl: e.target.value,
                        })
                      }
                      className="up-input"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 3. 月度 SLA 真 Excel 报表导出 */}
      <section className="space-y-3 rounded-2xl bg-[var(--block)] p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-[var(--brand)]" />
          <h2 className="text-sm font-semibold text-[var(--text)]">
            {t('slaExportSection')}
          </h2>
        </div>
        <p className="text-xs text-[var(--text-2)]">{t('slaExportDesc')}</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full space-y-1 sm:w-40">
            <label className="text-[11px] text-[var(--text-2)]">
              {t('exportStartDate')}
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="up-input"
            />
          </div>
          <div className="w-full space-y-1 sm:w-40">
            <label className="text-[11px] text-[var(--text-2)]">
              {t('exportEndDate')}
            </label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="up-input"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport('xlsx')}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground up-hover-primary disabled:opacity-60"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {exporting ? '生成中…' : t('exportXlsxBtn')}
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport('csv')}
              className="inline-flex h-8 items-center rounded-full bg-[var(--fill-button)] px-3.5 text-xs font-medium text-[var(--text)] up-hover-fill disabled:opacity-60"
            >
              {t('exportCsvBtn')}
            </button>
          </div>
        </div>
      </section>

      {/* 状态页配置弹窗 */}
      <StatusPageModal
        open={pageModalOpen}
        editing={editingPage}
        availableGroups={availableGroups}
        onClose={() => setPageModalOpen(false)}
        onSaved={() => void loadAll()}
      />
    </div>
  )
}

function StatusPageModal({
  open,
  editing,
  availableGroups,
  onClose,
  onSaved,
}: {
  open: boolean
  editing: StatusPageConfig | null
  availableGroups: Array<string>
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useLocale()
  const { rendered, state } = useAnimatedPresence(open, 180)
  useBackLayer(open, onClose)

  const [slug, setSlug] = useState('')
  const [title, setTitle] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [logoFileId, setLogoFileId] = useState<string | null>(null)
  const [logoUrl, setLogoUrl] = useState('')
  const [groups, setGroups] = useState<Array<string>>([])
  const [showIncidents, setShowIncidents] = useState(true)
  const [published, setPublished] = useState(true)
  const [isEditingMode, setIsEditingMode] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setIsEditingMode(Boolean(editing))
    if (editing) {
      setSlug(editing.slug)
      setTitle(editing.title)
      setSubtitle(editing.subtitle)
      setLogoFileId(editing.logoFileId)
      setLogoUrl(editing.logoUrl)
      setGroups(editing.groups)
      setShowIncidents(editing.showIncidents)
      setPublished(editing.published)
    } else {
      setSlug('')
      setTitle('')
      setSubtitle('')
      setLogoFileId(null)
      setLogoUrl('')
      setGroups([])
      setShowIncidents(true)
      setPublished(true)
    }
  }, [open, editing])

  if (!rendered) return null

  function toggleGroup(g: string) {
    setGroups((prev) =>
      prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g],
    )
  }

  async function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setUploading(true)
    try {
      const res = await uploadLogoApi(file)
      setLogoFileId(res.logo.id)
      setLogoUrl(res.logo.url)
      await showToast('success', '品牌 Logo 上传成功')
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setUploading(false)
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!slug.trim() || !title.trim()) {
      await showToast('warning', '请填写路径标识与状态页标题')
      return
    }
    setSaving(true)
    try {
      const payload = {
        slug: slug.trim(),
        title: title.trim(),
        subtitle: subtitle.trim(),
        logoFileId,
        logoUrl,
        groups,
        showIncidents,
        published,
      }
      if (editing) {
        await updateStatusPageApi(editing.id, payload)
        await showToast('success', '状态页已更新')
      } else {
        await createStatusPageApi(payload)
        await showToast('success', '状态页已创建')
      }
      onSaved()
      onClose()
    } catch (err) {
      await showToast('error', (err as Error).message)
    } finally {
      setSaving(false)
    }
  }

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
            {isEditingMode ? '编辑公开状态页' : t('newStatusPage')}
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
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  路径标识 (slug) *
                </label>
                <input
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="main"
                  className="up-input"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-2)]">
                  状态页标题 *
                </label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="企业核心服务状态页"
                  className="up-input"
                  required
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-2)]">
                副标题说明
              </label>
              <input
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="实时公开核心服务运行状态与 90 天可用率"
                className="up-input"
              />
            </div>

            {/* 品牌 Logo 上传（严格 png/jpg/webp/gif） */}
            <div className="space-y-2 rounded-xl bg-[var(--block-2)] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  {logoUrl ? (
                    <img
                      src={logoUrl}
                      alt="Brand Logo"
                      className="h-10 w-10 rounded-lg bg-[var(--block)] object-contain p-1"
                    />
                  ) : (
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--fill)] text-[var(--text-3)]">
                      <ImagePlus className="h-4 w-4" />
                    </span>
                  )}
                  <div>
                    <div className="text-xs font-medium text-[var(--text)]">
                      {t('uploadLogo')}
                    </div>
                    <div className="text-[11px] text-[var(--text-3)]">
                      {t('logoHint')}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="inline-flex h-7 cursor-pointer items-center rounded-full bg-[var(--fill-button)] px-3 text-xs font-medium text-[var(--text)] up-hover-fill">
                    {uploading ? '上传中…' : '选择图片'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      disabled={uploading}
                      onChange={(e) => void handleLogoChange(e)}
                    />
                  </label>
                  {logoUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setLogoFileId(null)
                        setLogoUrl('')
                      }}
                      className="inline-flex h-7 items-center rounded-full bg-[var(--danger-soft)] px-2.5 text-xs text-[var(--danger-text)]"
                    >
                      移除
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* 展示分组 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-2)]">
                展示监控分组（不勾选则展示全部分组）
              </label>
              <div className="flex flex-wrap gap-1.5">
                {availableGroups.map((g) => {
                  const active = groups.includes(g)
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => toggleGroup(g)}
                      className={`h-7 rounded-full px-3 text-xs font-medium transition ${
                        active
                          ? 'bg-[var(--primary-soft)] text-[var(--primary-text)] ring-1 ring-inset ring-[var(--brand)]'
                          : 'bg-[var(--fill)] text-[var(--text-2)]'
                      }`}
                    >
                      {g}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl bg-[var(--block-2)] px-3.5 py-2.5 text-xs">
              <span>展示近期故障与维护时间线</span>
              <button
                type="button"
                role="switch"
                aria-checked={showIncidents}
                onClick={() => setShowIncidents((v) => !v)}
                className="up-switch"
              />
            </div>

            <div className="flex items-center justify-between rounded-xl bg-[var(--block-2)] px-3.5 py-2.5 text-xs">
              <span>公开访问（免登录）</span>
              <button
                type="button"
                role="switch"
                aria-checked={published}
                onClick={() => setPublished((v) => !v)}
                className="up-switch"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--separator)] px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-full bg-[var(--fill-button)] px-4 text-xs font-medium text-[var(--text)] up-hover-fill"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-8 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground up-hover-primary disabled:opacity-60"
            >
              {saving ? '保存中…' : t('save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
