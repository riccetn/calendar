import { test } from 'node:test'
import assert from 'node:assert/strict'
import { add, monday, changeMonth, eventsFor, layout, samples, stamp } from '../dist/model.js'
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
