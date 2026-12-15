import { request } from '../../api/http'

export type AuthUser = {
  id: string
  name: string
  email: string
  emailVerified: boolean
  createdAt?: string
  isAnonymous?: boolean
}

export type AuthSession = { user: AuthUser; session: { id: string; expiresAt: string } }
export type PrincipalIdentity = {
  id: string; kind: 'user' | 'anonymous'; status: 'active' | 'frozen' | 'retired'; role: 'user' | 'admin'
  daily_ai_limit_enabled?: boolean; user_admin_enabled?: boolean
  display_name?: string | null; daily_ai_calls_used: number; daily_ai_calls_limit: number
  storage_bytes_used: number; storage_bytes_limit: number; anonymous_retention_days?: number | null
  account_claim_status?: string | null; account_claim_error_code?: string | null; account_deletion_status?: string | null
}

export type UserAIProvider = {
  provider_type: 'deepseek' | 'openai'
  model: string
  is_enabled: boolean
  is_default: boolean
  key_configured: boolean
  masked_key: string | null
  last_tested_at: string | null
}

export type UserAIProviderTestStatus =
  | 'connected'
  | 'invalid_key'
  | 'model_or_request_unsupported'
  | 'rate_limited'
  | 'network_unavailable'
  | 'invalid_response'
  | 'provider_error'

export type UserAIProvidersResponse = {
  credential_storage_available: boolean
  system_provider_available: boolean
  providers: UserAIProvider[]
}

function callbackUrl(path: string): string {
  if (typeof window !== 'undefined' && window.noteBuddyDesktop) return `notebuddy://auth${path}`
  return `${location.origin}${path}`
}

export const authApi = {
  clearDesktopSession: async () => {
    if (typeof window !== 'undefined') await window.noteBuddyDesktop?.clearAuthSession()
  },
  publicConfig: () => request<{ allowAnonymous: boolean }>('/api/auth/public-config'),
  session: () => request<AuthSession | null>('/api/auth/get-session'),
  identity: () => request<PrincipalIdentity>('/api/v1/identity'),
  aiProviders: () => request<UserAIProvidersResponse>('/api/v1/account/ai-providers'),
  saveAIProvider: (providerType: UserAIProvider['provider_type'], input: { model: string; apiKey?: string; isDefault: boolean }) => request<UserAIProvider>(`/api/v1/account/ai-providers/${providerType}`, {
    method: 'PUT',
    body: JSON.stringify({ model: input.model, api_key: input.apiKey, is_default: input.isDefault }),
    headers: { 'Content-Type': 'application/json' },
  }),
  makeDefaultAIProvider: (providerType: UserAIProvider['provider_type'] | null) => request<{ success: boolean }>('/api/v1/account/ai-providers/default', {
    method: 'PATCH', body: JSON.stringify({ provider_type: providerType }), headers: { 'Content-Type': 'application/json' },
  }),
  testAIProvider: (providerType: UserAIProvider['provider_type']) => request<{ ok: boolean; status: UserAIProviderTestStatus | string }>(`/api/v1/account/ai-providers/${providerType}/test`, { method: 'POST' }),
  deleteAIProvider: (providerType: UserAIProvider['provider_type']) => request<void>(`/api/v1/account/ai-providers/${providerType}`, { method: 'DELETE' }),
  uploadAvatar: (file: File) => {
    const form = new FormData()
    form.set('image', file)
    return request<{ updated_at: string; mime_type: string }>('/api/v1/account/profile/avatar', { method: 'PUT', body: form })
  },
  deleteAvatar: () => request<void>('/api/v1/account/profile/avatar', { method: 'DELETE' }),
  anonymous: () => request<AuthSession>('/api/auth/sign-in/anonymous', { method: 'POST' }),
  signIn: (email: string, password: string) => request<AuthSession>('/api/auth/sign-in/email', {
    method: 'POST', body: JSON.stringify({ email, password }), headers: { 'Content-Type': 'application/json' },
  }),
  requestSignInCode: (email: string) => request<{ success: boolean }>('/api/auth/email-otp/send-verification-otp', {
    method: 'POST', body: JSON.stringify({ email, type: 'sign-in' }), headers: { 'Content-Type': 'application/json' },
  }),
  signInWithCode: async (email: string, otp: string) => {
    await request<{ token: string; user: AuthUser }>('/api/auth/sign-in/email-otp', {
      method: 'POST', body: JSON.stringify({ email, otp }), headers: { 'Content-Type': 'application/json' },
    })
    const session = await request<AuthSession | null>('/api/auth/get-session')
    if (!session) throw new Error('登录状态未能建立，请重试')
    return session
  },
  signUp: (name: string, email: string, password: string) => request<{ user: AuthUser }>('/api/auth/sign-up/email', {
    method: 'POST', body: JSON.stringify({ name, email, password, callbackURL: callbackUrl('/auth/verify') }), headers: { 'Content-Type': 'application/json' },
  }),
  sendVerification: (email: string) => request<{ success: boolean }>('/api/auth/email-otp/send-verification-otp', {
    method: 'POST', body: JSON.stringify({ email, type: 'email-verification' }), headers: { 'Content-Type': 'application/json' },
  }),
  verifyEmailCode: (email: string, otp: string) => request<{ status: boolean; user: AuthUser }>('/api/auth/email-otp/verify-email', {
    method: 'POST', body: JSON.stringify({ email, otp }), headers: { 'Content-Type': 'application/json' },
  }),
  changeEmail: (newEmail: string) => request<{ status: boolean }>('/api/auth/change-email', {
    method: 'POST', body: JSON.stringify({ newEmail, callbackURL: callbackUrl('/account') }), headers: { 'Content-Type': 'application/json' },
  }),
  updateName: (name: string) => request<{ user: AuthUser }>('/api/auth/update-user', {
    method: 'POST', body: JSON.stringify({ name }), headers: { 'Content-Type': 'application/json' },
  }),
  requestPasswordReset: (email: string) => request<{ success: boolean }>('/api/auth/email-otp/request-password-reset', {
    method: 'POST', body: JSON.stringify({ email }),
    headers: { 'Content-Type': 'application/json' },
  }),
  resetPasswordWithCode: (email: string, otp: string, newPassword: string) => request<{ success: boolean }>('/api/auth/email-otp/reset-password', {
    method: 'POST', body: JSON.stringify({ email, otp, password: newPassword }), headers: { 'Content-Type': 'application/json' },
  }),
  changePassword: (currentPassword: string, newPassword: string) => request<{ status: boolean }>('/api/auth/change-password', {
    method: 'POST', body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions: true }), headers: { 'Content-Type': 'application/json' },
  }),
  revokeOtherSessions: () => request<{ status: boolean }>('/api/auth/revoke-other-sessions', { method: 'POST' }),
  revokeSessions: () => request<{ status: boolean }>('/api/auth/revoke-sessions', { method: 'POST' }),
  sessions: () => request<Array<{ id: string; createdAt: string; expiresAt: string; userAgent?: string | null }>>('/api/auth/list-sessions'),
  revokeSession: (sessionId: string) => request<{ status: boolean }>('/api/auth/revoke-session', {
    method: 'POST', body: JSON.stringify({ sessionId }), headers: { 'Content-Type': 'application/json' },
  }),
  startAccountClaim: () => request<{ expiresAt: string }>('/api/v1/account/claims/authorize', { method: 'POST' }),
  accountClaimAvailability: () => request<{ available: boolean }>('/api/v1/account/claims/availability'),
  previewAccountClaim: () => request<{
    ready: boolean; resource_counts: Record<string, number>; total_bytes: number
    active_job_count: number; conflict_codes: string[]
    manifest_hash?: string; manifest_version?: number
  }>('/api/v1/account/claims/preview', { method: 'POST' }),
  confirmAccountClaim: (expectedManifestHash?: string) => request<{ eventId: string; status: string }>('/api/v1/account/claims/confirm', {
    method: 'POST',
    ...(expectedManifestHash
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expected_manifest_hash: expectedManifestHash }) }
      : {}),
  }),
  claimEventStatus: (eventId: string) => request<{
    eventId: string
    outboxStatus: 'pending' | 'delivering' | 'delivered' | 'rejected'
    claim: {
      event_id: string; claim_id: string; claim_status: string
      error_code: string | null; received_at: string; updated_at: string
    } | null
  }>(`/api/v1/account/claims/events/${encodeURIComponent(eventId)}`),
  requestAccountDeletion: () => request<{ deletion_id: string; status: string }>('/api/v1/identity/deletion', { method: 'POST' }),
  signOut: () => request<void>('/api/auth/sign-out', { method: 'POST' }),
}
