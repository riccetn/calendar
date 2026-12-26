import { googleScopes, googleWriteScopes } from '../src/server-contract.ts'

const encoder = new TextEncoder()

// Keep refresh tokens opaque outside the Worker. Only this OAuth client and
// calling site can redeem a ticket, for at most a week from consent.
async function ticketKey(secret: string, clientId: string, origin: string) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(clientId),
      info: encoder.encode('calendar/refresh/v1/' + origin),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function seal(key: CryptoKey, refresh: string, until: number) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = encoder.encode(JSON.stringify({ refresh, until }))
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)))
}

async function open(key: CryptoKey, value: string) {
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12))
  return JSON.parse(new TextDecoder().decode(data)) as { refresh: string; until: number }
}

type Grant = {
  access_token?: string
  expires_in?: number
  scope?: string
  refresh_token?: string
  error?: string
}

export async function googleToken(
  clientId: string,
  secret: string,
  origin: string,
  exchange: boolean,
  value: string,
  headers: Headers,
  send: typeof fetch,
) {
  const key = await ticketKey(secret, clientId, origin)
  const body = new URLSearchParams({ client_id: clientId, client_secret: secret })
  let until = Date.now() + 7 * 86400000
  if (exchange) {
    body.set('grant_type', 'authorization_code')
    body.set('code', value)
    body.set('redirect_uri', origin)
  } else {
    const ticket = await open(key, value).catch(() => undefined)
    if (!ticket || ticket.until <= Date.now()) return new Response(null, { status: 401, headers })
    until = ticket.until
    body.set('grant_type', 'refresh_token')
    body.set('refresh_token', ticket.refresh)
  }
  const response = await send('https://oauth2.googleapis.com/token', {
    method: 'POST',
    // This Workers compatibility date rejects redirect: 'error' before sending.
    // Never forward the client secret or grant to a redirect destination.
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
    body,
  })
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    return new Response(null, { status: 502, headers })
  }
  const result: Grant = await response.json()
  if (!response.ok)
    return new Response(null, { status: result.error === 'invalid_grant' ? 401 : 502, headers })
  const granted = new Set(result.scope?.split(' '))
  const googleWrite = googleWriteScopes.every((s) => granted.has(s))
  if (
    !result.access_token ||
    !result.expires_in ||
    result.expires_in <= 30 ||
    (!googleWrite && !googleScopes.every((s) => granted.has(s)))
  )
    return new Response(null, { status: 403, headers })
  const ticket = result.refresh_token
    ? await seal(key, result.refresh_token, until)
    : exchange
      ? undefined
      : value
  return Response.json(
    {
      access: result.access_token,
      expiresIn: result.expires_in,
      ...(googleWrite && { googleWrite }),
      ticket,
      until: ticket ? until : undefined,
    },
    { headers },
  )
}
