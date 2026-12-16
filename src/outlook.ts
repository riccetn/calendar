import { validClientId, redirectUri } from './outlook-ui.js'
import type { AuthenticationResult, PublicClientApplication } from '@azure/msal-browser'
import { add } from './model.js'
import type { ImportedItem } from './model.js'
import { displayTime, SyncError } from './sync.js'
import type { Calendar, Session, Snapshot, WindowDates } from './sync.js'
import { windowsZones } from './windows-zones.js'

const graph = 'https://graph.microsoft.com/v1.0/me/calendars'
const scopes = ['Calendars.ReadBasic']

type Msal = { PublicClientApplication: typeof PublicClientApplication }
declare global {
  interface Window {
    msal?: Msal
  }
}

let loading: Promise<Msal> | undefined
function loadMsal(): Promise<Msal> {
  if (window.msal) return Promise.resolve(window.msal)
  if (loading) return loading
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = './msal-browser.min.js'
    const timeout = setTimeout(failed, 20000)
    function failed() {
      clearTimeout(timeout)
      script.remove()
      loading = undefined
      reject(Error('Could not load Microsoft sign-in. Check your connection and retry.'))
    }
    script.onerror = failed
    script.onload = () => {
      clearTimeout(timeout)
      if (window.msal) resolve(window.msal)
      else failed()
    }
    document.head.append(script)
  })
  return loading
}

function subject(result: AuthenticationResult) {
  const account = result.account
  if (!account?.homeAccountId || !account.tenantId) throw Error('Microsoft could not confirm the account.')
  return JSON.stringify([account.homeAccountId, account.tenantId])
}

function token(result: AuthenticationResult) {
  if (
    !result.accessToken ||
    !result.scopes.some((s) => s.toLowerCase().split('/').pop() === 'calendars.readbasic')
  ) {
    throw Error('Allow read access to basic calendar events to continue.')
  }
  return { access: result.accessToken, expires: (result.expiresOn?.getTime() ?? Date.now() + 300000) - 60000 }
}

// Prepare the application before the click so the popup opens in a user gesture.
export async function prepare(clientId: string): Promise<() => Promise<Session>> {
  if (!validClientId(clientId)) throw Error('Enter the Microsoft application ID.')
  const msal = await loadMsal()
  const app = new msal.PublicClientApplication({
    auth: { clientId, authority: 'https://login.microsoftonline.com/common', redirectUri: redirectUri() },
    cache: { cacheLocation: 'memoryStorage' },
  })
  await app.initialize()
  return async () => {
    const result = await app.loginPopup({ scopes, prompt: 'select_account' }).catch(() => {
      throw Error(
        'Microsoft sign-in did not finish. Check popup access, the SPA redirect URI and your organization’s consent policy.',
      )
    })
    const account = result.account
    const id = subject(result)
    const session: Session = {
      ...token(result),
      subject: id,
      async renew() {
        try {
          const updated = await app.acquireTokenSilent({ scopes, account, forceRefresh: true })
          if (subject(updated) !== id) throw Error('Microsoft account changed.')
          Object.assign(session, token(updated))
        } catch {
          throw new SyncError('Reconnect Outlook to refresh your calendars.', 401)
        }
      },
      dispose() {
        session.access = ''
        session.expires = 0
        void app.clearCache().catch(() => {})
      },
    }
    return session
  }
}

export async function identity(session: Session) {
  if (!session.subject) throw Error('Microsoft could not confirm the account.')
  return session.subject
}

async function get(url: URL, session: Session, signal: AbortSignal) {
  const request = () =>
    fetch(url, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      headers: {
        Authorization: 'Bearer ' + session.access,
        Prefer: 'outlook.timezone="UTC", IdType="ImmutableId"',
      },
    })
  signal.throwIfAborted()
  const expired = session.expires <= Date.now()
  if (expired) {
    if (!session.renew) throw new SyncError('Reconnect Outlook to refresh your calendars.', 401)
    await session.renew()
  }
  let response = await request()
  if (response.status === 401 && !expired && session.renew) {
    await session.renew()
    response = await request()
  }
  if (response.ok) return response.json()
  const status = response.status
  if (status === 401) throw new SyncError('Reconnect Outlook to refresh your calendars.', 401)
  if (status === 403 || status === 404)
    throw new SyncError('Check mailbox access and the Calendars.ReadBasic permission.', status)
  if (status === 429 || status === 503) {
    const retry = response.headers.get('Retry-After')
    const at = retry && isNaN(Number(retry)) ? Date.parse(retry) : Date.now() + Number(retry) * 1000
    throw new SyncError('Outlook is busy. Try again later.', status, Math.max(at || 0, Date.now() + 60000))
  }
  throw new SyncError('Could not read Outlook. Check your Microsoft mailbox and try again.', status)
}

async function* pages(initial: URL, session: Session, signal: AbortSignal) {
  const seen = new Set<string>()
  let url = initial
  while (true) {
    // Continuation URLs carry opaque paging state. Never forward a bearer
    // token outside the requested Graph collection.
    if (
      url.origin !== initial.origin ||
      url.username ||
      url.password ||
      url.hash ||
      decodeURIComponent(url.pathname) !== decodeURIComponent(initial.pathname) ||
      seen.has(url.href)
    ) {
      throw Error('Outlook returned an invalid continuation link.')
    }
    seen.add(url.href)
    const page = await get(url, session, signal)
    if (!Array.isArray(page?.value)) throw Error('Outlook returned an incomplete calendar page.')
    yield page.value
    const next = page['@odata.nextLink']
    if (next == null) return
    if (typeof next !== 'string') throw Error('Invalid Outlook page link.')
    url = new URL(next)
  }
}

export async function listCalendars(session: Session, signal: AbortSignal) {
  const url = new URL(graph)
  url.searchParams.set('$select', 'id,name')
  const calendars = new Map<string, Calendar>()
  for await (const rows of pages(url, session, signal)) {
    for (const row of rows) {
      if (typeof row?.id !== 'string' || !row.id || row.id === '.' || row.id === '..')
        throw Error('Invalid Outlook calendar.')
      calendars.set(row.id, { id: row.id, name: String(row.name || 'Outlook') })
    }
  }
  return [...calendars.values()]
}

export type Boundary = { dateTime: string; timeZone: string }
export interface OutlookEvent {
  id: string
  subject?: string
  location?: { displayName?: string }
  start: Boundary
  end: Boundary
  isCancelled?: boolean
  isAllDay?: boolean
  originalStartTimeZone?: string
}

function instant(value: Boundary) {
  const text = value?.dateTime
  if (typeof text !== 'string') throw Error('Missing Outlook event time.')
  const offset = /(?:Z|[+-]\d\d:\d\d)$/i.test(text)
  if (!offset && value.timeZone !== 'UTC') throw Error('Expected Outlook event times in UTC.')
  const ms = Date.parse(text.replace(/(\.\d{3})\d+/, '$1') + (offset ? '' : 'Z'))
  if (!Number.isFinite(ms)) throw Error('Invalid Outlook event time.')
  return ms
}

function midnight(ms: number, original?: string) {
  // Some mailboxes return floating midnight dates even with UTC requested.
  if (ms % 86400000 === 0) return new Date(ms).toISOString().slice(0, 10) + 'T00:00'
  if (!original) throw Error('Missing Outlook all-day time zone.')
  const timeZone = windowsZones[original] ?? original
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(ms)
  const fields = Object.fromEntries(parts.map((p) => [p.type, p.value]))
  if (fields.hour !== '00' || fields.minute !== '00') throw Error('Unrecognized Outlook all-day time zone.')
  return fields.year + '-' + fields.month + '-' + fields.day + 'T00:00'
}

export function normalize(row: OutlookEvent, cal: Calendar): ImportedItem | undefined {
  if (row?.isCancelled) return
  if (typeof row?.id !== 'string' || !row.id) throw Error('Missing Outlook event ID.')
  const startMs = instant(row.start),
    endMs = instant(row.end)
  if (endMs < startMs) throw Error('Invalid Outlook event duration.')
  const base = {
    source: 'outlook' as const,
    id: JSON.stringify(['outlook', cal.id, row.id]),
    calendarId: cal.id,
    calendarName: cal.name,
    title: row.subject?.trim() || 'Busy',
    location: row.location?.displayName || '',
    notes: '',
  }
  if (row.isAllDay) {
    const start = midnight(startMs, row.originalStartTimeZone)
    const end = midnight(endMs, row.originalStartTimeZone)
    if (start >= end) throw Error('Invalid all-day Outlook event.')
    return { ...base, start, end, allDay: true }
  }
  return displayTime({ ...base, allDay: false, startMs, endMs, start: '', end: '' })
}

export async function download(
  cal: Calendar,
  window: WindowDates,
  session: Session,
  signal: AbortSignal,
): Promise<Snapshot> {
  const url = new URL(graph + '/' + encodeURIComponent(cal.id) + '/calendarView')
  url.search = new URLSearchParams({
    startDateTime: add(window.first, -2) + 'T00:00:00Z',
    endDateTime: add(window.until, 2) + 'T00:00:00Z',
    $top: '1000',
    $select: 'id,subject,start,end,location,isAllDay,isCancelled,originalStartTimeZone',
  }).toString()
  const events = new Map<string, ImportedItem>()
  for await (const rows of pages(url, session, signal)) {
    for (const row of rows) {
      const item = normalize(row, cal)
      if (!item || item.start >= window.until + 'T00:00' || item.end <= window.first + 'T00:00') continue
      const prior = events.get(item.id)
      if (prior && JSON.stringify(prior) !== JSON.stringify(item))
        throw Error('Outlook returned conflicting events. Try again.')
      events.set(item.id, item)
      if (events.size > 10000) throw Error('This calendar exceeds 10,000 events in the sync window.')
    }
  }
  return { id: cal.id, name: cal.name, window, events: [...events.values()], synced: Date.now() }
}
