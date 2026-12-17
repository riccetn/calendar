import { add } from './model.js'
import type { ImportedItem } from './model.js'
import type { Calendar, Session, Snapshot, WindowDates } from './sync.js'
import { displayTime, SyncError as GoogleError } from './sync.js'
import { googleScopes as scopes, validClientId } from './server-contract.js'
export { validClientId } from './server-contract.js'
export { syncWindow, SyncError as GoogleError } from './sync.js'

const api = 'https://www.googleapis.com/calendar/v3/'
export interface TokenResponse {
  access_token: string
  scope: string
  expires_in: number
  error?: string
}
export interface OAuth {
  initCodeClient(config: {
    client_id: string
    scope: string
    include_granted_scopes: false
    ux_mode: 'popup'
    select_account: true
    callback: (response: { code?: string; error?: string }) => void
    error_callback: () => void
  }): { requestCode(): void }
  initTokenClient(config: {
    client_id: string
    scope: string
    include_granted_scopes: false
    prompt: string
    callback: (response: TokenResponse) => void
    error_callback: () => void
  }): { requestAccessToken(): void }
}
declare global {
  interface Window {
    google?: { accounts?: { oauth2?: OAuth } }
  }
}

let loading: Promise<OAuth> | undefined
export function loadIdentity(): Promise<OAuth> {
  const identity = window.google?.accounts?.oauth2
  if (identity) return Promise.resolve(identity)
  if (loading) return loading
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    const timeout = setTimeout(failed, 20000)
    function failed() {
      clearTimeout(timeout)
      script.remove()
      loading = undefined
      reject(new Error('Google sign-in could not load. Check your connection and allow Google sign-in.'))
    }
    script.onerror = failed
    script.onload = () => {
      clearTimeout(timeout)
      const auth = window.google?.accounts?.oauth2
      if (auth) resolve(auth)
      else failed()
    }
    document.head.append(script)
  })
  return loading
}

// Invoke directly in the click handler. Only a confirmed selection can save the session.
export function authorize(auth: OAuth, clientId: string): Promise<Session> {
  return new Promise((resolve, reject) => {
    if (!validClientId(clientId)) throw Error('Enter a valid Google web client ID.')
    auth
      .initTokenClient({
        client_id: clientId,
        scope: scopes.join(' '),
        include_granted_scopes: false,
        prompt: 'select_account',
        callback(result) {
          const granted = new Set((result.scope || '').split(' '))
          if (
            result.error ||
            !result.access_token ||
            !scopes.every((scope) => granted.has(scope)) ||
            !(Number(result.expires_in) > 0)
          ) {
            reject(
              Error('Google access was incomplete. Allow both read-only calendar permissions to continue.'),
            )
            return
          }
          resolve({
            access: result.access_token,
            expires: Date.now() + Number(result.expires_in) * 1000 - 30000,
          })
        },
        error_callback: () => reject(Error('Sign-in was closed or blocked. Allow popups and try again.')),
      })
      .requestAccessToken()
  })
}

async function get(url: URL, session: Session, signal: AbortSignal) {
  const request = () =>
    fetch(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      headers: { Authorization: 'Bearer ' + session.access },
    })
  let response = session.expires > Date.now() ? await request() : undefined
  if ((!response || response.status === 401) && session.renew) {
    await session.renew(signal)
    response = await request()
  }
  if (!response) throw new GoogleError('Sign in again to refresh Google Calendar.', 401)
  if (!response.ok) {
    const status = response.status
    if (status === 401) throw new GoogleError('Sign in again to refresh Google Calendar.', 401)
    const body = await response.json().catch(() => null)
    const reason = body?.error?.errors?.[0]?.reason
    if (status === 429 || /^(rateLimitExceeded|userRateLimitExceeded|quotaExceeded)$/.test(reason)) {
      const retry = response.headers.get('Retry-After')
      const at = retry && isNaN(Number(retry)) ? Date.parse(retry) : Date.now() + Number(retry) * 1000
      throw new GoogleError(
        'Google’s request limit was reached. Try again later.',
        429,
        Math.max(at || 0, Date.now() + 60000),
      )
    }
    if (reason === 'accessNotConfigured')
      throw new GoogleError('Enable the Google Calendar API for this client in Google Cloud.', 403)
    if (status === 403 || status === 404)
      throw new GoogleError('Check that this account can read the calendar.', status)
    throw new GoogleError('Google Calendar is unavailable. Try again later.', status)
  }
  return response.json()
}

export async function identity(session: Session, signal: AbortSignal): Promise<string> {
  const user = await get(new URL('https://openidconnect.googleapis.com/v1/userinfo'), session, signal)
  if (typeof user?.sub !== 'string' || !user.sub) throw Error('Google could not confirm the account.')
  session.subject = user.sub
  return user.sub
}

async function* pages(url: URL, session: Session, signal: AbortSignal) {
  const seen = new Set<string>()
  while (true) {
    const page = await get(url, session, signal)
    // Empty collections can omit items. A malformed response must never
    // be mistaken for an empty replacement snapshot.
    const empty =
      page?.items === undefined && ['calendar#calendarList', 'calendar#events'].includes(page?.kind)
    if (!empty && !Array.isArray(page?.items)) {
      throw Error('Google returned an invalid calendar page.')
    }
    yield page.items ?? []
    const next = page.nextPageToken
    if (!next) return
    if (typeof next !== 'string' || seen.has(next)) throw Error('Google returned an invalid page token.')
    seen.add(next)
    url.searchParams.set('pageToken', next)
  }
}

export async function listCalendars(session: Session, signal: AbortSignal) {
  const url = new URL('users/me/calendarList', api)
  url.search = new URLSearchParams({
    minAccessRole: 'reader',
    showHidden: 'true',
    maxResults: '250',
    fields: 'kind,nextPageToken,items(id,summary,summaryOverride)',
  }).toString()
  const calendars = new Map<string, Calendar>()
  for await (const page of pages(url, session, signal)) {
    for (const row of page) {
      if (typeof row?.id !== 'string' || !row.id) throw Error('Google returned an invalid calendar.')
      const name = row.summaryOverride || row.summary || row.id
      calendars.set(row.id, { id: row.id, name: String(name) })
    }
  }
  return Array.from(calendars.values())
}

export type Boundary = { date?: string; dateTime?: string }
export interface RemoteEvent {
  id: string
  summary?: string
  location?: string
  status?: string
  start?: Boundary
  end?: Boundary
}

function dateOnly(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid Google Calendar date.')
  return value + 'T00:00'
}

function instant(value: string | undefined) {
  if (!value || !/(Z|[+-]\d\d:\d\d)$/i.test(value) || !Number.isFinite(Date.parse(value))) {
    throw Error('Missing time zone or invalid Google Calendar time.')
  }
  return Date.parse(value)
}

export function normalize(row: RemoteEvent, cal: Calendar): ImportedItem | undefined {
  if (row?.status === 'cancelled') return
  if (typeof row?.id !== 'string' || !row.id || !row.start || !row.end)
    throw Error('Incomplete Google event.')
  const base = {
    source: 'google' as const,
    id: JSON.stringify(['google', cal.id, row.id]),
    calendarId: cal.id,
    calendarName: cal.name,
    title: row.summary?.trim() || 'Busy',
    location: row.location || '',
    notes: '',
  }
  if (row.start.date && row.end.date) {
    const start = dateOnly(row.start.date),
      end = dateOnly(row.end.date)
    if (start >= end) throw Error('Invalid all-day event.')
    return { ...base, start, end, allDay: true }
  }
  const startMs = instant(row.start.dateTime),
    endMs = instant(row.end.dateTime)
  if (endMs < startMs) throw Error('Invalid Google event duration.')
  return displayTime({ ...base, allDay: false, startMs, endMs, start: '', end: '' })
}

export async function download(
  cal: Calendar,
  window: WindowDates,
  session: Session,
  signal: AbortSignal,
): Promise<Snapshot> {
  const url = new URL('calendars/' + encodeURIComponent(cal.id) + '/events', api)
  url.search = new URLSearchParams({
    singleEvents: 'true',
    showDeleted: 'false',
    maxResults: '2500',
    timeZone: 'UTC',
    timeMin: add(window.first, -2) + 'T00:00:00Z',
    timeMax: add(window.until, 2) + 'T00:00:00Z',
    fields: 'kind,nextPageToken,items(id,status,summary,location,start,end)',
  }).toString()
  const events = new Map<string, ImportedItem>()
  for await (const page of pages(url, session, signal)) {
    for (const row of page) {
      const item = normalize(row, cal)
      if (!item || item.start >= window.until + 'T00:00' || item.end <= window.first + 'T00:00') continue
      const previous = events.get(item.id)
      if (previous && JSON.stringify(previous) !== JSON.stringify(item))
        throw Error('Google returned conflicting events. Try again.')
      events.set(item.id, item)
      if (events.size > 10000) throw Error('This calendar exceeds 10,000 events in the sync window.')
    }
  }
  return { ...cal, window, events: [...events.values()], synced: Date.now() }
}
