import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { authorize, listCalendars, normalize } from '../dist/google.js'
import { googleFields, isPersonalCopy, saveGoogle, syncPersonal } from '../dist/google-write.js'
import { editable, reschedule } from '../dist/model.js'
import { googleScopes, googleWriteScopes } from '../dist/server-contract.js'
import {
  commitPersonalSync,
  openStore,
  personalOwner,
  readAll,
  readConnection,
  replaceConnection,
  writePersonal,
} from '../dist/store.js'

const signal = new AbortController().signal
const owner = '1234567890abcdef1234567890abcdef'
const cal = { id: 'my/calendar@example.org', name: 'Home', writable: true }
const session = { access: 'my-token', subject: 'verified', googleWrite: true, expires: Date.now() + 60000 }
const account = {
  subject: session.subject,
  googleWrite: true,
  calendars: [cal],
  personal: { calendarId: cal.id, owner },
}
const lunch = {
  id: 'personal-abc',
  source: 'personal',
  title: 'Lunch',
  location: 'Park',
  notes: 'Bring snacks',
  allDay: false,
  start: '2026-03-08T12:00',
  end: '2026-03-08T13:00',
}
const trip = {
  ...lunch,
  id: 'personal-trip',
  start: '2026-07-26T00:00',
  end: '2026-07-29T00:00',
  allDay: true,
}
const row = {
  id: 'event/1',
  etag: '"3"',
  summary: 'Trip',
  organizer: { self: true },
  start: { date: '2026-07-26' },
  end: { date: '2026-07-29' },
}

test('editing requires explicit event consent and an owner or writer calendar', async (t) => {
  let scope = googleScopes.join(' ')
  const auth = {
    initTokenClient(options) {
      assert.deepEqual(options.scope.split(' '), googleWriteScopes)
      assert.equal(options.include_granted_scopes, false)
      return {
        requestAccessToken: () => options.callback({ scope, access_token: 'token', expires_in: 3600 }),
      }
    },
  }
  const connect = () => authorize(auth, '123.apps.googleusercontent.com', true)
  await assert.rejects(connect(), /incomplete/)
  scope = googleWriteScopes.join(' ')
  const active = await connect()
  assert.ok(active.googleWrite)
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(url.searchParams.get('fields'), /accessRole/)
    return Response.json({
      items: ['owner', 'writer', 'reader', 'freeBusyReader'].map((id) => ({ id, accessRole: id })),
    })
  })
  const calendars = await listCalendars(active, signal)
  assert.deepEqual(
    calendars.filter((c) => c.writable).map((c) => c.id),
    ['owner', 'writer'],
  )
  assert.ok((await listCalendars({ ...active, googleWrite: false }, signal)).every((c) => !c.writable))
})

test('timed events retain device time and repeating dates use inclusive bounds and exclusions', () => {
  const { start, end, recurrence } = googleFields({
    ...lunch,
    repeat: { pattern: 'weekly', until: '2026-03-29', exceptions: { '2026-03-15': null } },
  })
  const compact = (value) => new Date(value).toISOString().replace(/[-:]|\.000/g, '')
  assert.equal(start.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone)
  assert.equal(start.dateTime, new Date(lunch.start).toISOString())
  assert.equal(end.dateTime, new Date(lunch.end).toISOString())
  assert.deepEqual(recurrence, [
    'RRULE:FREQ=WEEKLY;UNTIL=' + compact('2026-03-29T12:00'),
    'EXDATE:' + compact('2026-03-15T12:00'),
  ])
  const allDay = googleFields({
    ...trip,
    repeat: { pattern: 'last', until: '2026-12-27', exceptions: { '2026-08-30': null } },
  })
  assert.deepEqual(allDay.start, row.start)
  assert.deepEqual(allDay.end, row.end)
  assert.deepEqual(allDay.recurrence, [
    'RRULE:FREQ=MONTHLY;BYDAY=-1SU;UNTIL=20261227',
    'EXDATE;VALUE=DATE:20260830',
  ])
  assert.deepEqual(googleFields({ ...trip, repeat: { pattern: 'ordinal' } }).recurrence, [
    'RRULE:FREQ=MONTHLY;BYDAY=4SU',
  ])
  assert.deepEqual(googleFields(trip, lunch).start, { date: '2026-07-26', dateTime: null, timeZone: null })
  assert.equal(googleFields(lunch, trip).end.date, null)
})

test('Google creates, edits and deletes use the selected calendar, version and minimal payload', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.origin, 'https://www.googleapis.com')
    assert.equal(opts.headers.Authorization, 'Bearer ' + session.access)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.cache, 'no-store')
    assert.ok(!url.href.includes(session.access))
    requests.push({
      path: url.pathname,
      method: opts.method,
      body: opts.body && JSON.parse(opts.body),
      etag: opts.headers['If-Match'],
    })
    return opts.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : Response.json({ id: 'edited', etag: 'new' })
  })
  const original = normalize({ ...row, description: 'Notes', recurringEventId: 'series' }, cal)
  const write = (...args) => saveGoogle(account, session, signal, cal.id, ...args)
  await write({ ...lunch, id: '1234567890' })
  await write({ ...original, title: 'Holiday', notes: '' }, original)
  await write(reschedule(original, 'move', 1440), original)
  await write(original, original, true)
  const path = '/calendar/v3/calendars/my%2Fcalendar%40example.org/events'
  assert.equal(requests[0].path, path)
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].body.description, lunch.notes)
  assert.equal(requests[0].body.source, undefined)
  assert.equal(requests[0].body.id, '1234567890')
  assert.deepEqual(requests[1].body, { summary: 'Holiday', description: '' })
  assert.deepEqual(requests[2].body, { start: { date: '2026-07-27' }, end: { date: '2026-07-30' } })
  assert.deepEqual(
    requests.slice(1).map((r) => r.method),
    ['PATCH', 'PATCH', 'DELETE'],
  )
  for (const r of requests.slice(1)) {
    assert.equal(r.path, path + '/event%2F1')
    assert.equal(r.etag, row.etag)
  }
})

test('edits fail closed for invitations, locked events, other accounts, stale revisions and read-only calendars', async (t) => {
  const call = t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 412 }))
  for (const extra of [
    { locked: true },
    { organizer: { self: false } },
    { attendees: [{}] },
    { attendeesOmitted: true },
    { eventType: 'birthday' },
    { etag: undefined },
  ]) {
    const item = normalize({ ...row, ...extra }, cal)
    assert.equal(editable(item), false)
    await assert.rejects(saveGoogle(account, session, signal, cal.id, item, item), /read only/)
  }
  for (const active of [
    { ...session, subject: 'different' },
    { ...session, googleWrite: false },
  ])
    await assert.rejects(syncPersonal(account, active, signal, [lunch]), /Reconnect/)
  await assert.rejects(
    syncPersonal({ ...account, calendars: [{ ...cal, writable: false }] }, session, signal, [trip]),
    /Reconnect/,
  )
  await syncPersonal({ ...account, personal: undefined }, session, signal, [trip])
  assert.equal(call.mock.callCount(), 0)
  const item = normalize(row, cal)
  await assert.rejects(
    saveGoogle(account, session, signal, cal.id, { ...item, title: 'new' }, item),
    (e) => e.status === 412,
  )
  assert.equal(call.mock.callCount(), 1)
})

function fakeCalendar(t) {
  const events = new Map()
  const writes = []
  let loseReply = false
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (opts.method === 'GET') {
      assert.equal(url.searchParams.get('singleEvents'), 'false')
      assert.equal(url.searchParams.get('showDeleted'), 'true')
      assert.equal(url.searchParams.has('privateExtendedProperty'), false)
      assert.ok(!url.searchParams.has('timeMin'))
      assert.ok(!url.searchParams.has('timeMax'))
      return Response.json(
        url.searchParams.has('pageToken')
          ? { items: [...events.values()], nextSyncToken: 'next' }
          : { items: [], nextPageToken: 'two' },
      )
    }
    const body = opts.body && JSON.parse(opts.body)
    const id = opts.method === 'POST' ? body.id : decodeURIComponent(url.pathname.split('/').at(-1))
    writes.push(opts.method)
    if (opts.method === 'POST') {
      assert.match(id, /^[a-v0-9]{5,1024}$/)
      assert.ok(!events.has(id))
    } else {
      assert.ok(events.has(id))
      assert.equal(opts.headers['If-Match'], events.get(id).etag)
    }
    if (opts.method === 'DELETE') {
      events.delete(id)
      return new Response(null, { status: 204 })
    }
    events.set(id, { ...events.get(id), ...body, etag: String(writes.length) })
    if (loseReply) {
      loseReply = false
      throw new TypeError('connection dropped')
    }
    return Response.json({ id, etag: events.get(id).etag })
  })
  const saved = structuredClone(account)
  async function reconcile(items, resolution) {
    const result = await syncPersonal(saved, session, signal, items, resolution)
    saved.personal.state = result.state
    if (result.issue) throw result.issue
    return result
  }
  return {
    events,
    writes,
    reconcile,
    saved,
    dropReply: () => {
      loseReply = true
    },
  }
}

test('Personal backfill, retry after a lost response, edit and deletion use only this browser’s copies', async (t) => {
  globalThis.indexedDB = new IDBFactory()
  const db = await openStore(assert.fail)
  t.after(() => db.close())
  const [a, b] = await Promise.all([personalOwner(db), personalOwner(db)])
  assert.equal(a, b)
  assert.match(a, /^[a-f0-9]{32}$/)
  const { events, writes, dropReply, reconcile } = fakeCalendar(t)
  const run = async () => reconcile(await readAll(db))
  events.set(row.id, { ...row, attendees: [{}] })
  events.set('foreign', {
    id: 'foreign',
    extendedProperties: { private: { calendarOwner: owner, calendarKey: lunch.id } },
  })
  await writePersonal(db, lunch)
  dropReply()
  await assert.rejects(run(), /connection dropped/)
  await run()
  assert.deepEqual(writes, ['POST'])
  const saved = [...events.values()].find((e) => e.summary === lunch.title)
  assert.equal(saved.extendedProperties.private.calendarKey, lunch.id)
  assert.equal(saved.location, lunch.location)
  assert.equal(isPersonalCopy(account, normalize(saved, cal)), true)
  assert.equal(isPersonalCopy(account, normalize({ ...row, recurringEventId: saved.id }, cal)), true)
  assert.equal(isPersonalCopy(account, normalize(saved, { ...cal, id: 'another' })), false)
  await writePersonal(db, { ...lunch, title: 'Dinner', notes: '' })
  await run()
  assert.equal(events.get(saved.id).summary, 'Dinner')
  assert.equal(events.get(saved.id).description, '')
  await writePersonal(db, lunch, true)
  await run()
  assert.deepEqual(writes, ['POST', 'PATCH', 'DELETE'])
  assert.deepEqual([...events.keys()], [row.id, 'foreign'])
})

test('an edited occurrence is linked by original date and removed when skipped or reset', async (t) => {
  const { events, writes, reconcile } = fakeCalendar(t)
  const key = '2026-08-02'
  const run = (change) =>
    reconcile([{ ...trip, repeat: { pattern: 'weekly', exceptions: { [key]: change } } }])
  await run({ title: 'Away', start: '2026-09-10T00:00', end: '2026-09-11T00:00', allDay: true })
  const [series, exception] = [...events.values()]
  assert.deepEqual(series.recurrence, ['RRULE:FREQ=WEEKLY', 'EXDATE;VALUE=DATE:20260802'])
  assert.deepEqual(exception.start, { date: '2026-09-10' })
  assert.equal(exception.recurrence, undefined)
  await run({ title: 'Away again' })
  assert.equal(events.get(exception.id).summary, 'Away again')
  assert.deepEqual(events.get(exception.id).start, { date: key })
  await run(null)
  assert.equal(events.size, 1)
  assert.equal(writes.at(-1), 'DELETE')
  await reconcile([trip])
  assert.deepEqual(events.get(series.id).recurrence, [])
})

test('incomplete Google metadata listing cannot trigger inserts or deletes', async (t) => {
  const call = t.mock.method(globalThis, 'fetch', async (url) =>
    url.searchParams.has('pageToken')
      ? Response.json({}, { status: 503 })
      : Response.json({
          items: [
            {
              id: owner + 'abcd',
              etag: '1',
              extendedProperties: { private: { calendarOwner: owner, calendarKey: trip.id } },
            },
          ],
          nextPageToken: 'next',
        }),
  )
  await assert.rejects(syncPersonal(account, session, signal, [lunch]), (e) => e.status === 503)
  assert.deepEqual(
    call.mock.calls.map((c) => c.arguments[1].method),
    ['GET', 'GET'],
  )
})

test('a bad date leaves other Personal changes syncable and a copy with guests stays untouched', async (t) => {
  const { events, writes, reconcile } = fakeCalendar(t)
  await assert.rejects(reconcile([{ ...trip, allDay: false, start: 'invalid' }, lunch]), /Lunch.*time zone/)
  assert.deepEqual(writes, ['POST'])
  const [copy] = events.values()
  copy.attendees = [{}]
  await assert.rejects(reconcile([{ ...lunch, notes: 'New note' }]), /guests/)
  await assert.rejects(reconcile([]), /guests/)
  assert.equal(copy.description, lunch.notes)
  assert.deepEqual(writes, ['POST'])
})

test('Google edits to a Personal event update the original local ID once, without an echo or resurrection', async (t) => {
  const { events, writes, reconcile } = fakeCalendar(t)
  await reconcile([lunch])
  const [copy] = events.values()
  Object.assign(copy, {
    etag: 'new',
    summary: 'Moved',
    location: 'Train',
    description: 'Changed notes',
    start: row.start,
    end: row.end,
  })
  const next = await reconcile([lunch])
  assert.equal(next.items.length, 1)
  const [item] = next.items
  assert.equal(item.id, lunch.id)
  assert.equal(item.title, 'Moved')
  assert.equal(item.notes, 'Changed notes')
  assert.equal(item.location, 'Train')
  assert.equal(item.start, trip.start)
  assert.equal(item.end, trip.end)
  assert.equal(item.allDay, true)
  await reconcile(next.items)
  events.set(copy.id, { id: copy.id, status: 'cancelled' })
  assert.deepEqual((await reconcile(next.items)).items, [])
  assert.deepEqual((await reconcile([])).items, [])
  assert.deepEqual(writes, ['POST'])
})

test('restoring a deleted Google copy restores the original Personal record', async (t) => {
  const { events, writes, reconcile } = fakeCalendar(t)
  await reconcile([lunch])
  const [copy] = events.values()
  events.set(copy.id, { id: copy.id, status: 'cancelled' })
  assert.deepEqual((await reconcile([lunch])).items, [])
  events.set(copy.id, { ...copy, etag: 'restored' })
  const restored = await reconcile([])
  assert.equal(restored.items.length, 1)
  assert.equal(restored.items[0].id, lunch.id)
  assert.equal(restored.items[0].title, lunch.title)
  assert.deepEqual(writes, ['POST'])
})

test('a permission downgrade or a change of organizer cannot trigger edits or deletion', async (t) => {
  const { events, writes, reconcile, saved } = fakeCalendar(t)
  events.set(row.id, row)
  const initial = await reconcile([])
  events.set(row.id, { ...row, organizer: {}, etag: 'other' })
  await assert.rejects(reconcile([]), /locked/)
  assert.deepEqual(writes, [])
  assert.ok(saved.personal.state.base.has(initial.items[0].id))
  const revoked = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ accessRole: 'reader', items: [], nextSyncToken: 'revoked' }),
  )
  await assert.rejects(reconcile(initial.items), (e) => e.status === 403)
  assert.equal(revoked.mock.calls.length, 1)
  assert.equal(saved.personal.state.token, 'next')
})

test('Google-created events become editable Personal records scoped to the selected calendar', async (t) => {
  const { events, writes, reconcile, saved } = fakeCalendar(t)
  events.set(row.id, { ...row, description: 'Itinerary' })
  for (const [id, extra] of Object.entries({
    guests: { attendees: [{}] },
    other: { organizer: { self: false } },
    complex: { recurrence: ['RRULE:FREQ=DAILY;INTERVAL=3'] },
    birthday: { eventType: 'birthday' },
  }))
    events.set(id, { ...row, id, ...extra })
  const { items } = await reconcile([])
  assert.equal(items.length, 1)
  const [item] = items
  assert.equal(item.source, 'personal')
  assert.equal(item.notes, 'Itinerary')
  assert.equal(isPersonalCopy(saved, normalize(row, cal)), true)
  assert.equal(isPersonalCopy(saved, normalize(events.get('guests'), cal)), false)
  assert.deepEqual(writes, [])
  const updated = { ...item, title: 'Weekend away' }
  await reconcile([updated])
  assert.equal(events.get(row.id).summary, updated.title)
  assert.equal(events.get(row.id).extendedProperties, undefined)
  await reconcile([])
  assert.equal(events.has(row.id), false)
  assert.deepEqual(writes, ['PATCH', 'DELETE'])
  const different = { ...account, calendars: [{ ...cal, id: 'new' }], personal: { calendarId: 'new', owner } }
  await syncPersonal(different, session, signal, items)
  assert.deepEqual(writes, ['PATCH', 'DELETE'])
})

test('independent edits merge and a conflicting choice applies only to the versions reviewed', async (t) => {
  const { events, writes, reconcile } = fakeCalendar(t)
  await reconcile([lunch])
  const [copy] = events.values()
  Object.assign(copy, { etag: 'new', summary: 'Later lunch' })
  const local = { ...lunch, location: 'Docks' }
  const combined = await reconcile([local])
  assert.deepEqual(combined.conflicts, [])
  assert.equal(combined.items[0].title, 'Later lunch')
  assert.equal(events.get(copy.id).location, 'Docks')
  assert.equal(events.get(copy.id).summary, 'Later lunch')
  const mine = { ...combined.items[0], title: 'Dinner' }
  Object.assign(events.get(copy.id), { etag: 'newer', summary: 'Brunch' })
  const review = await reconcile([mine])
  assert.equal(review.conflicts.length, 1)
  assert.equal(review.conflicts[0].remote.title, 'Brunch')
  assert.equal(review.items[0].title, 'Dinner')
  Object.assign(events.get(copy.id), { etag: 'latest', summary: 'Breakfast' })
  const refreshed = await reconcile([mine], { ...review.conflicts[0], use: 'local' })
  assert.equal(refreshed.conflicts.length, 1)
  assert.deepEqual(writes, ['POST', 'PATCH'])
  const chosen = await reconcile([mine], { ...refreshed.conflicts[0], use: 'remote' })
  assert.equal(chosen.items[0].title, 'Breakfast')
  assert.deepEqual(chosen.conflicts, [])
  events.set(copy.id, { id: copy.id, status: 'cancelled' })
  const deletion = await reconcile([mine])
  assert.equal(deletion.conflicts.length, 1)
  assert.equal(deletion.conflicts[0].remote, undefined)
  const recovered = await reconcile([mine], { ...deletion.conflicts[0], use: 'local' })
  assert.deepEqual(recovered.conflicts, [])
  assert.deepEqual(writes, ['POST', 'PATCH', 'POST'])
})

test('Google repeat changes, moved and cancelled instances round trip without duplicating exceptions', async (t) => {
  const { events, writes, reconcile } = fakeCalendar(t)
  events.set(row.id, { ...row, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=SU;COUNT=4'] })
  const initial = await reconcile([])
  const [series] = initial.items
  assert.equal(series.repeat.until, '2026-08-16')
  events.set('changed', {
    ...row,
    id: 'changed',
    summary: 'Moved',
    recurringEventId: row.id,
    originalStartTime: { date: '2026-08-02' },
    start: { date: '2026-08-04' },
    end: { date: '2026-08-07' },
  })
  events.set('skipped', {
    id: 'skipped',
    status: 'cancelled',
    recurringEventId: row.id,
    originalStartTime: { date: '2026-08-09' },
  })
  const result = await reconcile([series])
  const [updated] = result.items
  assert.equal(updated.repeat.exceptions['2026-08-02'].start, '2026-08-04T00:00')
  assert.equal(updated.repeat.exceptions['2026-08-09'], null)
  const edited = structuredClone(updated)
  edited.repeat.exceptions['2026-08-02'].title = 'Moved again'
  await reconcile([edited])
  assert.equal(events.get('changed').summary, 'Moved again')
  assert.deepEqual(writes, ['PATCH'])
  events.set(row.id, { ...row, etag: 'changed', recurrence: ['RRULE:FREQ=DAILY'] })
  const daily = await reconcile([edited])
  assert.equal(daily.items[0].repeat.pattern, 'daily')
  assert.deepEqual(writes, ['PATCH'])
})

test('incremental pages preserve unchanged events, include cancellations and handle expired cursors safely', async (t) => {
  const saved = structuredClone(account)
  const unchanged = { ...row, id: 'other' }
  const replies = [
    [null, null, { items: [row, unchanged], nextSyncToken: 'a' }],
    ['a', null, { items: [], nextPageToken: 'two' }],
    ['a', 'two', { items: [{ ...row, summary: 'Changed', etag: 'next' }], nextSyncToken: 'b' }],
    ['b', null, { items: [{ id: row.id, status: 'cancelled' }], nextSyncToken: 'c' }],
    ['c', null, new Response(null, { status: 410 })],
    [null, null, { items: [unchanged], nextSyncToken: 'd' }],
    ['d', null, { items: [{ id: 'other', status: 'cancelled' }] }],
  ]
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const [token, page, reply] = replies.shift()
    assert.equal(opts.method, 'GET')
    assert.equal(url.searchParams.get('syncToken'), token)
    assert.equal(url.searchParams.get('pageToken'), page)
    return reply instanceof Response ? reply : Response.json(reply)
  })
  let items = []
  async function run() {
    const result = await syncPersonal(saved, session, signal, items)
    items = result.items
    saved.personal.state = result.state
  }
  await run()
  await run()
  assert.deepEqual(
    items.map((i) => i.title),
    ['Changed', 'Trip'],
  )
  await run()
  assert.equal(items.length, 1)
  await run()
  assert.equal(items.length, 1)
  await assert.rejects(run(), /finish/)
  assert.equal(items.length, 1)
  assert.equal(saved.personal.state.token, 'd')
  assert.equal(replies.length, 0)
})

test('a late response cannot overwrite a local save, restore a disconnected account or advance the cursor', async (t) => {
  globalThis.indexedDB = new IDBFactory()
  const db = await openStore(assert.fail)
  t.after(() => db.close())
  const before = { ...account, revision: 'initial' }
  const next = { ...before, revision: 'next', personal: { ...account.personal, state: { token: 'after' } } }
  await replaceConnection(db, 'google', undefined, before)
  await writePersonal(db, lunch)
  const expected = await readAll(db)
  const newer = { ...lunch, title: 'Edited offline' }
  await writePersonal(db, newer)
  assert.equal(await commitPersonalSync(db, before, next, expected, [], signal), false)
  assert.deepEqual(await readAll(db), [newer])
  assert.equal((await readConnection(db, 'google')).revision, 'initial')
  assert.equal(await commitPersonalSync(db, before, next, [newer], [trip], signal), true)
  assert.deepEqual(await readAll(db), [trip])
  assert.equal((await readConnection(db, 'google')).personal.state.token, 'after')
  await assert.rejects(writePersonal(db, lunch, false, newer), /changed/)
  await replaceConnection(db, 'google', next)
  assert.equal(await commitPersonalSync(db, next, before, [trip], [], signal), false)
  assert.deepEqual(await readAll(db), [trip])
  assert.equal(await readConnection(db, 'google'), undefined)
})
