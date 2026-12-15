import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { SettingsPanel } from '../src/components/SettingsPanel'
import { api } from '../src/api'
import type { SettingsStatus } from '../src/types'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('settings hides processing routes and saves changes to the DeepSeek model', async () => {
  const status: SettingsStatus = {
    deepseek: { configured: true, masked_key: '********', base_url: 'https://api.example.test', model: 'vision', timeout_seconds: 60 },
    embedding: { configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: null },
    vision: { configured: false, masked_key: null, base_url: null, model: null, timeout_seconds: 60, image_capability: { status: 'unconfigured', supports_image_input: false } },
    storage: { data_dir: 'test', database: 'test.db', max_upload_mb: 50, processing_route: 'standard' },
    limits: { allowed_extensions: ['.pdf'], editable_keys: ['DEEPSEEK_MODEL', 'NOTEBOOK_DOCUMENT_PROCESSING_ROUTE'], secret_write_enabled: false, token_required: false },
    source: { env_path: 'test.env', env_exists: true, override_keys: [] },
  }
  vi.spyOn(api, 'getSettings').mockResolvedValue(status)
  const save = vi.spyOn(api, 'updateSettings').mockResolvedValue({
    updated: ['DEEPSEEK_MODEL'], backup_path: null, warnings: [],
    status: { ...status, deepseek: { ...status.deepseek, model: 'deepseek-flash' } },
  })
  render(<SettingsPanel onClose={() => {}} />)
  const model = await screen.findByLabelText<HTMLInputElement>('DeepSeek 模型')
  expect(screen.queryByLabelText('默认文档处理路线')).toBeNull()
  expect(screen.queryByText('NOTEBOOK_DOCUMENT_PROCESSING_ROUTE')).toBeNull()
  const advanced = screen.getByText('高级设置').closest('details')
  expect(advanced?.open).toBe(false)
  fireEvent.click(screen.getByText('高级设置'))
  expect(advanced?.open).toBe(true)
  expect(advanced?.contains(screen.getByLabelText('Embedding 模型'))).toBe(true)
  fireEvent.change(model, { target: { value: 'deepseek-flash' } })
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith({ DEEPSEEK_MODEL: 'deepseek-flash' }, undefined))
  expect(model.value).toBe('deepseek-flash')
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
  expect(preflight).not.toHaveBeenCalled()
})
