import { boundedText, feedLimit, outlookFeed, validClientId } from '../src/server-contract.ts'
import { googleToken } from './google.ts'

type Env = {
  ASSETS: { fetch(request: Request): Promise<Response> }
  ALLOWED_ORIGINS?: string
  SERVER_KEY?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
}

function sameKey(value: string, key: string) {
  let diff = value.length ^ key.length
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ value.charCodeAt(i)
  return diff === 0
}

async function calendar(link: string, headers: Headers, send: typeof fetch) {
  let url = new URL(link)
  const signal = AbortSignal.timeout(25000)
  for (let i = 0; i < 5; i++) {
    if (!outlookFeed(url)) return new Response(null, { status: 400, headers })
    const response = await send(url, { redirect: 'manual', cache: 'no-store', signal })
    const location = response.headers.get('Location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel()
      url = new URL(location, url)
      continue
    }
    if (response.status !== 200) break
    const text = (await boundedText(response, feedLimit))?.trim()
    if (text === undefined) return new Response(null, { status: 413, headers })
    if (!/^BEGIN:VCALENDAR\r?\n/i.test(text) || !/\nEND:VCALENDAR$/i.test(text)) break
    headers.set('Content-Type', 'text/calendar; charset=utf-8')
    return new Response(text, { headers })
  }
  return new Response(null, { status: 502, headers })
}

export async function handle(request: Request, env: Env, send: typeof fetch = fetch) {
  const url = new URL(request.url)
  if (url.pathname === '/' && request.method === 'GET')
    return env.ASSETS.fetch(new Request(new URL('/index.html', url), { headers: request.headers }))

  const headers = new Headers({
    'Cache-Control': 'no-store',
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
  })
  const fail = (status: number) => new Response(null, { status, headers })
  const origin = request.headers.get('Origin')
  if (!origin || (origin !== url.origin && !env.ALLOWED_ORIGINS?.split(/[\s,]+/).includes(origin)))
    return fail(403)
  headers.set('Access-Control-Allow-Origin', origin)
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Methods', 'POST')
    headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Server-Key, X-Requested-With')
    headers.set('Access-Control-Max-Age', '3600')
    return new Response(null, { status: 204, headers })
  }
  if (request.method !== 'POST') return fail(405)
  if (!env.SERVER_KEY || !sameKey(request.headers.get('X-Server-Key') ?? '', env.SERVER_KEY)) return fail(401)
  if (
    request.headers.get('X-Requested-With') !== 'XMLHttpRequest' ||
    request.headers.get('Content-Type') !== 'application/json'
  )
    return fail(400)

  const id = env.GOOGLE_CLIENT_ID
  const secret = env.GOOGLE_CLIENT_SECRET
  const google = id && validClientId(id) && secret ? id : ''
  if (url.pathname === '/api/ping') return Response.json({ outlook: true, google }, { headers })
  const text = await boundedText(request, 16384)
  if (text === undefined) return fail(413)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return fail(400)
  }
  if (typeof value !== 'string' || !value) return fail(400)
  try {
    if (url.pathname === '/api/outlook') return await calendar(value, headers, send)
    if (url.pathname === '/api/google/code' || url.pathname === '/api/google/refresh') {
      if (!google || !secret) return fail(503)
      return await googleToken(
        google,
        secret,
        origin,
        url.pathname === '/api/google/code',
        value,
        headers,
        send,
      )
    }
    return fail(404)
  } catch {
    // Don't expose upstream error bodies, private URLs or OAuth credentials.
    return fail(502)
  }
}

export default {
  fetch(request: Request, env: Env) {
    return handle(request, env)
  },
}
