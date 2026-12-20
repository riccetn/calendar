import test from 'node:test'
import assert from 'node:assert/strict'
import { mapUrls } from '../dist/maps.js'

test('skip missing locations and online meetings', () => {
  for (const label of [
    '  ',
    'Microsoft Teams Meeting',
    'Teams',
    'Zoom',
    'Google Meet',
    'Online',
    'https://example.com/join',
    'meet.google.com/abc',
  ]) {
    assert.equal(mapUrls(label, 'key'), undefined, label)
  }
})

test('encode the same place for preview, search and directions', () => {
  const place = 'Café A & B #2 + 3?'
  const urls = mapUrls('  ' + place + ' ', 'key')
  for (const [url, param] of [
    [urls.embed, 'q'],
    [urls.search, 'query'],
    [urls.directions, 'destination'],
  ]) {
    assert.equal(new URL(url).searchParams.get(param), place)
  }
  assert.equal(new URL(urls.embed).pathname, '/maps/embed/v1/place')
  assert.equal(new URL(urls.embed).searchParams.get('key'), 'key')
  assert.deepEqual(mapUrls(place, ''), { ...urls, embed: '' })
})
