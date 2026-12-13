import { useEffect, useState } from 'react'

import { api, ApiError } from '../api'
import type { ProviderStatus, UserAiSettingsResponse } from '../api'
import type { SettingsStatus } from '../types'
import { readSidebarQuote, saveSidebarQuote } from '../features/navigation/sidebarQuote'

function userSettingsToStatus(userSettings: UserAiSettingsResponse): SettingsStatus {
  return {
    deepseek: {
      configured: userSettings.deepseek.configured,
      masked_key: userSettings.deepseek.masked_key,
      base_url: userSettings.deepseek.base_url,
      model: userSettings.deepseek.model,
      timeout_seconds: userSettings.deepseek.timeout_seconds,
    },
    embedding: { configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: null },
    vision: {
      configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: 60,
      image_capability: { status: 'unconfigured', supports_image_input: false },
    },
    storage: { data_dir: '', database: '', max_upload_mb: 100, processing_route: 'llm' },
    limits: {
      allowed_extensions: ['.pdf', '.pptx', '.docx', '.png', '.jpg'],
      editable_keys: ['DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL', 'DEEPSEEK_TIMEOUT_SECONDS', 'DEEPSEEK_API_KEY'],
      secret_write_enabled: true,
      token_required: false,
    },
    source: { env_path: '', env_exists: false, override_keys: [] },
  }
}

type Draft = {
  DEEPSEEK_BASE_URL: string
  DEEPSEEK_MODEL: string
  DEEPSEEK_TIMEOUT_SECONDS: string
  NOTEBOOK_MAX_UPLOAD_MB: string
  EMBEDDING_BASE_URL: string
  EMBEDDING_MODEL: string
  DEEPSEEK_INPUT_COST_PER_MILLION: string
  DEEPSEEK_OUTPUT_COST_PER_MILLION: string
  DEEPSEEK_PRICE_VERSION: string
  DEEPSEEK_PRICE_SOURCE: string
  NOTEBOOK_VISION_MAX_IMAGE_TOKENS: string
  NOTEBOOK_BUDGET_USD_CNY_RATE: string
  NOTEBOOK_BUDGET_FX_RATE_SOURCE: string
  NOTEBOOK_BUDGET_FX_RATE_AS_OF: string
  NOTEBOOK_BUDGET_FX_BUFFER_PERCENT: string
}

/** 密钥草稿：留空表示"不修改"，只有真正输入了新值才会提交。 */
type SecretDraft = {
  DEEPSEEK_API_KEY: string
  EMBEDDING_API_KEY: string
}

const EMPTY_SECRETS: SecretDraft = { DEEPSEEK_API_KEY: '', EMBEDDING_API_KEY: '' }

type ConnectiveProvider = 'deepseek' | 'embedding'

function buildDraft(status: SettingsStatus): Draft {
  return {
    DEEPSEEK_BASE_URL: status.deepseek.base_url ?? '',
    DEEPSEEK_MODEL: status.deepseek.model ?? '',
    DEEPSEEK_TIMEOUT_SECONDS: String(status.deepseek.timeout_seconds ?? ''),
    NOTEBOOK_MAX_UPLOAD_MB: String(status.storage.max_upload_mb ?? ''),
    EMBEDDING_BASE_URL: status.embedding.base_url ?? '',
    EMBEDDING_MODEL: status.embedding.model ?? '',
    DEEPSEEK_INPUT_COST_PER_MILLION: String(status.budget?.text?.input_usd_per_million ?? ''),
    DEEPSEEK_OUTPUT_COST_PER_MILLION: String(status.budget?.text?.output_usd_per_million ?? ''),
    DEEPSEEK_PRICE_VERSION: String(status.budget?.text?.tariff_version ?? ''),
    DEEPSEEK_PRICE_SOURCE: String(status.budget?.text?.price_source ?? ''),
    NOTEBOOK_VISION_MAX_IMAGE_TOKENS: String(status.budget?.vision?.max_image_tokens ?? '100000'),
    NOTEBOOK_BUDGET_USD_CNY_RATE: String(status.budget?.fx_usd_cny ?? ''),
    NOTEBOOK_BUDGET_FX_RATE_SOURCE: String(status.budget?.fx_source ?? ''),
    NOTEBOOK_BUDGET_FX_RATE_AS_OF: String(status.budget?.fx_as_of ?? ''),
    NOTEBOOK_BUDGET_FX_BUFFER_PERCENT: String(status.budget?.fx_buffer_percent ?? '25'),
  }
}

export function useSettingsDraft() {
  const [status, setStatus] = useState<SettingsStatus>()
  const [draft, setDraft] = useState<Draft>()
  const [original, setOriginal] = useState<Draft>()
  const [secrets, setSecrets] = useState<SecretDraft>(EMPTY_SECRETS)
  const [token, setToken] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<ConnectiveProvider | null>(null)
  const [testResults, setTestResults] = useState<Partial<Record<ConnectiveProvider, ProviderStatus>>>({})
  const [error, setError] = useState<string>()
  const [settingsScope, setSettingsScope] = useState<'operator' | 'user'>('operator')
  const [notice, setNotice] = useState<string>()
  const [sidebarQuote, setSidebarQuote] = useState(readSidebarQuote)
  const [originalSidebarQuote, setOriginalSidebarQuote] = useState(sidebarQuote)

  useEffect(() => {
    void load()
  }, [])

  async function load() {
    try {
      setLoading(true)
      setError(undefined)
      setSettingsScope('operator')
      const next = await api.getSettings()
      setStatus(next)
      const nextDraft = buildDraft(next)
      setDraft(nextDraft)
      setOriginal(nextDraft)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403 && typeof api.getUserAiSettings === 'function') {
        try {
          const userSettings = await api.getUserAiSettings()
          const mapped = userSettingsToStatus(userSettings)
          setSettingsScope('user')
          setStatus(mapped)
          const nextDraft = buildDraft(mapped)
          setDraft(nextDraft)
          setOriginal(nextDraft)
          return
        } catch (userError) {
          setError(userError instanceof Error ? userError.message : '个人 AI 配置读取失败')
          return
        }
      }
      setError(cause instanceof Error ? cause.message : '设置读取失败')
    } finally {
      setLoading(false)
    }
  }

  const dirty =
    draft && original
      ? (Object.keys(draft) as (keyof Draft)[]).filter((key) => draft[key] !== original[key])
      : []

  const secretTouched = (Object.keys(secrets) as (keyof SecretDraft)[]).filter(
    (key) => secrets[key].trim().length > 0,
  )

  /** 密钥写入：默认本地开放；仅当后端配置了口令时才要求填入口令。 */
  const secretWriteReady =
    status?.limits.secret_write_enabled &&
    (status.limits.token_required ? token.trim().length > 0 : true)

  const quoteChanged = sidebarQuote !== originalSidebarQuote
  const changeCount = dirty.length + secretTouched.length + Number(quoteChanged)

  async function handleSave() {
    if (changeCount === 0) return
    if (secretTouched.length > 0 && !secretWriteReady) {
      setError(
        status?.limits.secret_write_enabled
          ? '请填写设置口令后再保存密钥。'
          : '密钥写入未开启：需在 .env 中设置 NOTEBOOK_ALLOW_SECRET_WRITE=true 后重启后端。',
      )
      return
    }

    const updates: Record<string, string> = {}
    for (const key of dirty) updates[key] = draft![key]
    for (const key of secretTouched) updates[key] = secrets[key].trim()

    try {
      setSaving(true)
      setError(undefined)
      setNotice(undefined)
      let savedCount = 0
      let backup = ''
      let warn = ''
      if (Object.keys(updates).length > 0) {
        if (settingsScope === 'user') {
          const response = await api.updateUserAiSettings(updates)
          const mapped = userSettingsToStatus(response.status)
          setStatus(mapped)
          const nextDraft = buildDraft(mapped)
          setDraft(nextDraft)
          setOriginal(nextDraft)
          setSecrets(EMPTY_SECRETS)
          savedCount = response.updated.length
        } else {
          const response = await api.updateSettings(updates, token || undefined)
          setStatus(response.status)
          const nextDraft = buildDraft(response.status)
          setDraft(nextDraft)
          setOriginal(nextDraft)
          setSecrets(EMPTY_SECRETS)
          setToken('')
          savedCount = response.updated.length
          backup = response.backup_path ? `，原配置已备份至 ${response.backup_path}` : ''
          warn = response.warnings.length > 0 ? `　⚠ ${response.warnings.join('；')}` : ''
        }
      }
      if (quoteChanged) {
        const savedQuote = saveSidebarQuote(sidebarQuote)
        setSidebarQuote(savedQuote)
        setOriginalSidebarQuote(savedQuote)
        savedCount += 1
      }
      window.dispatchEvent(new Event('notebuddy-settings-changed'))
      setNotice(`已保存 ${savedCount} 项配置${backup}${warn}`)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '设置保存失败'
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  function update(key: keyof Draft, value: string) {
    setDraft((current) => (current ? { ...current, [key]: value } : current))
  }

  function updateSecret(key: keyof SecretDraft, value: string) {
    setSecrets((current) => ({ ...current, [key]: value }))
  }

  /** 点击"测试连接"：用当前表单草稿值单选测一个 API（不落盘、互不影响）。 */
  async function handleTest(provider: ConnectiveProvider) {
    try {
      setTesting(provider)
      setError(undefined)
      setNotice(undefined)
      const isDeepseek = provider === 'deepseek'
      const payload = isDeepseek
        ? {
            provider,
            api_key: secrets.DEEPSEEK_API_KEY.trim() || undefined,
            base_url: draft?.DEEPSEEK_BASE_URL,
            model: draft?.DEEPSEEK_MODEL,
          }
        : {
            provider,
            api_key: secrets.EMBEDDING_API_KEY.trim() || undefined,
            base_url: draft?.EMBEDDING_BASE_URL,
            model: draft?.EMBEDDING_MODEL,
          }
      const result = settingsScope === 'user' && isDeepseek
        ? await api.testUserAiConnectivity(payload)
        : await api.testConnectivity(payload)
      setTestResults((current) => ({ ...current, [provider]: result }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '连接测试失败')
    } finally {
      setTesting(null)
    }
  }

  return {
    status, draft, secrets, token, setToken, loading, saving, testing, testResults,
    error, setError, settingsScope, notice, changeCount, secretTouched,
    handleSave, handleTest, update, updateSecret,
    sidebarQuote, setSidebarQuote,
  }
}
