import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { ProcessingRoute } from '../../api/config'

export function useCurriculumRoute() {
  const [route, setRoute] = useState<ProcessingRoute>()
  useEffect(() => {
    let active = true
    const load = () => {
      void api.getCapabilities?.()?.then(value => {
        if (active && value) setRoute(value.default_processing_route ?? 'standard')
      }).catch(() => { /* The server resolves its saved default when no override is provided. */ })
    }
    load()
    window.addEventListener('notebuddy-settings-changed', load)
    return () => { active = false; window.removeEventListener('notebuddy-settings-changed', load) }
  }, [])
  return { route, setRoute }
}

export function CurriculumRouteControl({ value, onChange, disabled = false }: {
  value?: ProcessingRoute; onChange: (value: ProcessingRoute) => void; disabled?: boolean
}) {
  return <label className="processing-route-control">培养方案读取方式
    <select value={value ?? ''} disabled={disabled}
      onChange={event => onChange(event.target.value as ProcessingRoute)}>
      {!value && <option value="">使用默认方式</option>}
      <option value="standard">标准处理</option>
      <option value="llm">全程 AI</option>
    </select>
    {value === 'llm' && <small>通过模型逐页读取课程表，分批提取课程。</small>}
  </label>
}
