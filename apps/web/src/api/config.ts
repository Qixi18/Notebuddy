import { request } from './http'
import type { SettingsStatus, SettingsUpdateResponse } from '../types'

export type ProviderStatus = { provider: string; configured: boolean; status: string; checked_at: string | null; message?: string | null }
export type ConnectivityTestPayload = {
  provider: 'deepseek' | 'embedding'
  api_key?: string
  base_url?: string
  model?: string
}
export type VisionCapabilityTestPayload = { base_url?: string; api_key?: string; model?: string; timeout_seconds?: number }
export type VisionCapabilityStatus = { status: string; supports_image_input: boolean; model?: string | null; checked_at?: string | null; message?: string }
export type OCRStatus = { enabled: boolean; available: boolean; status: string; provider: string; max_pages: number; language: string; timeout_seconds: number }
export type ProcessingRoute = 'standard' | 'llm'
export type UserAiSettingsResponse = {
  scope: 'user'
  deepseek: {
    configured: boolean
    masked_key: string | null
    base_url: string
    model: string
    timeout_seconds: number
    using_personal_key?: boolean
  }
}

export type Capabilities = {
  allowed_extensions: string[]
  max_upload_bytes: number
  max_pages: number
  ocr: OCRStatus
  default_processing_route?: ProcessingRoute
  direct_file_reading?: boolean
  direct_file_max_upload_bytes?: number
  deepseek_configured?: boolean
  direct_file_ready?: boolean
  processing_routes?: Record<ProcessingRoute, { max_upload_bytes: number; max_pages: number }>
}

export const configApi = {
  getSettings: () => request<SettingsStatus>('/api/v1/settings'),
  updateSettings: (updates: Record<string, string>, token?: string) =>
    request<SettingsUpdateResponse>('/api/v1/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'X-Notebook-Settings-Token': token } : {}),
      },
      body: JSON.stringify(updates),
    }),
  getWebSearchStatus: () => request<{ configured: boolean; provider: string; status: string }>('/api/v1/web-search/status'),
  testConnectivity: (payload: ConnectivityTestPayload) =>
    request<ProviderStatus>('/api/v1/config/test-connectivity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  testVisionCapability: (payload: VisionCapabilityTestPayload) =>
    request<VisionCapabilityStatus>('/api/v1/config/test-vision-capability', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  getCapabilities: () => request<Capabilities>('/api/v1/config/capabilities'),
  getUserAiSettings: () => request<UserAiSettingsResponse>('/api/v1/user/ai-settings'),
  updateUserAiSettings: (updates: Record<string, string>) =>
    request<{ updated: string[]; status: UserAiSettingsResponse }>('/api/v1/user/ai-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    }),
  testUserAiConnectivity: (payload: ConnectivityTestPayload) =>
    request<ProviderStatus>('/api/v1/user/ai-settings/test-connectivity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
}
