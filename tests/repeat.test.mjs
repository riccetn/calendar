import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { eventsFor, reschedule } from '../dist/model.js'
import { personalEvents, repeatOptions } from '../dist/repeat.js'
import { openStore, readAll, writePersonal } from '../dist/store.js'

function series(day, pattern, until) {
  return {
    source: 'personal',
    id: 'personal-abc',
    title: 'Practice',
    start: day + 'T14:00',
    end: day + 'T15:00',
    location: '',
    notes: '',
    allDay: false,
    repeat: { pattern, until },
  }
}

const starts = (event, day, view = 'month') => personalEvents([event], day, view).map((item) => item.start)

test('every Friday at 14:00 stays on the local clock, including the final Friday', () => {
  const event = series('2026-03-06', 'weekly', '2026-03-27')
  assert.equal(repeatOptions(event.start).weekly, 'Every Friday')
  assert.deepEqual(starts(event, '2026-03-01'), [
    '2026-03-06T14:00',
    '2026-03-13T14:00',
    '2026-03-20T14:00',
    '2026-03-27T14:00',
  ])
  assert.deepEqual(starts(event, '2026-03-28', 'agenda'), [])
  assert.deepEqual(starts(event, '2026-03-22', 'week'), ['2026-03-20T14:00'])
  assert.deepEqual(starts(event, '2026-03-22', 'agenda'), ['2026-03-27T14:00'])
})

test('first Sunday of each month includes adjacent dates shown in Month and skips earlier weeks', () => {
  const event = series('2025-12-07', 'ordinal')
  assert.equal(repeatOptions(event.start).ordinal, 'Monthly on the first Sunday')
  assert.deepEqual(starts(event, '2025-11-30'), [])
  assert.deepEqual(starts(event, '2026-01-01'), ['2026-01-04T14:00', '2026-02-01T14:00'])
  assert.deepEqual(starts(event, '2026-02-01'), ['2026-02-01T14:00', '2026-03-01T14:00'])
  assert.deepEqual(starts(event, '2026-03-01'), ['2026-03-01T14:00', '2026-04-05T14:00'])
  assert.deepEqual(starts(event, '2099-01-01', 'agenda'), ['2099-01-04T14:00'])
})

test('missing dates are skipped and fifth weekdays differ from last weekdays', () => {
  assert.deepEqual(starts(series('2026-01-31', 'monthly'), '2026-02-01'), ['2026-01-31T14:00'])
  assert.deepEqual(starts(series('2026-01-31', 'monthly'), '2026-03-01'), ['2026-03-31T14:00'])
  assert.deepEqual(starts(series('2024-02-29', 'yearly'), '2025-02-01'), [])
  assert.deepEqual(starts(series('2024-02-29', 'yearly'), '2028-02-01'), ['2028-02-29T14:00'])
  assert.deepEqual(starts(series('2026-03-29', 'ordinal'), '2026-04-01'), [])
  assert.deepEqual(starts(series('2026-03-29', 'last'), '2026-04-01'), ['2026-04-26T14:00'])
})

test('overnight and all-day spans cross view boundaries even after the last start date', () => {
  const overnight = { ...series('2026-03-22', 'weekly', '2026-03-29'), end: '2026-03-23T01:00' }
  const [last] = personalEvents([overnight], '2026-03-30', 'week')
  assert.equal(last.start, '2026-03-29T14:00')
  assert.equal(last.end, '2026-03-30T01:00')
  const trip = { ...overnight, allDay: true, start: '2026-03-22T00:00', end: '2026-03-24T00:00' }
  const items = personalEvents([trip], '2026-03-30', 'week')
  assert.equal(eventsFor(items, '2026-03-30').length, 1)
  assert.equal(eventsFor(items, '2026-03-31').length, 0)
  assert.deepEqual(starts(trip, '2026-03-31', 'agenda'), [])
})

test('one stored series survives reload, independent moves, skips and edits, then deletes together', async () => {
  globalThis.indexedDB = new IDBFactory()
  let db = await openStore(assert.fail)
  const event = series('2026-05-01', 'daily', '2026-05-04')
  await writePersonal(db, event)
  const [first, second, third] = personalEvents(await readAll(db), '2026-05-01', 'agenda')
  await writePersonal(db, reschedule(first, 'move', 1440 * 20))
  await writePersonal(db, second, true)
  await writePersonal(db, { ...third, title: 'Special' })
  db.close()
  db = await openStore(assert.fail)
  const stored = await readAll(db)
  assert.equal(stored.length, 1)
  assert.equal(stored[0].start, event.start)
  assert.equal(stored[0].occurrence, undefined)
  await writePersonal(db, { ...stored[0], title: 'Updated', location: 'Park' })
  const after = await readAll(db)
  const visible = personalEvents(after, '2026-05-01', 'agenda')
  assert.deepEqual(eventsFor(visible, '2026-05-01'), [])
  assert.deepEqual(eventsFor(visible, '2026-05-02'), [])
  assert.equal(eventsFor(visible, '2026-05-03')[0].title, 'Special')
  assert.equal(eventsFor(visible, '2026-05-03')[0].location, 'Park')
  assert.equal(eventsFor(visible, '2026-05-04')[0].title, 'Updated')
  const [moved] = personalEvents(after, '2026-05-21', 'week')
  assert.equal(moved.start, '2026-05-21T14:00')
  assert.equal(moved.title, 'Updated')
  await writePersonal(db, reschedule(moved, 'end', 30))
  assert.equal(personalEvents(await readAll(db), '2026-05-21', 'week')[0].end, '2026-05-21T15:30')
  await writePersonal(db, after[0], true)
  await assert.rejects(writePersonal(db, moved), /Series changed/)
  assert.deepEqual(await readAll(db), [])
  db.close()
})
