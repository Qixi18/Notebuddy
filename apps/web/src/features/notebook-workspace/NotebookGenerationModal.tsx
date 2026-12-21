import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'

import { api } from '../../api'
import { request } from '../../api/http'
import { existingSource } from '../resource-library/fileIdentity'
import type { NotebookDocumentResponse, AssetResource, Material, NotebookGenerationOptions, NotebookGenerationStyle } from '../../types'
import { SourceUploadNotice, useSourceUploadReadiness } from './SourceUploadReadiness'
import { IconUpload } from './NotebookIcons'

const ACCEPTED_EXTENSIONS = /\.(pdf|pptx|docx|md|txt|png|jpe?g)$/i

const STYLE_CHOICES: Array<{
  value: NotebookGenerationStyle
  title: string
  description: string
}> = [
  { value: 'detailed', title: '详尽精讲', description: '完整梳理定义、条件、推导、例题与易错点' },
  { value: 'concise', title: '考前速览', description: '提炼核心结论、高频考点与紧凑提纲' },
  { value: 'exam', title: '例题强化', description: '侧重典型例题、解题思路与常见失分陷阱' },
]

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileExtensionBadge(name: string): string {
  const ext = name.split('.').pop()?.toUpperCase() ?? 'FILE'
  return ext.slice(0, 4)
}

export type GenerationModalMode = 'upload' | 'existing'

export function NotebookGenerationModal({
  notebookId, initialSelection, canApply, onApplied,
  initialMode = 'upload',
  initialFiles = [],
  materials,
  assetResources,
  busy,
  allowDuplicateDefault = false,
  onOpenSettings,
  onSubmitUpload,
  onSubmitExisting,
  onClose,
}: {
  notebookId?: string
  initialSelection?: string[]
  canApply?: () => boolean
  onApplied?: (result:NotebookDocumentResponse)=>void
  initialMode?: GenerationModalMode
  initialFiles?: File[]
  materials: Material[]
  assetResources: AssetResource[]
  busy: boolean
  allowDuplicateDefault?: boolean
  onOpenSettings?: () => void
  onSubmitUpload: (files: File[], options: NotebookGenerationOptions & { allowDuplicate: boolean }) => Promise<boolean>
  onSubmitExisting: (assetIds: string[], options: Pick<NotebookGenerationOptions, 'style' | 'custom_instruction' | 'source_configs' | 'organization_mode' | 'include_blocks'>, fileNames: string[]) => Promise<boolean>
  onClose: () => void
}) {
  const [mode, setMode] = useState<GenerationModalMode>(initialMode)
  const [files, setFiles] = useState<File[]>(initialFiles)
  const [dragActive, setDragActive] = useState(false)
  const [autoGenerate, setAutoGenerate] = useState(false)
  const [localParse,setLocalParse] = useState(false)
  const [roles,setRoles] = useState<Record<string,string>>({})
  const [ranges,setRanges] = useState<Record<string,string>>({})
  const [outline,setOutline] = useState<string[]>([])
  type Proposal = {id:string; target_heading:string; markdown_preview:string; default_selected:boolean; source_filename:string}
  const [plan,setPlan] = useState<{revision:number; proposals:Proposal[]}>()
  const [chosen,setChosen] = useState<string[]>([])
  const [organization,setOrganization] = useState('primary_slides')
  const [study,setStudy] = useState(true)
  const [style, setStyle] = useState<NotebookGenerationStyle>('detailed')
  const [customInstruction, setCustomInstruction] = useState('')
  const [allowDuplicate, setAllowDuplicate] = useState(allowDuplicateDefault)
  const [localError, setLocalError] = useState<string>()
  const [submitting, setSubmitting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { status: readiness, check: checkReadiness } = useSourceUploadReadiness()

  const selectableSources = (() => {
    const byAsset = new Map<string, { assetId: string; name: string; status: string; ready: boolean }>()
    for (const item of materials) {
      if (!item.asset_id) continue
      byAsset.set(item.asset_id, {
        assetId: item.asset_id,
        name: item.original_filename,
        status: item.status === 'completed' ? '已解析' : item.status === 'failed' ? '解析失败' : '解析中',
        ready: item.status === 'completed',
      })
    }
    for (const asset of assetResources) {
      if (asset.role !== 'source_material' || byAsset.has(asset.id)) continue
      byAsset.set(asset.id, {
        assetId: asset.id,
        name: asset.original_name,
        status: asset.state === 'ready' ? '已就绪' : asset.state,
        ready: asset.state === 'ready',
      })
    }
    return Array.from(byAsset.values())
  })()

  const [selectedAssets, setSelectedAssets] = useState<string[]>(() =>
    selectableSources.filter((item) => item.ready && (!initialSelection || initialSelection.includes(item.assetId))).map((item) => item.assetId),
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, submitting])

  function addFiles(incoming: FileList | File[]) {
    const list = Array.from(incoming)
    const valid: File[] = []
    const rejected: string[] = []
    for (const file of list) {
      if (ACCEPTED_EXTENSIONS.test(file.name)) valid.push(file)
      else rejected.push(file.name)
    }
    if (rejected.length) {
      setLocalError(`暂不支持以下文件格式：${rejected.join('、')}（支持 PDF / PPTX / DOCX / PNG / JPG）`)
    } else {
      setLocalError(undefined)
    }
    if (!valid.length) return
    setFiles((current) => {
      const seen = new Set(current.map((item) => `${item.name}:${item.size}:${item.lastModified}`))
      const next = [...current]
      for (const item of valid) {
        const key = `${item.name}:${item.size}:${item.lastModified}`
        if (!seen.has(key)) {
          seen.add(key)
          next.push(item)
        }
      }
      return next
    })
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    if (event.dataTransfer.files?.length) addFiles(event.dataTransfer.files)
  }

  const roleNames = {primary_slides:'主线课件',textbook:'教材参考',lecture_notes:'课堂补充',exercises:'例题练习',exam:'考试参考',reading:'扩展阅读',reference:'对照来源'}
  const localOnly = files.length > 0 && files.every(file => /\.(md|txt)$/i.test(file.name) || (localParse && !/\.(png|jpe?g)$/i.test(file.name)))
  function resetPreview() { setPlan(undefined); setOutline([]); setLocalError(undefined) }
  function selection() {
    return {
      organization_mode:organization,
      source_configs:selectedAssets.map((id,i)=>({
        asset_id:id,role:roles[id]??(i===0?organization:'reference'),
        page_ranges:(ranges[id]||'').trim().split(/[,，]/).filter(Boolean).map(part=>{
          const m=part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/)
          if(!m || Number(m[1])<1 || Number(m[2]??m[1])<Number(m[1])) throw new Error('页码请按 1-3,5 的格式填写')
          return [Number(m[1]), Number(m[2]??m[1])]
        }),
      })),
      include_blocks:study?['definition','example','proof','pitfall','mermaid','annotations']:[],
    }
  }
  async function prepare(action:'outline'|'plan'|'apply') {
    if (!notebookId || submitting) return
    const post = <T,>(path:string,body:unknown) => request<T>(`/api/v1/notebooks/${notebookId}/${path}`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    setSubmitting(true);setLocalError(undefined)
    try{
      const payload={asset_ids:selectedAssets,...selection()}
      if(action==='outline'){
        const result=await post<{sections:{title:string;primary_filename:string}[]}>('generation-outline-preview',payload)
        setOutline(result.sections.map(s=>s.title+' · '+s.primary_filename)); setPlan(undefined)
      }else if(action==='plan'){
        const result=await post<NonNullable<typeof plan>>('incremental-supplement/plan',payload)
        setPlan(result);setOutline([]);setChosen(result.proposals.filter(v=>v.default_selected).slice(0,8).map(v=>v.id))
      }else if(plan){
        if(!canApply?.()) throw new Error('请先保存当前编辑')
        const proposals=plan.proposals.filter(v=>chosen.includes(v.id))
        const staged=await post<{suggestion_id:string}>('incremental-supplement/stage',{expected_revision:plan.revision, proposals})
        const result=await api.reviewNotebookEditSuggestion(notebookId,staged.suggestion_id,'accept',plan.revision)
        onApplied?.(result);onClose()
      }
    }catch(e){setLocalError(e instanceof Error?e.message:'处理失败，请重试')}finally{setSubmitting(false)}
  }
  function toggleAsset(assetId: string) {
    resetPreview()
    setSelectedAssets((current) =>
      current.includes(assetId) ? current.filter((item) => item !== assetId) : [...current, assetId],
    )
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy || submitting) return
    setLocalError(undefined)
    if (mode === 'upload') {
      if (!files.length) {
        setLocalError('请先拖入或选择至少一份课件资料。')
        return
      }
      setSubmitting(true)
      let passedReadiness = localOnly
      if (!localOnly) await checkReadiness(() => { passedReadiness = true })
      if (!passedReadiness) {
        setSubmitting(false)
        return
      }
      try {
        const pending:File[]=[]
        const reuse:string[]=[]
        for(const file of files){
          const prior=!allowDuplicate && notebookId && typeof api.checkDuplicateAsset === "function" && !/\.(png|jpe?g)$/i.test(file.name) ? await existingSource(file) : null
          if(prior) reuse.push(prior.id)
          else pending.push(file)
        }
        if(reuse.length && notebookId){
          await api.linkAssetsToNotebookBatch(notebookId,reuse)
          if(!pending.length){
            if(autoGenerate) await onSubmitExisting(reuse,{style,custom_instruction:customInstruction},files.map(f=>f.name))
            else await onSubmitUpload([], {auto_generate:false,allowDuplicate:false})
            onClose();return
          }
          if(autoGenerate){
            setFiles(pending);setAutoGenerate(false)
            setLocalError('相同原件已关联。请先上传剩余资料，解析完成后从已有资料一起生成。')
            return
          }
        }
        const ok = await onSubmitUpload(pending, {
          ...(localParse ? {local_parse:true}:{}),
          auto_generate: autoGenerate,
          ...(autoGenerate ? {
            style,
            ...(customInstruction.trim() ? { custom_instruction: customInstruction.trim() } : {}),
          } : {}),
          allowDuplicate,
        })
        if (ok) onClose()
      } catch(e) { setLocalError(e instanceof Error?e.message:"上传失败") } finally {
        setSubmitting(false)
      }
      return
    }

    if (!selectedAssets.length) {
      setLocalError('请至少选择一份已解析的资料。')
      return
    }
    setSubmitting(true)
    try {
      const selectedNames = selectableSources
        .filter((item) => selectedAssets.includes(item.assetId))
        .map((item) => item.name)
      const ok = await onSubmitExisting(selectedAssets, {
        ...(notebookId ? selection() : {}),
        style,
        ...(customInstruction.trim() ? { custom_instruction: customInstruction.trim() } : {}),
      }, selectedNames)
      if (ok) onClose()
    } catch (e) { setLocalError(e instanceof Error?e.message:"操作失败") } finally {
      setSubmitting(false)
    }
  }

  const showStyleConfig = mode === 'existing' || autoGenerate

  return (
    <div
      className="nb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="生成学习笔记"
      onMouseDown={(event) => { if (!submitting && event.target === event.currentTarget) onClose() }}
    >
      <form className="nb-modal nb-gen-modal" onSubmit={(event) => void handleSubmit(event)}>
        <header className="nb-modal-head">
          <div>
            <small className="nb-gen-eyebrow">学习笔记生成工作台</small>
            <h2>导入资料与笔记偏好</h2>
          </div>
          <button type="button" disabled={submitting} aria-label="关闭生成工作台" onClick={onClose}>×</button>
        </header>

        <div className="nb-gen-tabs" role="tablist" aria-label="生成来源">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'upload'}
            className={mode === 'upload' ? 'is-active' : ''}
            onClick={() => { setMode('upload'); setLocalError(undefined) }}
          >
            上传新资料{files.length ? ` (${files.length})` : ''}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'existing'}
            className={mode === 'existing' ? 'is-active' : ''}
            onClick={() => { setMode('existing'); setLocalError(undefined) }}
          >
            从本篇资料生成{selectableSources.length ? ` (${selectableSources.length})` : ''}
          </button>
        </div>

        {mode === 'upload' ? (
          <div className="nb-gen-section">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.pptx,.docx,.md,.txt,.png,.jpg,.jpeg"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files?.length) addFiles(event.target.files)
                event.target.value = ''
              }}
              aria-label="工作台选择资料"
            />
            <div
              className={`nb-gen-dropzone${dragActive ? ' is-dragover' : ''}`}
              onDragOver={(event) => { event.preventDefault(); setDragActive(true) }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  fileInputRef.current?.click()
                }
              }}
            >
              <span className="nb-gen-dropzone-icon" aria-hidden="true"><IconUpload width={18} height={18} /></span>
              <strong>拖拽课件到这里，或点击选择文件</strong>
              <small>支持 PDF、PPTX、DOCX、PNG、JPG，可一次导入多份</small>
            </div>

            {files.length > 0 && (
              <ul className="nb-gen-file-list" aria-label="待上传资料队列">
                {files.map((file, index) => (
                  <li key={`${file.name}:${file.size}:${file.lastModified}`}>
                    <span className="nb-gen-file-badge">{fileExtensionBadge(file.name)}</span>
                    <span className="nb-gen-file-meta">
                      <strong title={file.name}>{file.name}</strong>
                      <small>{formatFileSize(file.size)}</small>
                    </span>
                    <button
                      type="button"
                      className="nb-gen-file-remove"
                      aria-label={`移除 ${file.name}`}
                      onClick={() => setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="nb-gen-mode-toggle" role="radiogroup" aria-label="上传后处理方式">
              <label className={`nb-gen-mode-option${autoGenerate ? ' is-selected' : ''}`}>
                <input
                  type="radio"
                  name="upload-auto-generate"
                  checked={autoGenerate}
                  onChange={() => setAutoGenerate(true)}
                />
                <span>
                  <strong>上传并自动生成笔记</strong>
                  <small>解析后立即按下方偏好整理并写入正文</small>
                </span>
              </label>
              <label className={`nb-gen-mode-option${!autoGenerate ? ' is-selected' : ''}`}>
                <input
                  type="radio"
                  name="upload-auto-generate"
                  checked={!autoGenerate}
                  onChange={() => setAutoGenerate(false)}
                />
                <span>
                  <strong>仅上传并解析资料</strong>
                  <small>先保存为本篇参考资料，稍后再手动生成</small>
                </span>
              </label>
            </div>

            <label className="nb-gen-inline-check">
              <input
                type="checkbox"
                checked={allowDuplicate}
                onChange={(event) => setAllowDuplicate(event.target.checked)}
              />
              <span>允许重复导入与本篇相同的文件</span>
            </label>

            <label className="nb-gen-inline-check"><input type="checkbox" checked={localParse} onChange={e=>setLocalParse(e.target.checked)}/>本地解析 PDF、PPTX 和 DOCX（扫描件请使用原文件读取）</label>
            {localOnly ? <small>文件在本地解析。选择生成时仍使用当前配置的生成服务。</small> : <SourceUploadNotice
              status={readiness}
              onOpenSettings={onOpenSettings}
              description="资料会经 DeepSeek 原文件读取，再根据你的偏好整理成可溯源笔记。"
              retryLabel="开始上传"
            />}
          </div>
        ) : (
          <div className="nb-gen-section">
            {selectableSources.length > 0 ? (
              <ul className="nb-gen-existing-list" aria-label="选择已上传资料">
                {selectableSources.map((source) => (
                  <li key={source.assetId}>
                    <label className={source.ready ? '' : 'is-disabled'}>
                      <input
                        type="checkbox"
                        disabled={!source.ready}
                        checked={selectedAssets.includes(source.assetId)}
                        onChange={() => toggleAsset(source.assetId)}
                      />
                      <span className="nb-gen-file-badge">{fileExtensionBadge(source.name)}</span>
                      <span className="nb-gen-file-meta">
                        <strong title={source.name}>{source.name}</strong>
                        <small>{source.status}</small>
                      </span>
                    </label>
                    {selectedAssets.includes(source.assetId) && <div className="nb-source-prefs">
                      <select aria-label={'用途 '+source.name} value={roles[source.assetId]??(selectedAssets[0]===source.assetId?organization:'reference')} onChange={e=>{resetPreview();setRoles({...roles,[source.assetId]:e.target.value})}}>
                        {Object.entries(roleNames).map(([v,n])=><option key={v} value={v}>{n}</option>)}
                      </select>
                      <input aria-label={'页码 '+source.name} placeholder="全部页，或 1-3,5" value={ranges[source.assetId]??''} onChange={e=>{resetPreview();setRanges({...ranges,[source.assetId]:e.target.value})}}/>
                    </div>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="nb-gen-empty">当前笔记还没有已上传的资料，请先切换到「上传新资料」。</p>
            )}
          </div>
        )}

        {mode==='existing' && notebookId && selectedAssets.length>0 && <fieldset className="nb-synth" disabled={submitting}>
          <div className="nb-source-prefs">组织主线
            <select aria-label="组织主线" value={organization} onChange={e=>{resetPreview();setOrganization(e.target.value)}}>
              {Object.entries(roleNames).map(([v,n])=><option key={v} value={v}>{n}</option>)}
            </select>
            <button type="button" onClick={()=>void prepare('outline')}>预览大纲</button>
            <button type="button" onClick={()=>void prepare('plan')}>增量补充</button>
          </div>
          <label><input type="checkbox" checked={study} onChange={e=>setStudy(e.target.checked)}/>整理学习块、知识图和旁注</label>
          {outline.length>0 && <ol>{outline.map((v,i)=><li key={i}>{v}</li>)}</ol>}
          {plan && <div>
            <p>勾选补充片段（最多 8 项），保留原正文。</p>
            {plan.proposals.map(v=><label key={v.id}><input type="checkbox" checked={chosen.includes(v.id)} disabled={!chosen.includes(v.id)&&chosen.length>=8} onChange={e=>setChosen(e.target.checked?[...chosen,v.id]:chosen.filter(id=>id!==v.id))}/>{v.target_heading} · {v.source_filename}<small>{v.markdown_preview}</small></label>)}
            <button type="button" disabled={!chosen.length} onClick={()=>void prepare('apply')}>应用所选补充</button>
          </div>}
        </fieldset>}
        {showStyleConfig && (
          <fieldset className="nb-gen-preferences" disabled={submitting}>
            <legend>笔记生成偏好</legend>
            <div className="nb-gen-style-grid" role="radiogroup" aria-label="笔记风格">
              {STYLE_CHOICES.map((choice) => (
                <label
                  key={choice.value}
                  className={`nb-gen-style-card${style === choice.value ? ' is-selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="generation-style"
                    value={choice.value}
                    checked={style === choice.value}
                    onChange={() => setStyle(choice.value)}
                  />
                  <strong>{choice.title}</strong>
                  <small>{choice.description}</small>
                </label>
              ))}
            </div>
            <label className="nb-gen-instruction">
              <span>补充要求（可选）</span>
              <textarea
                rows={2}
                maxLength={500}
                value={customInstruction}
                onChange={(event) => setCustomInstruction(event.target.value)}
                placeholder="例如：重点展开推导步骤、补充符号含义对照表，或保留原例题完整过程"
              />
            </label>
          </fieldset>
        )}

        {localError && <p className="nb-gen-error" role="alert">{localError}</p>}

        <div className="nb-modal-actions">
          <button type="button" disabled={submitting} onClick={onClose}>取消</button>
          <button
            type="submit"
            className="primary-button"
            disabled={submitting || busy || (mode === 'upload' ? files.length === 0 : selectedAssets.length === 0)}
          >
            {submitting
              ? '提交中…'
              : mode === 'upload'
                ? autoGenerate ? `上传并生成（${files.length} 份）` : `仅上传资料（${files.length} 份）`
                : `开始生成笔记（${selectedAssets.length} 份）`}
          </button>
        </div>
      </form>
    </div>
  )
}
