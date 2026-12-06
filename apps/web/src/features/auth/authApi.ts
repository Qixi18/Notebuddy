import { request } from '../../api/http'

export type AuthUser = {
  id: string
  name: string
  email: string
  emailVerified: boolean
  isAnonymous?: boolean
}

export type AuthSession = { user: AuthUser; session: { id: string; expiresAt: string } }
export type PrincipalIdentity = { id: string; kind: 'user' | 'anonymous'; status: 'active' | 'frozen' | 'retired'; display_name?: string | null }

function callbackUrl(path: string): string {
  if (typeof window !== 'undefined' && window.noteBuddyDesktop) return `notebuddy://auth${path}`
  return `${location.origin}${path}`
}

export const authApi = {
  session: () => request<AuthSession | null>('/api/auth/get-session'),
  identity: () => request<PrincipalIdentity>('/api/v1/identity'),
  anonymous: () => request<AuthSession>('/api/auth/sign-in/anonymous', { method: 'POST' }),
  signIn: (email: string, password: string) => request<AuthSession>('/api/auth/sign-in/email', {
    method: 'POST', body: JSON.stringify({ email, password }), headers: { 'Content-Type': 'application/json' },
  }),
  signUp: (name: string, email: string, password: string) => request<{ user: AuthUser }>('/api/auth/sign-up/email', {
    method: 'POST', body: JSON.stringify({ name, email, password, callbackURL: callbackUrl('/auth/verify') }), headers: { 'Content-Type': 'application/json' },
  }),
  sendVerification: (email: string) => request<{ status: boolean }>('/api/auth/send-verification-email', {
    method: 'POST', body: JSON.stringify({ email, callbackURL: callbackUrl('/auth/verify') }), headers: { 'Content-Type': 'application/json' },
  }),
  changeEmail: (newEmail: string) => request<{ status: boolean }>('/api/auth/change-email', {
    method: 'POST', body: JSON.stringify({ newEmail, callbackURL: callbackUrl('/account') }), headers: { 'Content-Type': 'application/json' },
  }),
  updateName: (name: string) => request<{ user: AuthUser }>('/api/auth/update-user', {
    method: 'POST', body: JSON.stringify({ name }), headers: { 'Content-Type': 'application/json' },
  }),
  requestPasswordReset: (email: string) => request<{ status: boolean }>('/api/auth/request-password-reset', {
    method: 'POST', body: JSON.stringify({ email, redirectTo: callbackUrl('/account/reset-password') }),
    headers: { 'Content-Type': 'application/json' },
  }),
  resetPassword: (token: string, newPassword: string) => request<{ status: boolean }>('/api/auth/reset-password', {
    method: 'POST', body: JSON.stringify({ token, newPassword }), headers: { 'Content-Type': 'application/json' },
  }),
  changePassword: (currentPassword: string, newPassword: string) => request<{ status: boolean }>('/api/auth/change-password', {
    method: 'POST', body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions: true }), headers: { 'Content-Type': 'application/json' },
  }),
  revokeOtherSessions: () => request<{ status: boolean }>('/api/auth/revoke-other-sessions', { method: 'POST' }),
  revokeSessions: () => request<{ status: boolean }>('/api/auth/revoke-sessions', { method: 'POST' }),
  sessions: () => request<Array<{ id: string; createdAt: string; expiresAt: string }>>('/api/auth/list-sessions'),
  revokeSession: (sessionId: string) => request<{ status: boolean }>('/api/auth/revoke-session', {
    method: 'POST', body: JSON.stringify({ sessionId }), headers: { 'Content-Type': 'application/json' },
  }),
  signOut: () => request<void>('/api/auth/sign-out', { method: 'POST' }),
}
