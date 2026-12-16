import { test } from 'node:test'
import assert from 'node:assert/strict'
import { feedUrl, fetchFeed } from '../dist/ics.js'
import { parseFeed } from '../dist/ics-parse.js'
import { syncWindow } from '../dist/sync.js'
import { reschedule } from '../dist/model.js'
import { writePersonal } from '../dist/store.js'
import { createHelper } from '../scripts/ics-helper.mjs'

const window = syncWindow('2026-03-20')
const event = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n')
const ics = (...items) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Work', ...items, 'END:VCALENDAR'].join('\r\n')
const parse = (...items) => parseFeed({ id: 'feed', window, text: ics(...items), name: '' })
const signal = new AbortController().signal

test('link normalization preserves signed queries and rejects insecure links and embedded credentials', () => {
  assert.equal(
    feedUrl(' webcal://Example.COM/plan?key=a%2Bb&foo=2#test '),
    'https://example.com/plan?key=a%2Bb&foo=2',
  )
  for (const bad of [
    'http://example.org',
    'https://user:pass@example.org',
    'javascript:alert(1)',
    'file:/tmp/link',
    '/calendar.ics',
    'http://127.0.0.1:48261/test',
  ]) {
    assert.throws(() => feedUrl(bad))
  }
})

test('anonymous read-only downloads are bounded and sanitize network errors', async (t) => {
  const url = 'https://example.org/private/secret.ics'
  let response = () => new Response(ics())
  t.mock.method(globalThis, 'fetch', async (address, opts) => {
    assert.equal(url, address)
    assert.equal(opts.method, 'GET')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.referrerPolicy, 'no-referrer')
    assert.equal(opts.cache, 'no-store')
    assert.equal(opts.mode, 'cors')
    return response()
  })
  assert.equal(await fetchFeed(url, signal), ics())
  response = () => new Response(null, { status: 403 })
  await assert.rejects(fetchFeed(url, signal), /publisher/)
  response = () => new Response('', { headers: { 'Content-Length': '11000000' } })
  await assert.rejects(fetchFeed(url, signal), /limit/)
  response = () => {
    throw Error(url)
  }
  await assert.rejects(
    fetchFeed(url, signal),
    (err) => !err.message.includes('secret') && err.message.includes('CORS'),
  )
})

test('folded content, dates, DURATION, escaped fields and privacy of read-only copies', async () => {
  const snapshot = parse(
    event(
      'UID:1',
      'SUMMARY:Planning\\, part',
      '  2',
      'LOCATION:A\\;B',
      'DTSTART:20260323T091500Z',
      'DURATION:PT45M',
      'DESCRIPTION:private',
      'ATTENDEE:mailto:hidden@example.org',
    ),
    event('UID:2', 'DTSTART;VALUE=DATE:20260329'),
    event('UID:3', 'DTSTART;VALUE=DATE:20260329', 'DTEND;VALUE=DATE:20260401'),
  )
  assert.equal(snapshot.name, 'Work')
  const [item, day, trip] = snapshot.events
  assert.equal(item.source, 'ics')
  assert.equal(item.title, 'Planning, part 2')
  assert.equal(item.location, 'A;B')
  assert.equal(item.startMs, Date.parse('2026-03-23T09:15:00Z'))
  assert.equal(item.endMs - item.startMs, 45 * 60000)
  assert.equal(day.start, '2026-03-29T00:00')
  assert.equal(day.end, '2026-03-30T00:00')
  assert.equal(trip.end, '2026-04-01T00:00')
  assert(!JSON.stringify(snapshot).match(/private|hidden@example/))
  assert.equal(reschedule(item, 'move', 1440), item)
  await assert.rejects(writePersonal(null, item), /Read only/)
})

test('Outlook Windows zones and IANA zones track spring DST with and without VTIMEZONE', () => {
  const custom = [
    'BEGIN:VTIMEZONE',
    'TZID:Office TZ',
    'BEGIN:STANDARD',
    'DTSTART:19701025T030000',
    'TZOFFSETFROM:+0200',
    'TZOFFSETTO:+0100',
    'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
    'END:STANDARD',
    'BEGIN:DAYLIGHT',
    'DTSTART:19700329T020000',
    'TZOFFSETFROM:+0100',
    'TZOFFSETTO:+0200',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
    'END:DAYLIGHT',
    'END:VTIMEZONE',
  ].join('\r\n')
  for (const zone of ['Office TZ', 'W. Europe Standard Time', 'Europe/Stockholm']) {
    const { events } = parse(
      custom,
      event(
        'UID:1',
        'DTSTART;TZID="' + zone + '":20260328T090000',
        'DURATION:PT1H',
        'RRULE:FREQ=DAILY;COUNT=2',
      ),
    )
    assert.deepEqual(
      events.map((e) => new Date(e.startMs).toISOString()),
      ['2026-03-28T08:00:00.000Z', '2026-03-29T07:00:00.000Z'],
    )
  }
})

test('moved, cancelled, excluded and extra instances use the correct series and stable IDs', () => {
  const items = [
    event(
      'UID:one',
      'DTSTART:20260301T090000Z',
      'DURATION:PT1H',
      'RRULE:FREQ=DAILY;COUNT=4',
      'EXDATE:20260302T090000Z',
      'RDATE:20260315T090000Z',
    ),
    event('UID:one', 'RECURRENCE-ID:20260303T090000Z', 'STATUS:CANCELLED'),
    event('UID:one', 'RECURRENCE-ID:20260304T090000Z', 'DTSTART:20260305T100000Z', 'SUMMARY:Moved'),
    event('UID:two', 'DTSTART:20260304T090000Z', 'SUMMARY:Other'),
    event('UID:three', 'DTSTART:20260306T090000Z', 'STATUS:CANCELLED'),
  ]
  const { events } = parse(...items)
  assert.equal(events.length, 4)
  assert.deepEqual(
    events.map((e) => new Date(e.startMs).getUTCDate()).sort((a, b) => a - b),
    [1, 4, 5, 15],
  )
  assert.equal(events.find((e) => e.title === 'Moved').startMs, Date.parse('2026-03-05T10:00:00Z'))
  assert.equal(new Set(events.map((e) => e.id)).size, 4)
  assert.deepEqual(parse(...items).events, events)
})

test('floating events and overlapping multi-day events stay within the rolling window', () => {
  const { events } = parse(
    event('UID:daily', 'DTSTART:20240101T090000', 'RRULE:FREQ=DAILY', 'DURATION:PT1H'),
    event('UID:long', 'DTSTART;VALUE=DATE:20250101', 'DTEND;VALUE=DATE:20260301'),
    event('UID:old', 'DTSTART;VALUE=DATE:20250101'),
  )
  assert.equal(events.length, 122)
  assert.equal(events[0].start, window.first + 'T09:00')
  assert.equal(events[120].start, '2026-06-18T09:00')
})

test('reject incomplete responses, HTML and invalid dates, allow a valid empty feed', () => {
  for (const text of [
    '<html>login</html>',
    ics().slice(0, -5),
    ics(event('UID:bad', 'DTSTART:invalid')),
    ics(event('UID:bad', 'DTSTART:20260231T080000Z')),
    ics(event('UID:bad', 'DTSTART;TZID=Unknown/Unknown:20260101T070000')),
    ics(event('UID:bad', 'DTSTART:20260323T091500Z', 'DTEND:20260323T081500Z')),
  ]) {
    assert.throws(() => parseFeed({ text, id: 'feed', window, name: '' }))
  }
  assert.deepEqual(parse().events, [])
})

test('local helper accepts only the configured calendar from the Calendar origin', async (t) => {
  const target = 'https://example.org/calendar/private.ics'
  const { server, link } = createHelper(target)
  assert.equal(feedUrl(link), link)
  assert(!link.includes('private'))
  assert.throws(() => createHelper('http://example.org/calendar.ics'))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++
    assert.equal(url.href, target)
    return new Response(ics())
  })
  const simulate = (origin, method = 'GET', path = new URL(link).pathname) =>
    new Promise((resolve) => {
      const headers = {}
      server.emit(
        'request',
        { method, url: path, headers: { origin, host: new URL(link).host } },
        {
          setHeader(k, v) {
            headers[k] = v
          },
          writeHead(status) {
            return {
              end(body) {
                resolve({ status, body, headers })
              },
            }
          },
        },
      )
    })
  const origin = 'https://riccetn.github.io'
  assert.equal((await simulate('https://unrelated.example')).status, 403)
  assert.equal((await simulate(origin, 'POST')).status, 403)
  assert.equal((await simulate(origin, 'GET', '/other')).status, 403)
  assert.equal((await simulate(origin, 'OPTIONS')).status, 204)
  assert.equal(calls, 0)
  const data = await simulate(origin)
  assert.equal(data.headers['Access-Control-Allow-Origin'], origin)
  assert.equal(data.body, ics())
  assert.equal(calls, 1)
})
