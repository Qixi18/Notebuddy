import { useCallback, useRef, useState } from 'react'
import { api } from '../../api'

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
    } catch {
      setStatus('unavailable')
    } finally {
      checking.current = false
    }
  }, [])

  return { status, check }
}

export function SourceUploadNotice({ status, onOpenSettings,
  description = '原文件会发送给 DeepSeek 读取，随后整理成笔记。', retryLabel = '上传资料' }: {
  status?: UploadReadiness
  onOpenSettings?: () => void
  description?: string
  retryLabel?: string
}) {
  return <div className="source-upload-notice">
    <p>{description}</p>
    {status === 'checking' && <p role="status">正在检查资料读取配置…</p>}
    {status === 'unavailable' && <p role="alert">暂时无法检查配置，请再次点击「{retryLabel}」重试。</p>}
    {(status === 'needs-key' || status === 'needs-model') && <>
      <p role="alert">{status === 'needs-key'
        ? '请先在设置里填写 DeepSeek API Key。'
        : '资料读取需要 DeepSeek 官方地址和 deepseek-flash。'}</p>
      {onOpenSettings && <button className="secondary-button" type="button" onClick={onOpenSettings}>设置 AI</button>}
    </>}
  </div>
}
