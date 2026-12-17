import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { openStore, readAll, readConnection, readFeeds, writePersonal } from '../dist/store.js'

const legacyName = 'riccetn-calendar-demo'
const personal = { id: 'personal-123', source: 'personal', title: 'Lunch' }
const feed = { id: 'work', url: 'https://example.org/work.ics', revision: '1', events: [] }

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

function seed(version, populate) {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(legacyName, version)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('events', { keyPath: 'id' }).add(personal)
      if (version >= 3) db.createObjectStore('google')
      if (version >= 4) db.createObjectStore('outlook')
      if (version >= 5)
        db.createObjectStore('ics', { keyPath: 'id' }).createIndex('url', 'url', { unique: true })
      populate?.(request.transaction)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function names() {
  return (await globalThis.indexedDB.databases()).map((db) => db.name)
}

test('a fresh install creates only calendar, including without database enumeration', async () => {
  const { indexedDB } = globalThis
  const databases = indexedDB.databases
  indexedDB.databases = undefined
  const db = await openStore(assert.fail)
  indexedDB.databases = databases
  assert.equal(db.name, 'calendar')
  assert.deepEqual(await names(), ['calendar'])
  assert.deepEqual(await readAll(db), [])
  db.close()
})

test('a stale legacy database cannot overwrite newer calendar data', async () => {
  const db = await openStore(assert.fail)
  const edited = { ...personal, title: 'Rescheduled lunch' }
  await writePersonal(db, edited)
  db.close()
  const old = await seed(5)
  old.close()
  const reopened = await openStore(assert.fail)
  assert.deepEqual(await readAll(reopened), [edited])
  reopened.close()
})

test('migration preserves events, subscriptions, provider keys and the non-exportable session key', async () => {
  const sessionKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt'])
  const outlook = { revision: 'old', calendars: [{ id: 'c', events: [{ title: 'Call' }] }] }
  const old = await seed(5, (tx) => {
    tx.objectStore('google').add({ sessionKey, revision: 'selected' }, 'account')
    tx.objectStore('outlook').add(outlook, 'account')
    tx.objectStore('ics').add(feed)
  })
  old.onversionchange = () => old.close()
  const db = await openStore(assert.fail)
  assert.equal(db.name, 'calendar')
  assert.deepEqual(await names(), ['calendar'])
  assert.deepEqual(await readAll(db), [personal])
  assert.deepEqual(await readFeeds(db), [feed])
  assert.ok(db.transaction('ics').objectStore('ics').index('url').unique)
  assert.deepEqual(await readConnection(db, 'outlook'), outlook)
  const google = await readConnection(db, 'google')
  assert.equal(google.revision, 'selected')
  assert.equal(google.sessionKey.extractable, false)
  const algorithm = { name: 'AES-GCM', iv: new Uint8Array(12) }
  const encrypt = (key) => crypto.subtle.encrypt(algorithm, key, new Uint8Array([1]))
  assert.deepEqual(await encrypt(google.sessionKey), await encrypt(sessionKey))
  await writePersonal(db, personal, true)
  db.close()
  const reopened = await openStore(assert.fail)
  assert.deepEqual(await readAll(reopened), [])
  reopened.close()
})

test('concurrent opens migrate version 1 once and remove only untouched samples', async () => {
  const sample = {
    source: 'personal',
    id: 'personal-2026-06-08T12:00',
    start: '2026-06-08T12:00',
    end: '2026-06-08T13:00',
    title: 'Swim',
    location: 'City pool',
    notes: '',
    allDay: false,
  }
  const old = await seed(1, (tx) => tx.objectStore('events').add(sample))
  old.close()
  const tabs = await Promise.all([openStore(assert.fail), openStore(assert.fail)])
  for (const db of tabs) {
    assert.deepEqual(await readAll(db), [personal])
    assert.deepEqual(Array.from(db.objectStoreNames), ['events', 'google', 'ics', 'outlook'])
    db.close()
  }
  assert.deepEqual(await names(), ['calendar'])
})

test('a failed import rolls back calendar and retains the original for retry', async (t) => {
  const old = await seed(5, (tx) => tx.objectStore('ics').add(feed))
  old.close()
  const add = IDBObjectStore.prototype.add
  // Trigger a constraint error after the personal event has been queued.
  const mock = t.mock.method(IDBObjectStore.prototype, 'add', function (...args) {
    if (this.name === 'ics') add.call(this, { ...feed, id: 'duplicate' })
    return add.apply(this, args)
  })
  await assert.rejects(openStore(assert.fail))
  mock.mock.restore()
  assert.deepEqual(await names(), [legacyName])
  const db = await openStore(assert.fail)
  assert.deepEqual(await readAll(db), [personal])
  assert.deepEqual(await readFeeds(db), [feed])
  db.close()
})
