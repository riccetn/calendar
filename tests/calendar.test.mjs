import { test } from 'node:test'
import assert from 'node:assert/strict'
import { add, monday, changeMonth, eventsFor, layout, samples, stamp, isoWeek, clock, timeLabel, reschedule } from '../dist/model.js'
import { writePersonal } from '../dist/store.js'

const anchor = '2026-06-10'
const items = samples(anchor)

test('calendar arithmetic handles month ends, leap days and year changes', () => {
  assert.equal(monday('2026-01-01'), '2025-12-29')
  assert.equal(changeMonth('2024-01-31', 1), '2024-02-29')
  assert.equal(add('2026-03-08', 1), '2026-03-09')
  assert.equal(stamp('2026-12-31', 1470), '2027-01-01T00:30')
})

test('seed data has unique identities and all three sources', () => {
  assert.equal(new Set(items.map(item => item.id)).size, items.length)
  assert.deepEqual(eventsFor(items, anchor).map(item => item.source), ['personal','outlook','google','personal'])
})

test('all-day spans exclude the following midnight', () => {
  const trip = items.find(item => item.start === '2026-06-13T00:00')
  assert.equal(eventsFor([trip], '2026-06-13').length, 1)
  assert.equal(eventsFor([trip], '2026-06-14').length, 1)
  assert.equal(eventsFor([trip], '2026-06-15').length, 0)
})

test('overlapping appointments share columns and adjacent ones reclaim the space', () => {
  const group = [[60,180],[100,130],[130,150],[180,200]].map(([a,b]) =>
    ({start:stamp(anchor,a), end:stamp(anchor,b)}))
  assert.deepEqual(layout(group,anchor).map(s => [s.column,s.count]), [[0,2],[1,2],[1,2],[0,1]])
})

test('personal writes reject provider records and forged source labels before opening a transaction', async () => {
  const locked = items.find(e => e.source === 'google')
  await assert.rejects(writePersonal(null,locked,true), /Read only/)
  await assert.rejects(writePersonal(null,{...locked,source:'personal'}), /Read only/)
})

test('ISO weeks use Thursday’s year at both ends of December', () => {
  for (const [d,year,week] of [
    ['2019-12-30','2020',1], ['2021-01-03','2020',53], ['2021-01-04','2021',1],
    ['2026-03-30','2026',14], ['2026-12-31','2026',53], ['2027-01-01','2026',53],
    ['2027-01-04','2027',1]
  ]) assert.deepEqual(isoWeek(d),{year,week})
})

test('times always include two-digit hours and minutes', () => {
  assert.equal(clock(stamp(anchor)), '00:00')
  assert.equal(clock(stamp(anchor, 9*60+5)), '09:05')
  assert.equal(timeLabel({start:stamp(anchor,720),end:stamp(anchor,1380)}),'12:00 – 23:00')
})

test('moving an event across midnight keeps its duration and original record', () => {
  const item = {source:'personal',start:'2026-03-28T00:15',end:'2026-03-28T01:00'}
  const moved = reschedule(item,'move',-30)
  assert.equal(moved.start,'2026-03-27T23:45')
  assert.equal(moved.end,'2026-03-28T00:30')
  assert.equal(reschedule(item,'move',2880).start,'2026-03-30T00:15')
  assert.equal(item.start,'2026-03-28T00:15')
})

test('resizing never inverts endpoints or alters a locked item', () => {
  const item={source:'personal',start:'2026-05-01T10:00',end:'2026-05-01T11:00'}
  assert.equal(reschedule(item,'start',15).start,'2026-05-01T10:15')
  assert.equal(reschedule(item,'end',30).end,'2026-05-01T11:30')
  assert.equal(reschedule(item,'end',-60),item)
  assert.equal(reschedule(item,'start',75),item)
  for(const source of ['google','outlook']) {
    const locked={...item,source}
    for (const mode of ['start','move','end']) assert.equal(reschedule(locked,mode,15),locked)
  }
})

test('all-day changes respect whole days and the exclusive end date', () => {
  const item={source:'personal',allDay:true,start:'2026-12-31T00:00',end:'2027-01-01T00:00'}
  assert.equal(reschedule(item,'end',1440).end,'2027-01-02T00:00')
  assert.equal(reschedule(item,'move',-1440).start,'2026-12-30T00:00')
  assert.equal(reschedule(item,'move',15),item)
})
