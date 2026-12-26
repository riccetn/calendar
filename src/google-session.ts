import type { Connection, Session } from './sync.js'
import { attachRenewal } from './google-server.js'
import { getServer } from './server.js'

// Keep the encrypted token in this tab. The non-exportable key belongs to
// the saved connection, so deleting the connection also invalidates old tabs.
const storageKey = 'calendar.google.session.v1'

export function clearGoogleSession() {
  try {
    sessionStorage.removeItem(storageKey)
  } catch {
    // Browser policy can disable session storage independently of IndexedDB.
  }
}

function parameters(account: Connection, iv: Uint8Array<ArrayBuffer>) {
  const additionalData = new TextEncoder().encode(JSON.stringify([account.clientId, account.subject]))
  return { name: 'AES-GCM', iv, additionalData }
}

// Only publish the token after the matching selection commits to IndexedDB.
export async function prepareGoogleSession(
  account: Connection,
  { access, expires, googleGrant, googleWrite }: Session,
) {
  try {
    const key =
      account.sessionKey ??
      (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = new TextEncoder().encode(JSON.stringify({ access, expires, googleGrant, googleWrite }))
    const encrypted = await crypto.subtle.encrypt(parameters(account, iv), key, data)
    const value = btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted)))
    account.sessionKey = key
    return () => {
      try {
        if (Math.max(expires, googleGrant?.until ?? 0) > Date.now()) sessionStorage.setItem(storageKey, value)
        else clearGoogleSession()
      } catch {
        clearGoogleSession()
      }
    }
  } catch {
    // Keep sync usable in memory if Web Crypto is unavailable.
    return clearGoogleSession
  }
}

export async function restoreGoogleSession(account?: Connection): Promise<Session | undefined> {
  try {
    const value = sessionStorage.getItem(storageKey)
    if (!value) return
    if (account?.sessionKey) {
      const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
      const data = await crypto.subtle.decrypt(
        parameters(account, bytes.slice(0, 12)),
        account.sessionKey,
        bytes.slice(12),
      )
      const { access, expires, googleGrant, googleWrite }: Session = JSON.parse(
        new TextDecoder().decode(data),
      )
      if (
        typeof access === 'string' &&
        access &&
        Number.isFinite(expires) &&
        !!account.googleWrite === (googleWrite === true)
      ) {
        const session = {
          access,
          expires,
          ...(googleWrite === true && { googleWrite, subject: account.subject }),
        }
        if (googleGrant && googleGrant.until > Date.now() && getServer()?.origin === googleGrant.origin)
          return attachRenewal({ ...session, googleGrant, subject: account.subject }, account.clientId)
        if (expires > Date.now()) return session
      }
    }
  } catch {
    // Missing storage or an unreadable token should only require reconnecting.
  }
  clearGoogleSession()
}
