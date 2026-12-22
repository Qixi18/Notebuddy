import type { AssetDocument, AssetProcessingBudget, AssetProcessingJob, AssetResource, Coverage, DeletionPreview, DocumentBlock, DocumentCoverage, DocumentParseRunSummary, Job, Material, Page, PageEvidence, UploadResponse, WebSource } from '../types'
import { request } from './http'

export const materialApi = {
  cancelAssetProcessing: (assetId: string) => request<{ cancelled: boolean }>(`/api/v1/assets/${assetId}/cancel-processing`, { method: 'POST' }),
  listNotebookAssets: (notebookId: string) => request<AssetResource[]>(`/api/v1/notebooks/${notebookId}/assets`),
  listDetachedNotebookAssets: (notebookId: string) => request<AssetResource[]>(`/api/v1/notebooks/${notebookId}/detached-assets`),
  uploadNotebookAsset: (notebookId: string, file: File, batchId?: string) => {
    const body = new FormData(); body.append('file', file)
    return request<{ asset: AssetResource; processing_job: AssetProcessingJob | null; upload_batch_id?: string }>(`/api/v1/notebooks/${notebookId}/assets`, {
      method: 'POST', headers: batchId ? { 'X-Upload-Batch-ID': batchId } : undefined, body,
    })
  },
  useAssetInline: (notebookId: string, assetId: string) => request<AssetResource>(`/api/v1/notebooks/${notebookId}/assets/${assetId}/inline`, { method: 'POST' }),
  removeNotebookAsset: (notebookId: string, assetId: string) => request<{ asset_id: string; state: string }>(`/api/v1/notebooks/${notebookId}/assets/${assetId}`, { method: 'DELETE' }),
  restoreNotebookAsset: (notebookId: string, assetId: string) => request<AssetResource>(`/api/v1/notebooks/${notebookId}/assets/${assetId}/restore`, { method: 'POST' }),
  listNotebookAssetJobs: (notebookId: string, assetId: string) => request<AssetProcessingJob[]>(`/api/v1/notebooks/${notebookId}/assets/${assetId}/processing-jobs`),
  retryAssetParse: (assetId: string) => request<AssetProcessingJob>(`/api/v1/assets/${assetId}/parse-retries`, { method: 'POST' }),
  listNotebookFiles: (notebookId: string) => request<Material[]>(`/api/v1/notebooks/${notebookId}/files`),
  listMaterials: (courseId: string) => request<Material[]>(`/api/v1/courses/${courseId}/materials`),
  listDeletedMaterials: (courseId: string) => request<Material[]>(`/api/v1/courses/${courseId}/deleted-materials`),
  previewMaterialDeletion: (id: string) => request<DeletionPreview>(`/api/v1/materials/${id}/deletion-preview`),
  deleteMaterial: (id: string) => request<DeletionPreview>(`/api/v1/materials/${id}`, { method: 'DELETE' }),
  restoreMaterial: (id: string) => request<Material>(`/api/v1/materials/${id}/restore`, { method: 'POST' }),
  uploadMaterial: (courseId: string, file: File, lectureTitle: string, notebookId?: string, topicTitle = '', allowDuplicate = false, idempotencyKey = crypto.randomUUID(), batchId?: string, localParse = false) => {
    const form = new FormData()
    if (localParse) form.append('local_parse', 'true')
    form.append('file', file)
    form.append('lecture_title', lectureTitle)
    form.append('topic_title', topicTitle)
    form.append('allow_duplicate', String(allowDuplicate))
    if (notebookId) form.append('notebook_id', notebookId)
    return request<UploadResponse>(`/api/v1/courses/${courseId}/materials`, {
      method: 'POST', headers: { 'Idempotency-Key': idempotencyKey, ...(batchId ? { 'X-Upload-Batch-ID': batchId } : {}) }, body: form,
    })
  },
  uploadNotebookFile: (notebookId: string, file: File, lectureTitle = file.name, topicTitle = '', allowDuplicate = false, idempotencyKey = crypto.randomUUID(), batchId?: string, localParse = false) => {
    const form = new FormData()
    if (localParse) form.append('local_parse', 'true')
    form.append('file', file)
    form.append('lecture_title', lectureTitle)
    form.append('topic_title', topicTitle)
    form.append('allow_duplicate', String(allowDuplicate))
    return request<UploadResponse>(`/api/v1/notebooks/${notebookId}/files`, {
      method: 'POST', headers: { 'Idempotency-Key': idempotencyKey, ...(batchId ? { 'X-Upload-Batch-ID': batchId } : {}) }, body: form,
    })
  },
  getJob: (jobId: string) => request<Job>(`/api/v1/jobs/${jobId}`),
  getLatestMaterialJob: (materialId: string) => request<Job>(`/api/v1/materials/${materialId}/latest-job`),
  listMaterialWebSources: (materialId: string) => request<WebSource[]>(`/api/v1/materials/${materialId}/web-sources`),
  retryMaterial: (materialId: string, localParse = false) => request<Job>(`/api/v1/materials/${materialId}/retry${localParse ? "?local_parse=true" : ""}`, { method: 'POST' }),
  listPages: (materialId: string) => request<Page[]>(`/api/v1/materials/${materialId}/pages`),
  getPageEvidence: (materialId: string, pageNumber: number) => request<PageEvidence>(`/api/v1/materials/${materialId}/pages/${pageNumber}/evidence`),
  getCoverage: (materialId: string) => request<Coverage>(`/api/v1/materials/${materialId}/coverage`),
  listAssetParseRuns: (assetId: string, notebookId: string) => request<DocumentParseRunSummary[]>(`/api/v1/assets/${assetId}/parse-runs?notebook_id=${encodeURIComponent(notebookId)}`),
  getAssetDocument: (assetId: string, notebookId: string, runId?: string) => request<AssetDocument>(
    `/api/v1/assets/${assetId}/document${runId ? `/runs/${encodeURIComponent(runId)}` : ''}?notebook_id=${encodeURIComponent(notebookId)}`,
  ),
  getAssetPageEvidence: (assetId: string, notebookId: string, pageNumber: number, runId?: string) => request<DocumentBlock[]>(
    `/api/v1/assets/${assetId}/document/pages/${pageNumber}/evidence?notebook_id=${encodeURIComponent(notebookId)}${runId ? `&run_id=${encodeURIComponent(runId)}` : ''}`,
  ),
  getAssetCoverage: (assetId: string, notebookId: string, runId?: string) => request<DocumentCoverage>(
    `/api/v1/assets/${assetId}/document/coverage?notebook_id=${encodeURIComponent(notebookId)}${runId ? `&run_id=${encodeURIComponent(runId)}` : ''}`,
  ),
  getAssetProcessingBudget: (assetId: string, notebookId: string) => request<AssetProcessingBudget>(
    `/api/v1/assets/${assetId}/processing-budget?notebook_id=${encodeURIComponent(notebookId)}`,
  ),
  assetPageRenderUrl: (assetId: string, notebookId: string, pageNumber: number, runId?: string) =>
    `/api/v1/assets/${assetId}/document/pages/${pageNumber}/render?notebook_id=${encodeURIComponent(notebookId)}${runId ? `&run_id=${encodeURIComponent(runId)}` : ''}`,
  reparseMaterial: (materialId: string) => request<Job>(`/api/v1/materials/${materialId}/reparse`, { method: 'POST' }),
  linkMaterialToNotebook: (notebookId: string, materialId: string) => request<{ notebook_id: string; material_id: string; asset_id: string; linked: boolean }>(
    `/api/v1/notebooks/${encodeURIComponent(notebookId)}/materials/${encodeURIComponent(materialId)}/link`,
    { method: 'POST' },
  ),
  removeMaterialFromCourse: (courseId: string, materialId: string, unlinkNotebooks = false) =>
    request<{ course_id: string; material_id: string; asset_id: string; removed_from_course: boolean; unlinked_notebooks: string[] }>(
      `/api/v1/courses/${encodeURIComponent(courseId)}/materials/${encodeURIComponent(materialId)}?unlink_notebooks=${String(unlinkNotebooks)}`,
      { method: 'DELETE' },
    ),
  unlinkNotebookAsset: (notebookId: string, assetId: string) =>
    request<{ notebook_id: string; asset_id: string; unlinked: boolean }>(
      `/api/v1/notebooks/${encodeURIComponent(notebookId)}/assets/${encodeURIComponent(assetId)}/unlink`,
      { method: 'DELETE' },
    ),
  linkAssetsToNotebookBatch: (notebookId: string, assetIds: string[]) =>
    request<{ notebook_id: string; linked_asset_ids: string[]; count: number }>(
      `/api/v1/notebooks/${encodeURIComponent(notebookId)}/assets/link-batch`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ asset_ids: assetIds }) },
    ),
  checkDuplicateAsset: (sha256: string) =>
    request<{ duplicate: boolean; asset: { id: string; material_id: string | null; original_name: string; byte_size: number; media_type: string; page_count: number | null; parse_status: string | null; created_at: string } | null }>(
      '/api/v1/assets/check-duplicate',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sha256 }) },
    ),
  listCourseResources: (courseId: string, params?: { folder_id?: string; tag_id?: string; q?: string }) => {
    const qs = new URLSearchParams()
    if (params?.folder_id) qs.set('folder_id', params.folder_id)
    if (params?.tag_id) qs.set('tag_id', params.tag_id)
    if (params?.q) qs.set('q', params.q)
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    return request<{
      course_id: string
      folders: Array<{ id: string; name: string; parent_id: string | null; sort_order: number }>
      tags: Array<{ id: string; name: string; color_key: string }>
      items: Array<{
        id: string; asset_id: string; title: string; filename: string; media_type: string; status: string
        size_bytes: number; page_count: number | null; folder_id: string | null
        tags: Array<{ id: string; name: string; color_key: string }>
        version_count: number; version_number: number; family: string; linked_notebooks: Array<{ id: string; title: string }>
        parse_run_id: string | null; quality_status: string | null; generation_allowed: boolean
        quality_issues: Array<{ code: string; severity: string; message: string; page_numbers: number[]; retry_hint?: string | null }>
        download_url: string; created_at: string
      }>
    }>(`/api/v1/courses/${encodeURIComponent(courseId)}/resources${suffix}`)
  },
  linkAssetToCourse: (courseId: string, assetId: string, payload?: { display_name?: string; folder_id?: string }) =>
    request<{ course_id: string; asset_id: string; display_name: string; folder_id: string | null }>(
      `/api/v1/courses/${encodeURIComponent(courseId)}/assets/${encodeURIComponent(assetId)}/link`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload ?? {}) },
    ),
  updateCourseResourceMeta: (courseId: string, assetId: string, payload: { display_name?: string; folder_id?: string; clear_folder?: boolean }) =>
    request<{ course_id: string; asset_id: string; display_name: string | null; folder_id: string | null }>(
      `/api/v1/courses/${encodeURIComponent(courseId)}/assets/${encodeURIComponent(assetId)}`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    ),
  registerVersion: (course: string, parent: string, asset: string) =>
    request<{version: number}>(`/api/v1/courses/${course}/assets/${parent}/versions/${asset}`, {method: 'POST'}),
  createResourceFolder: (courseId: string, name: string, parentId?: string) =>
    request<{ id: string; course_id: string; name: string; parent_id: string | null }>(
      `/api/v1/courses/${encodeURIComponent(courseId)}/folders`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parent_id: parentId ?? null }) },
    ),
  deleteResourceFolder: (courseId: string, folderId: string) =>
    request<{ deleted: boolean; folder_id: string }>(
      `/api/v1/courses/${encodeURIComponent(courseId)}/folders/${encodeURIComponent(folderId)}`,
      { method: 'DELETE' },
    ),
  createResourceTag: (courseId: string, name: string, colorKey = 'sage') =>
    request<{ id: string; name: string; color_key: string }>(
      `/api/v1/courses/${encodeURIComponent(courseId)}/tags`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, color_key: colorKey }) },
    ),
  setAssetTags: (courseId: string, assetId: string, tagIds: string[]) =>
    request<{ asset_id: string; tag_ids: string[] }>(
      `/api/v1/courses/${encodeURIComponent(courseId)}/assets/${encodeURIComponent(assetId)}/tags`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag_ids: tagIds }) },
    ),
  searchCourseContent: (courseId: string, q: string, limit = 30) =>
    request<{
      query: string
      notebook_hits: Array<{ notebook_id: string; notebook_title: string; section_id: string; block_id: string | null; heading: string; snippet: string }>
      material_hits: Array<{ asset_id: string | null; material_id: string | null; filename: string; page_start: number; page_end: number; snippet: string }>
    }>(`/api/v1/courses/${encodeURIComponent(courseId)}/search?q=${encodeURIComponent(q)}&limit=${limit}`),
}
