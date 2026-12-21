import { request } from './http'

export type AnnotationType =
  | 'ai_concept'
  | 'ai_derivation'
  | 'ai_pitfall'
  | 'ai_quiz'
  | 'user_note'
  | 'lecture_note'
  | 'source_note'

export type NotebookAnnotation = {
  id: string
  notebook_id: string
  block_id: string
  anchor_quote: string
  start_offset: number | null
  end_offset: number | null
  annotation_type: AnnotationType
  side_hint: 'left' | 'right' | 'auto'
  body_markdown: string
  author_type: 'ai' | 'user'
  base_document_revision: number
  source_ref: Record<string, unknown>
  status: 'active' | 'needs_reanchor' | 'dismissed'
  created_at: string
  updated_at: string
}

export const annotationApi = {
  listAnnotations: (notebookId: string, includeDismissed = false) =>
    request<NotebookAnnotation[]>(
      `/api/v1/notebooks/${encodeURIComponent(notebookId)}/annotations?include_dismissed=${String(includeDismissed)}`,
    ),
  createAnnotation: (
    notebookId: string,
    payload: {
      block_id: string
      body_markdown: string
      anchor_quote?: string
      annotation_type?: AnnotationType
      side_hint?: 'left' | 'right' | 'auto'
      author_type?: 'ai' | 'user'
    },
  ) =>
    request<NotebookAnnotation>(`/api/v1/notebooks/${encodeURIComponent(notebookId)}/annotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  updateAnnotation: (
    notebookId: string,
    annotationId: string,
    payload: Partial<Pick<NotebookAnnotation, 'body_markdown' | 'side_hint' | 'status' | 'block_id'>>,
  ) =>
    request<NotebookAnnotation>(
      `/api/v1/notebooks/${encodeURIComponent(notebookId)}/annotations/${encodeURIComponent(annotationId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
  deleteAnnotation: (notebookId: string, annotationId: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/v1/notebooks/${encodeURIComponent(notebookId)}/annotations/${encodeURIComponent(annotationId)}`,
      { method: 'DELETE' },
    ),
}
