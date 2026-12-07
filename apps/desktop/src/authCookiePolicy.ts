/**
 * Cookie scope policy for the Electron account-switch flow (ADR-0018).
 *
 * The Gateway sets two unrelated kinds of cookie on the same auth origin:
 *
 * - Better Auth session cookies, named `better-auth.*` (prefixed with
 *   `__Secure-` when `useSecureCookies` is enabled).
 * - The pending account-claim authorization, named `nb_claim_authorization`.
 *
 * Clearing the whole origin drops both. That is wrong: the claim authorization
 * is what lets a signed-in registered account finish claiming the anonymous
 * account's data, so switching accounts would silently cancel an in-flight
 * claim. The desktop shell therefore filters cookies by name and preserves the
 * claim authorization. The cookie value is never read or exposed to the
 * renderer; only the name is inspected.
 */

export const CLAIM_AUTHORIZATION_COOKIE = 'nb_claim_authorization'

const AUTH_COOKIE_PREFIXES = ['better-auth.', '__Secure-better-auth.', '__Host-better-auth.']

/** The pending claim authorization must survive an account switch or sign-out. */
export function isClaimAuthorizationCookie(name: string): boolean {
  return name === CLAIM_AUTHORIZATION_COOKIE
}

/** Whether the cookie belongs to the Better Auth session family. */
export function isAuthSessionCookie(name: string): boolean {
  return AUTH_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix))
}

/** Cookies the desktop shell removes when the authenticated session is cleared. */
export function shouldClearAuthCookie(name: string): boolean {
  return !isClaimAuthorizationCookie(name) && isAuthSessionCookie(name)
}
