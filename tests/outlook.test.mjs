import { test } from 'node:test'
import assert from 'node:assert/strict'
import { download, listCalendars, normalize, prepare } from '../dist/outlook.js'
import { validClientId } from '../dist/outlook-ui.js'
import { syncWindow } from '../dist/sync.js'
import { reschedule } from '../dist/model.js'
import { writePersonal } from '../dist/store.js'

const clientId = '11111111-2222-4333-8444-555555555555'
const session = { access: 'test-value', expires: Date.now() + 60000 }
const signal = new AbortController().signal
const range = syncWindow('2026-03-10')
const cal = { id: 'folder/a=b', name: 'Work' }
const boundary = (dateTime) => ({ dateTime, timeZone: 'UTC' })
const row = {
  id: 'instance',
  subject: 'Review',
  location: { displayName: 'Room 1' },
  start: boundary('2026-03-27T09:00:00.0000000'),
  end: boundary('2026-03-27T10:00:00.0000000'),
}

test('MSAL requests only Calendars.ReadBasic and binds silent renewal to the signed-in identity', async (t) => {
  assert(validClientId(clientId))
  assert(!validClientId('wrong'))
  const account = { homeAccountId: 'original', tenantId: 'tenant' }
  let cleared = false
  const scopes = ['Calendars.ReadBasic']
  const result = { account, scopes, accessToken: 'first', expiresOn: new Date(Date.now() + 3600000) }
  class Client {
    constructor(opts) {
      assert.equal(opts.cache.cacheLocation, 'memoryStorage')
      assert.equal(opts.auth.clientId, clientId)
      assert.equal(opts.auth.redirectUri, 'https://example.test/calendar/outlook-redirect.html')
    }
    async initialize() {}
    async loginPopup(opts) {
      assert.deepEqual(opts.scopes, scopes)
      return result
    }
    async acquireTokenSilent(opts) {
      assert.deepEqual(opts.scopes, scopes)
      assert.equal(opts.account, account)
      return { ...result, accessToken: 'second' }
    }
    async clearCache() {
      cleared = true
    }
  }
  globalThis.window = { msal: { PublicClientApplication: Client } }
  globalThis.location = { href: 'https://example.test/calendar/?view=week' }
  t.after(() => {
    delete globalThis.window
    delete globalThis.location
  })
  const login = await prepare(clientId)
  const active = await login()
  assert.equal(active.access, 'first')
  await active.renew()
  assert.equal(active.access, 'second')
  result.account = { ...account, tenantId: 'different' }
  await assert.rejects(active.renew(), (e) => e.status === 401)
  active.dispose()
  assert.equal(active.access, '')
  assert(cleared)
})

test('Outlook occurrences retain instants and opaque calendar-specific identities', async () => {
  const item = normalize(row, cal)
  assert.equal(item.source, 'outlook')
  assert.equal(item.startMs, Date.parse('2026-03-27T09:00:00Z'))
  assert.equal(item.location, 'Room 1')
  assert.notEqual(normalize(row, { ...cal, id: 'another' }).id, item.id)
  assert.equal(normalize({ ...row, subject: null }, cal).title, 'Busy')
  assert.equal(normalize({ isCancelled: true }, cal), undefined)
  assert.equal(reschedule(item, 'move', 1440), item)
  await assert.rejects(writePersonal(null, item), /Read only/)
  assert.throws(() => normalize({ ...row, end: boundary('invalid') }, cal), /Invalid/)
})

test('all-day dates survive a European spring clock change and UTC midnight responses', () => {
  const trip = {
    ...row,
    isAllDay: true,
    originalStartTimeZone: 'W. Europe Standard Time',
    start: boundary('2026-03-28T23:00:00.0000000'),
    end: boundary('2026-03-30T22:00:00.0000000'),
  }
  const item = normalize(trip, cal)
  assert.equal(item.start, '2026-03-29T00:00')
  assert.equal(item.end, '2026-03-31T00:00')
  const floating = normalize(
    { ...trip, start: boundary('2026-03-29T00:00:00Z'), end: boundary('2026-03-31T00:00:00Z') },
    cal,
  )
  assert.deepEqual(floating, item)
})

function graph(t, reply) {
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.origin, 'https://graph.microsoft.com')
    assert.equal(opts.method, 'GET')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.cache, 'no-store')
    assert.equal(opts.headers.Authorization, 'Bearer ' + session.access)
    assert.match(opts.headers.Prefer, /outlook.timezone="UTC"/)
    assert.match(opts.headers.Prefer, /ImmutableId/)
    assert(!url.href.includes(session.access))
    const result = reply(url)
    return result instanceof Response ? result : Response.json(result)
  })
}

test('calendar selection follows Graph next links after empty pages', async (t) => {
  graph(t, (url) => {
    assert.equal(url.pathname, '/v1.0/me/calendars')
    return url.searchParams.has('$skiptoken')
      ? { value: [cal] }
      : { value: [], '@odata.nextLink': url.origin + url.pathname + '?$skiptoken=second' }
  })
  assert.deepEqual(await listCalendars(session, signal), [cal])
})

test('calendarView imports just the range and de-duplicates complete pages', async (t) => {
  graph(t, (url) => {
    assert.equal(url.pathname, '/v1.0/me/calendars/folder%2Fa%3Db/calendarView')
    if (url.searchParams.has('$skiptoken'))
      return {
        value: [
          row,
          { isCancelled: true },
          {
            ...row,
            id: 'outside',
            start: boundary('2027-01-01T10:00:00Z'),
            end: boundary('2027-01-01T11:00:00Z'),
          },
        ],
      }
    assert.equal(url.searchParams.get('startDateTime'), '2026-02-06T00:00:00Z')
    assert.equal(url.searchParams.get('endDateTime'), '2026-06-11T00:00:00Z')
    assert.doesNotMatch(url.searchParams.get('$select'), /body|attendees|attachments/)
    return { value: [row], '@odata.nextLink': url.origin + url.pathname + '?$skiptoken=second' }
  })
  const snapshot = await download(cal, range, session, signal)
  assert.equal(snapshot.events.length, 1)
  assert.equal(JSON.stringify(snapshot).includes(session.access), false)
})

test('foreign, unrelated and looping page links never receive credentials', async (t) => {
  let next,
    requests = 0
  graph(t, (url) => {
    requests++
    return { value: [row], '@odata.nextLink': next ?? url.href }
  })
  for (next of [
    'https://example.org/v1.0/me/calendars',
    'https://graph.microsoft.com/v1.0/me/messages',
    undefined,
  ]) {
    await assert.rejects(download(cal, range, session, signal), /continuation/)
  }
  assert.equal(requests, 3)
})

test('one silent renewal on 401 and no partial replacement on a throttled page', async (t) => {
  let calls = 0,
    renewals = 0
  graph(t, (url) => {
    if (++calls === 1) return new Response(null, { status: 401 })
    return url.searchParams.has('$skiptoken')
      ? new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
      : { value: [row], '@odata.nextLink': url.origin + url.pathname + '?$skiptoken=second' }
  })
  const retry = Date.now() + 120000
  await assert.rejects(
    download(cal, range, { ...session, renew: async () => renewals++ }, signal),
    (e) => e.status === 429 && e.retryAt >= retry,
  )
  assert.equal(renewals, 1)
  assert.equal(calls, 3)
})
