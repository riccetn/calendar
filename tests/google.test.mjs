import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  authorize,
  download,
  GoogleError,
  identity,
  listCalendars,
  normalize,
  syncWindow,
  validClientId,
} from '../dist/google.js'
import { day, reschedule } from '../dist/model.js'
import { writePersonal } from '../dist/store.js'

const cal = { id: 'work/team@example.com', name: 'Work' }
const session = { access: 'test-value', expires: Date.now() + 60000 }
const signal = new AbortController().signal
const range = syncWindow('2026-03-10')
const allDay = { id: 'day', summary: 'Two days', start: { date: '2026-03-08' }, end: { date: '2026-03-10' } }
const client = '12345-example.apps.googleusercontent.com'

test('authorization requests only identity, calendar list and read-only event access', async () => {
  assert.equal(validClientId(client), true)
  assert.equal(validClientId('12345-example.apps.googleusercontent.com.evil'), false)
  let partial = false
  const mock = {
    initTokenClient(options) {
      assert.equal(options.client_id, client)
      assert.equal(options.include_granted_scopes, false)
      assert.deepEqual(options.scope.split(' '), [
        'openid',
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        'https://www.googleapis.com/auth/calendar.events.readonly',
      ])
      return {
        requestAccessToken() {
          options.callback({
            access_token: 'access',
            scope: partial ? 'openid' : options.scope,
            expires_in: 3600,
          })
        },
      }
    },
  }
  assert.equal((await authorize(mock, client)).access, 'access')
  partial = true
  await assert.rejects(authorize(mock, client), /incomplete/)
})

test('all-day dates, cancellations, identity and read-only boundaries', async () => {
  assert.deepEqual(range, { first: '2026-02-08', until: '2026-06-09' })
  const item = normalize(allDay, cal)
  assert.equal(item.source, 'google')
  assert.equal(item.start, '2026-03-08T00:00')
  assert.equal(item.end, '2026-03-10T00:00')
  assert.notEqual(normalize(allDay, { ...cal, id: 'another' }).id, item.id)
  assert.equal(normalize({ id: 'day', status: 'cancelled' }, cal), undefined)
  assert.equal(reschedule(item, 'move', 1440), item)
  await assert.rejects(writePersonal(null, item), /Read only/)
})

test('timed events retain instants and render in the local zone', () => {
  const start = '2026-03-29T22:30:00Z'
  const item = normalize(
    { id: 'occurrence', start: { dateTime: start }, end: { dateTime: '2026-03-30T00:00:00Z' } },
    cal,
  )
  assert.equal(item.startMs, Date.parse(start))
  assert.equal(item.title, 'Busy')
  assert.equal(item.start.slice(0, 10), day(new Date(start)))
  assert.throws(() => normalize({ ...allDay, end: { date: '2026-03-01' } }, cal), /Invalid/)
  assert.throws(
    () => normalize({ id: 'x', start: { dateTime: '2026-03-29T20:00:00' }, end: {} }, cal),
    /time zone/,
  )
})

function fakeGoogle(t, reply) {
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.method, 'GET')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.cache, 'no-store')
    assert.equal(opts.headers.Authorization, 'Bearer ' + session.access)
    assert.ok(!url.href.includes(session.access))
    const result = reply(url)
    return result instanceof Response ? result : Response.json(result)
  })
}

test('account identity and full calendar list are read with pagination', async (t) => {
  fakeGoogle(t, (url) => {
    if (url.href === 'https://openidconnect.googleapis.com/v1/userinfo') return { sub: 'provider-id' }
    assert.equal(url.origin, 'https://www.googleapis.com')
    assert.equal(url.pathname, '/calendar/v3/users/me/calendarList')
    assert.equal(url.searchParams.get('minAccessRole'), 'reader')
    return url.searchParams.has('pageToken')
      ? { items: [{ id: 'one', summary: 'Team' }] }
      : { items: [], nextPageToken: 'next' }
  })
  assert.equal(await identity(session, signal), 'provider-id')
  assert.deepEqual(await listCalendars(session, signal), [{ id: 'one', name: 'Team' }])
})

test('only complete selected-calendar pages produce a bounded snapshot', async (t) => {
  fakeGoogle(t, (url) => {
    assert.equal(url.origin, 'https://www.googleapis.com')
    assert.equal(url.pathname, '/calendar/v3/calendars/work%2Fteam%40example.com/events')
    assert.equal(url.searchParams.get('singleEvents'), 'true')
    assert.equal(url.searchParams.get('showDeleted'), 'false')
    assert.equal(url.searchParams.get('timeMin'), '2026-02-06T00:00:00Z')
    if (!url.searchParams.has('pageToken')) return { items: [allDay], nextPageToken: 'next' }
    return {
      items: [
        allDay,
        { status: 'cancelled' },
        { ...allDay, id: 'outside', start: { date: range.until }, end: { date: '2026-06-10' } },
      ],
    }
  })
  const snapshot = await download(cal, range, session, signal)
  assert.equal(snapshot.events.length, 1)
  assert.equal(JSON.stringify(snapshot).includes(session.access), false)
})

test('a failed page, repeated page token or expired session stops replacement', async (t) => {
  let repeat = false
  fakeGoogle(t, (url) =>
    !repeat && url.searchParams.has('pageToken')
      ? Response.json({ error: {} }, { status: 503 })
      : { items: [allDay], nextPageToken: 'same' },
  )
  await assert.rejects(
    download(cal, range, session, signal),
    (e) => e instanceof GoogleError && e.status === 503,
  )
  repeat = true
  await assert.rejects(download(cal, range, session, signal), /page token/)
  await assert.rejects(download(cal, range, { ...session, expires: 0 }, signal), (e) => e.status === 401)
})

test('rate limits retain the provider cooldown', async (t) => {
  fakeGoogle(t, () => Response.json({ error: {} }, { status: 429, headers: { 'Retry-After': '120' } }))
  const earliest = Date.now() + 120000
  await assert.rejects(
    download(cal, range, session, signal),
    (e) => e.status === 429 && e.retryAt >= earliest,
  )
})
