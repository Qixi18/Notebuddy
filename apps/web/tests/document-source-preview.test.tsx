import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { api } from '../src/api'
import { DocumentSourcePreview } from '../src/features/notebook-editor/DocumentSourcePreview'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('links a verified PDF evidence block to the original physical page', async () => {
  const run = {
    id: 'run-pdf', asset_id: 'asset-1', status: 'completed', is_current: true,
    file_level_source: true, page_count: 1, text_chars: 40, quality_status: 'complete',
    quality: { status: 'complete', warnings: [] }, created_at: '2026-10-27T00:00:00Z',
  }
  vi.spyOn(api, 'listAssetParseRuns').mockResolvedValue([run])
  vi.spyOn(api, 'getAssetDocument').mockResolvedValue({ run, sections: [], pages: [{
    page_number: 1, status: 'parsed', extraction: 'vision', confidence: null, warnings: [],
    text_chars: 40, render_url: null,
  }] })
  vi.spyOn(api, 'getAssetCoverage').mockRejectedValue(new Error('Coverage unavailable'))
  vi.spyOn(api, 'getAssetPageEvidence').mockResolvedValue([
    { block_id: 'verified', page_number: 1, type: 'paragraph', level: 0, text: 'Verified quote',
      latex: null, confidence: null, extraction: 'vision', warnings: [], original_pdf_page: 2 },
    { block_id: 'unverified', page_number: 1, type: 'paragraph', level: 0, text: 'Unverified quote',
      latex: null, confidence: null, extraction: 'vision', warnings: [] },
  ])
  render(<DocumentSourcePreview assetId="asset-1" notebookId="book-1" fileName="lesson.pdf" onClose={() => undefined} />)

  expect((await screen.findByRole('link', { name: '第 2 页' })).getAttribute('href'))
    .toBe('/api/v1/notebooks/book-1/assets/asset-1/content#page=2')
  expect(screen.getByText('整份资料', { exact: true })).toBeTruthy()
  expect(screen.queryByText(/第 1 页/)).toBeNull()
})

test('file-level Direct File reading links to the original without exposing page one', async () => {
  const run = {
    id: 'run-file', asset_id: 'asset-1', status: 'completed', is_current: true,
    file_level_source: true, page_count: 1, text_chars: 10, quality_status: 'complete',
    quality: { status: 'complete', warnings: [] }, created_at: '2026-10-27T00:00:00Z',
  }
  vi.spyOn(api, 'listAssetParseRuns').mockResolvedValue([run])
  vi.spyOn(api, 'getAssetDocument').mockResolvedValue({ run, sections: [], pages: [{
    page_number: 1, status: 'parsed', extraction: 'vision', confidence: null, warnings: [],
    text_chars: 10, render_url: null,
  }] })
  vi.spyOn(api, 'getAssetCoverage').mockRejectedValue(new Error('Coverage unavailable'))
  vi.spyOn(api, 'getAssetPageEvidence').mockResolvedValue([])
  render(<DocumentSourcePreview assetId="asset-1" notebookId="book-1"
    fileName="lesson.docx" onClose={() => undefined} />)
  const original = await screen.findByRole('link', { name: '打开原文件' })
  expect(original.getAttribute('href')).toBe('/api/v1/notebooks/book-1/assets/asset-1/content')
  expect(screen.queryByText(/第 1 页/)).toBeNull()
})

test('loads scoped parse version, page evidence and coverage in the Notebook preview', async () => {
  vi.spyOn(api, 'listAssetParseRuns').mockResolvedValue([{
    id: 'run-1', asset_id: 'asset-1', status: 'completed', is_current: false,
    page_count: 2, text_chars: 40, quality_status: 'complete', quality: { status: 'complete', warnings: [] },
    created_at: '2026-10-27T00:00:00Z',
  }, {
    id: 'run-new', asset_id: 'asset-1', status: 'completed', is_current: true, file_level_source: true,
    page_count: 1, text_chars: 40, quality_status: 'complete', quality: { status: 'complete', warnings: [] },
    created_at: '2026-11-03T00:00:00Z',
  }])
  vi.spyOn(api, 'getAssetDocument').mockResolvedValue({
    run: {
      id: 'run-1', asset_id: 'asset-1', status: 'completed', is_current: false,
      page_count: 2, text_chars: 40, quality_status: 'complete', quality: { status: 'complete', warnings: [] },
      created_at: '2026-10-27T00:00:00Z',
    },
    pages: [1, 2].map((page_number) => ({
      page_number, status: 'parsed', extraction: 'native_text', confidence: 0.95,
      warnings: [], text_chars: 20, render_url: null,
    })),
    sections: [],
  })
  vi.spyOn(api, 'getAssetCoverage').mockResolvedValue({
    asset_id: 'asset-1', asset_name: 'limits.pdf', parse_run_id: 'run-1', total_blocks: 1, cited_blocks: 1,
    pages: [{ page_number: 1, total: 1, cited: 0 }, { page_number: 2, total: 1, cited: 1 }],
    blocks: [{ block_id: 'b-2', page_number: 2, quote: '极限证据', citations: [{
      notebook_id: 'book-1', notebook_title: '极限笔记', block_id: 'h-2', page_number: 2,
    }] }],
  })
  const evidence = vi.spyOn(api, 'getAssetPageEvidence').mockResolvedValue([{
    block_id: 'b-2', page_number: 2, type: 'paragraph', level: 0, text: '极限证据',
    latex: null, confidence: 0.95, extraction: 'native_text', warnings: [],
  }])
  vi.spyOn(api, 'listPages').mockResolvedValue([])
  vi.spyOn(api, 'listMaterialWebSources').mockResolvedValue([])

  render(<DocumentSourcePreview assetId="asset-1" notebookId="book-1" materialId="material-1"
    initialPage={2} initialRunId="run-1" fileName="limits.pdf" mimeType="application/pdf" onClose={() => undefined} />)

  expect(await screen.findByText('极限证据')).toBeTruthy()
  expect(screen.getByText(/解析质量：complete/)).toBeTruthy()
  expect(screen.getByText(/关联 Notebook：极限笔记/)).toBeTruthy()
  expect(screen.getByText('来源覆盖 · 1/1 个解析块已关联')).toBeTruthy()
  expect(api.listAssetParseRuns).toHaveBeenCalledWith('asset-1', 'book-1')
  await waitFor(() => expect(evidence).toHaveBeenCalledWith('asset-1', 'book-1', 2, 'run-1'))

  fireEvent.click(screen.getByRole('button', { name: '第 1 页 · 0/1' }))
  await waitFor(() => expect(evidence).toHaveBeenCalledWith('asset-1', 'book-1', 1, 'run-1'))
  fireEvent.click(screen.getByRole('button', { name: '第 1 页 · 95%' }))
  await waitFor(() => expect(evidence).toHaveBeenCalledWith('asset-1', 'book-1', 1, 'run-1'))
})

test('shows partial parse warnings and generation limits to the user', async () => {
  const run = {
    id: 'run-partial', asset_id: 'asset-1', status: 'completed', is_current: true,
    page_count: 2, text_chars: 24, quality_status: 'partial',
    quality: {
      status: 'partial', generation_allowed: true,
      issues: [{ code: 'empty_pages', severity: 'warning', message: '第 2 页没有可用文字或结构' }],
    },
    created_at: '2026-10-27T00:00:00Z',
  }
  vi.spyOn(api, 'listAssetParseRuns').mockResolvedValue([run])
  vi.spyOn(api, 'getAssetDocument').mockResolvedValue({
    run,
    pages: [
      { page_number: 1, status: 'parsed', extraction: 'native_text', confidence: 0.95, warnings: [], text_chars: 24, render_url: null },
      { page_number: 2, status: 'empty', extraction: 'none', confidence: null, warnings: ['本页没有可用的文字或结构化内容'], text_chars: 0, render_url: null },
    ],
    sections: [],
  })
  vi.spyOn(api, 'getAssetCoverage').mockResolvedValue({
    asset_id: 'asset-1', asset_name: 'limits.pdf', parse_run_id: run.id, total_blocks: 0, cited_blocks: 0,
    pages: [], blocks: [],
  })
  vi.spyOn(api, 'getAssetPageEvidence').mockResolvedValue([])
  vi.spyOn(api, 'listPages').mockResolvedValue([])
  vi.spyOn(api, 'listMaterialWebSources').mockResolvedValue([])

  render(<DocumentSourcePreview assetId="asset-1" notebookId="book-1" materialId="material-1"
    fileName="limits.pdf" mimeType="application/pdf" onClose={() => undefined} />)

  expect(await screen.findByText(/生成内容仅依据已识别页面/)).toBeTruthy()
  expect(screen.getByText('第 2 页没有可用文字或结构')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
  expect(await screen.findByText('本页没有可用的文字或结构化内容')).toBeTruthy()
})

test('split-mode DOCX/PPTX automatically shows parsed content without a blank pane', async () => {
  const run = {
    id: 'run-pptx', asset_id: 'asset-pptx', status: 'completed', is_current: true,
    file_level_source: true, page_count: 1, text_chars: 120, quality_status: 'complete',
    quality: { status: 'complete', warnings: [] }, created_at: '2026-10-27T00:00:00Z',
  }
  vi.spyOn(api, 'listAssetParseRuns').mockResolvedValue([run])
  vi.spyOn(api, 'getAssetDocument').mockResolvedValue({ run, sections: [], pages: [{
    page_number: 1, status: 'parsed', extraction: 'vision', confidence: null, warnings: [],
    text_chars: 120, render_url: null,
  }] })
  vi.spyOn(api, 'getAssetCoverage').mockRejectedValue(new Error('Coverage unavailable'))
  vi.spyOn(api, 'getAssetPageEvidence').mockResolvedValue([{
    block_id: 'b-slide', page_number: 1, type: 'paragraph', level: 0, text: '梯度下降收敛定理',
    latex: null, confidence: null, extraction: 'vision', warnings: [],
  }])

  render(<DocumentSourcePreview assetId="asset-pptx" notebookId="book-1" fileName="slides.pptx" mode="split" onClose={() => undefined} />)

  expect(await screen.findByText('梯度下降收敛定理')).toBeTruthy()
  expect(screen.getByText(/当前为 PPTX 原件/)).toBeTruthy()
})

test('split-mode image renders inline original preview with zoom controls and view tabs', async () => {
  const run = {
    id: 'run-img', asset_id: 'asset-img', status: 'completed', is_current: true,
    file_level_source: true, page_count: 1, text_chars: 32, quality_status: 'complete',
    quality: { status: 'complete', warnings: [] }, created_at: '2026-10-27T00:00:00Z',
  }
  vi.spyOn(api, 'listAssetParseRuns').mockResolvedValue([run])
  vi.spyOn(api, 'getAssetDocument').mockResolvedValue({ run, sections: [], pages: [{
    page_number: 1, status: 'parsed', extraction: 'vision', confidence: null, warnings: [],
    text_chars: 32, render_url: null,
  }] })
  vi.spyOn(api, 'getAssetCoverage').mockRejectedValue(new Error('Coverage unavailable'))
  vi.spyOn(api, 'getAssetPageEvidence').mockResolvedValue([{
    block_id: 'b-img', page_number: 1, type: 'paragraph', level: 0, text: '板书推导过程',
    latex: null, confidence: null, extraction: 'vision', warnings: [],
  }])

  render(<DocumentSourcePreview assetId="asset-img" notebookId="book-1" fileName="board.png" mimeType="image/png" mode="split" onClose={() => undefined} />)

  const img = await screen.findByRole('img', { name: 'board.png 原件预览' })
  expect(img.getAttribute('src')).toBe('/api/v1/notebooks/book-1/assets/asset-img/content')
  fireEvent.click(screen.getByRole('button', { name: '放大图片' }))
  expect(screen.getByText('125%')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: '原件 + 解析' }))
  expect(await screen.findByText('板书推导过程')).toBeTruthy()
})
