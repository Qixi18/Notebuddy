# 第一阶段 · 可选范围参数与裸媒体 URL

> 由 `scripts/qa/phase1_baseline.py` 生成。两类都是「默认安全」原则的具体落点：
> 参数可选等于调用方可省略范围校验；裸 URL 等于绕开统一请求层。

## 一、可选范围参数（省略即可能失去资源范围校验）

共 **11** 个操作。

| Method | Path | Handler | 可选参数 |
| --- | --- | --- | --- |
| GET | `/api/v1/assets/{asset_id}/content` | `apps/backend/app/api/v1/notebook_routes/resources.py:118` | notebook_id |
| GET | `/api/v1/assets/{asset_id}/document` | `apps/backend/app/api/v1/material_routes/documents.py:64` | notebook_id |
| GET | `/api/v1/assets/{asset_id}/document/coverage` | `apps/backend/app/api/v1/material_routes/documents.py:113` | notebook_id,run_id |
| GET | `/api/v1/assets/{asset_id}/document/figures/{image_token}` | `apps/backend/app/api/v1/material_routes/documents.py:100` | notebook_id,run_id |
| GET | `/api/v1/assets/{asset_id}/document/pages/{page_number}/evidence` | `apps/backend/app/api/v1/material_routes/documents.py:78` | notebook_id,run_id |
| GET | `/api/v1/assets/{asset_id}/document/pages/{page_number}/render` | `apps/backend/app/api/v1/material_routes/documents.py:88` | notebook_id,run_id |
| GET | `/api/v1/assets/{asset_id}/document/runs/{run_id}` | `apps/backend/app/api/v1/material_routes/documents.py:71` | notebook_id |
| GET | `/api/v1/assets/{asset_id}/parse-runs` | `apps/backend/app/api/v1/material_routes/documents.py:57` | notebook_id |
| GET | `/api/v1/assets/{asset_id}/processing-budget` | `apps/backend/app/api/v1/material_routes/processing.py:49` | notebook_id |
| POST | `/api/v1/courses/{course_id}/materials` | `apps/backend/app/api/v1/material_routes/uploads.py:89` | notebook_id |
| GET | `/api/v1/notebooks/{notebook_id}/assets/{asset_id}/content` | `apps/backend/app/api/v1/notebook_routes/resources.py:118` | notebook_id |

## 二、裸媒体 URL（不经 `src/api/http.ts` 统一请求层）

共 **5** 处。

| 位置 | 上下文 | 代码 |
| --- | --- | --- |
| `apps/web/src/features/assistant/citations.ts:7` | URL 生产点（消费者在别处） | `return withApiBase(`/api/v1/notebooks/${encodeURIComponent(source.notebook_id)}/assets/${encodeURIComponent(source.asset_id)}/content`)` |
| `apps/web/src/features/notebook-editor/DocumentSourcePreview.tsx:97` | originalFileUrl | `const originalFileUrl = originalUrl ?? withApiBase(`/api/v1/notebooks/${encodeURIComponent(notebookId)}/assets/${encodeURIComponent(assetId)}/content`)` |
| `apps/web/src/features/notebook-workspace/hooks/useNotebookResources.ts:204` | src: | `// the document contract intentionally stores /api/v1/assets/{id}/content.` |
| `apps/web/src/features/notebook-workspace/hooks/useNotebookResources.ts:205` | src: | `src: `/api/v1/assets/${inline.id}/content`, assetId: inline.id, alt: asset.original_name,` |
| `apps/web/src/pages/CourseLibraryPage.tsx:506` | cover_url | `setGroups((current) => current.map((group) => ({ ...group, notes: group.notes.map((note) => note.id === selectedNote.id ? { ...note, cover_url: withApiBase(`/ap` |

## 影响

- 可选参数：若采用 Bearer 头认证，`notebook_id` 省略时服务端退化为「任意同 ID 资源存在即通过」，
  跨主体读取不会被拦截。第一阶段须裁决「改为必填」还是「由资源反查 owner」。
- 裸媒体 URL：`<img src>` / `window.open` / 打印不会带自定义头，Bearer 方案会让封面、
  附件、页渲染、图块、PDF 导出全部 401。Cookie 会话或签名 URL 是可行替代。
