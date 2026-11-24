import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { SettingsPanel } from '../src/components/SettingsPanel'
import { api } from '../src/api'
import type { SettingsStatus } from '../src/types'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('settings offers both routes and saves the selected default', async () => {
  const status: SettingsStatus = {
    deepseek: { configured: true, masked_key: '********', base_url: 'https://api.example.test', model: 'vision', timeout_seconds: 60 },
    embedding: { configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: null },
    vision: { configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: 60, image_capability: { status: 'unconfigured', supports_image_input: false } },
    storage: { data_dir: 'test', database: 'test.db', max_upload_mb: 50, processing_route: 'standard' },
    limits: { allowed_extensions: ['.pdf'], editable_keys: ['NOTEBOOK_DOCUMENT_PROCESSING_ROUTE'], secret_write_enabled: false, token_required: false },
    source: { env_path: 'test.env', env_exists: true, override_keys: [] },
  }
  vi.spyOn(api, 'getSettings').mockResolvedValue(status)
  const save = vi.spyOn(api, 'updateSettings').mockResolvedValue({ updated: ['NOTEBOOK_DOCUMENT_PROCESSING_ROUTE'], backup_path: null, warnings: [], status: { ...status, storage: { ...status.storage, processing_route: 'llm' } } })
  render(<SettingsPanel onClose={() => {}} />)
  const select = await screen.findByLabelText('默认文档处理路线')
  expect(screen.getByRole('option', { name: '标准处理' })).toBeTruthy()
  expect(screen.getByRole('option', { name: 'AI 增强' })).toBeTruthy()
  fireEvent.change(select, { target: { value: 'llm' } })
  fireEvent.click(screen.getByRole('button', { name: /保存/ }))
  await waitFor(() => expect(save).toHaveBeenCalledWith({ NOTEBOOK_DOCUMENT_PROCESSING_ROUTE: 'llm' }, undefined))
  expect((select as HTMLSelectElement).value).toBe('llm')
})

test('image processing uses the primary model without separate visual-model controls', async () => {
  const status: SettingsStatus = {
    deepseek: { configured: true, masked_key: '********', base_url: 'https://api.example.test', model: 'text-model', timeout_seconds: 60 },
    embedding: { configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: null },
    vision: { configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: 60, image_capability: { status: 'unconfigured', supports_image_input: false } },
    storage: { data_dir: 'test', database: 'test.db', max_upload_mb: 50, processing_route: 'standard' },
    limits: { allowed_extensions: ['.pdf'], editable_keys: [], secret_write_enabled: false, token_required: false },
    source: { env_path: 'test.env', env_exists: true, override_keys: [] },
  }
  vi.spyOn(api, 'getSettings').mockResolvedValue(status)
  const preflight = vi.spyOn(api, 'testVisionCapability')
  render(<SettingsPanel onClose={() => {}} />)
  await screen.findByLabelText('DeepSeek 模型')
  expect(screen.queryByText(/累计上限.*10\.00/)).toBeNull()
  expect(screen.queryByLabelText('视觉服务地址')).toBeNull()
  expect(screen.queryByLabelText('视觉模型 ID')).toBeNull()
  expect(screen.queryByLabelText(/视觉 API Key/)).toBeNull()
  expect(screen.queryByRole('button', { name: '预检图片输入能力' })).toBeNull()
  expect(screen.queryByLabelText('视觉输入价（USD / 百万 Token）')).toBeNull()
  expect(screen.getByText(/图片读取与笔记生成共用主模型/)).toBeTruthy()
  expect(preflight).not.toHaveBeenCalled()
})
