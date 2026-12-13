import { useCallback, useRef, useState } from 'react'
import { api, ApiError } from '../../api'

type UploadReadiness = 'checking' | 'needs-key' | 'needs-model' | 'unavailable'

export function useSourceUploadReadiness() {
  const [status, setStatus] = useState<UploadReadiness>()
  const checking = useRef(false)

  const check = useCallback(async (onReady?: () => void) => {
    if (checking.current) return
    checking.current = true
    setStatus('checking')
    try {
      const { deepseek } = await api.getSettings()
      const address = deepseek.base_url?.replace(/\/+$/, '')
      if (!deepseek.configured) setStatus('needs-key')
      else if (deepseek.model !== 'deepseek-flash'
        || (address !== 'https://api.deepseek.com' && address !== 'https://api.deepseek.com/v1')) {
        setStatus('needs-model')
      } else {
        setStatus(undefined)
        onReady?.()
      }
    } catch (cause) {
      // Authenticated browser sessions receive 403 on operator /settings; check per-user AI settings first.
      if (cause instanceof ApiError && cause.status === 403) {
        try {
          if (typeof api.getUserAiSettings === 'function') {
            const { deepseek } = await api.getUserAiSettings()
            const address = deepseek.base_url?.replace(/\/+$/, '')
            if (!deepseek.configured) setStatus('needs-key')
            else if (deepseek.model !== 'deepseek-flash'
              || (address !== 'https://api.deepseek.com' && address !== 'https://api.deepseek.com/v1')) {
              setStatus('needs-model')
            } else {
              setStatus(undefined)
              onReady?.()
            }
            return
          }
          if (typeof api.getCapabilities === 'function') {
            const capabilities = await api.getCapabilities()
            if (capabilities.deepseek_configured === false) setStatus('needs-key')
            else if (capabilities.direct_file_ready === false) setStatus('needs-model')
            else {
              setStatus(undefined)
              onReady?.()
            }
            return
          }
        } catch {
          setStatus('unavailable')
          return
        }
      }
      setStatus('unavailable')
    } finally {
      checking.current = false
    }
  }, [])

  return { status, check }
}

export function SourceUploadNotice({ status, onOpenSettings,
  description = '原文件会发送给 DeepSeek 读取，随后整理成笔记。', retryLabel = '上传资料', compact = false }: {
  status?: UploadReadiness
  onOpenSettings?: () => void
  description?: string
  retryLabel?: string
  compact?: boolean
}) {
  if (compact && !status) return null
  return <div className="source-upload-notice">
    {!compact && <p>{description}</p>}
    {status === 'checking' && <p role="status">正在检查资料读取配置…</p>}
    {status === 'unavailable' && <p role="alert">暂时无法检查配置，请再次点击「{retryLabel}」重试。</p>}
    {(status === 'needs-key' || status === 'needs-model') && <>
      <p role="alert">{status === 'needs-key'
        ? '请先在设置或项目 .env 中填写 DeepSeek API Key。'
        : '资料读取需要 DeepSeek 官方地址和 deepseek-flash。'}</p>
      {onOpenSettings && <button className="secondary-button" type="button" onClick={onOpenSettings}>设置 AI</button>}
    </>}
  </div>
}
