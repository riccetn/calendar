import type { Feed } from './ics.js'
import { obsoleteIds } from './migration.js'
import type { Item, PersonalEvent, ProviderName } from './model.js'
import { changeOccurrence } from './repeat.js'
import type { Connection } from './sync.js'
import { SyncError } from './sync.js'

const legacyName = 'riccetn-calendar-demo'
const dbName = 'calendar'

// Version 6 closes tabs running the old app (versions 1–5) before we take
// the snapshot and prevents them from writing during the copy.
function openLegacy(onBlocked: () => void): Promise<IDBDatabase | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(legacyName, 6)
    request.onblocked = onBlocked
    let missing = false
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) {
        // A fresh install or another tab already finished the migration.
        missing = true
        request.transaction!.abort()
      } else if (event.oldVersion === 1) {
        // Reads and deletes share the upgrade transaction. A failure rolls back both.
        const store = request.transaction!.objectStore('events')
        const rows = store.getAll()
        rows.onsuccess = () => {
          for (const id of obsoleteIds(rows.result)) store.delete(id)
        }
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => (missing ? resolve(undefined) : reject(request.error))
  })
}

type StoreRows = { name: string; values: unknown[]; keys?: IDBValidKey[] }

function snapshot(db: IDBDatabase): Promise<StoreRows[]> {
  return new Promise((resolve, reject) => {
    const names = Array.from(db.objectStoreNames)
    const tx = db.transaction(names)
    const reads = names.map((name) => {
      const store = tx.objectStore(name)
      // Google and Outlook keep the account key separate from the value.
      return { name, values: store.getAll(), keys: store.keyPath === null ? store.getAllKeys() : undefined }
    })
    tx.oncomplete = () =>
      resolve(reads.map(({ name, values, keys }) => ({ name, values: values.result, keys: keys?.result })))
    tx.onabort = () => reject(tx.error)
  })
}

async function readLegacy(onBlocked: () => void) {
  const names = (await indexedDB.databases?.())?.map((db) => db.name)
  if (names && (names.includes(dbName) || !names.includes(legacyName))) return
  const legacy = await openLegacy(onBlocked)
  if (!legacy) return
  try {
    return await snapshot(legacy)
  } finally {
    legacy.close()
  }
}

export async function openStore(onBlocked: () => void): Promise<IDBDatabase> {
  const rows = await readLegacy(onBlocked)
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 5)
    request.onblocked = onBlocked
    let copied = false
    request.onupgradeneeded = (event) => {
      const db = request.result
      if (event.oldVersion !== 0) return
      db.createObjectStore('ics', { keyPath: 'id' }).createIndex('url', 'url', { unique: true })
      db.createObjectStore('outlook')
      db.createObjectStore('google')
      db.createObjectStore('events', { keyPath: 'id' })
      // Only the tab creating the database imports data. A failed write
      // rolls back creation too, so the next open can retry the entire copy.
      if (!rows) return
      for (const { name, values, keys } of rows) {
        const store = request.transaction!.objectStore(name)
        values.forEach((value, i) => store.add(value, keys?.[i]))
      }
      copied = true
    }
    request.onsuccess = () => {
      if (!copied) return resolve(request.result)
      const cleanup = indexedDB.deleteDatabase(legacyName)
      cleanup.onblocked = onBlocked
      // The copy has committed. A cleanup error must not prevent access to it.
      cleanup.onsuccess = cleanup.onerror = () => resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
}

export function readConnection(db: IDBDatabase, provider: ProviderName): Promise<Connection | undefined> {
  return new Promise((resolve, reject) => {
    const read = db.transaction(provider).objectStore(provider).get('account')
    read.onsuccess = () => resolve(read.result)
    read.onerror = () => reject(read.error)
  })
}

// Compare the previous revision inside the write transaction. A late refresh
// cannot restore calendars removed by another tab or overwrite newer data.
export function replaceConnection(
  db: IDBDatabase,
  provider: ProviderName,
  previous: Connection | undefined,
  next?: Connection,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(provider, 'readwrite')
    const store = tx.objectStore(provider)
    const read = store.get('account')
    read.onsuccess = () => {
      if (read.result?.revision !== previous?.revision) return tx.abort()
      if (next) store.put(next, 'account')
      else store.delete('account')
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? Error('Calendars changed in another tab. Please retry.'))
  })
}

export function readAll(db: IDBDatabase): Promise<PersonalEvent[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction('events').objectStore('events').getAll()
    request.onsuccess = () => resolve(request.result.filter((item: Item) => item.source === 'personal'))
    request.onerror = () => reject(request.error)
  })
}

// This random installation ID lets a reconnect find just this browser's copies.
// It contains no account or event data and stays with the Personal calendar.
export function personalOwner(db: IDBDatabase): Promise<string> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('google', 'readwrite')
    const store = tx.objectStore('google')
    const request = store.get('personalOwner')
    let owner: string
    request.onsuccess = () => {
      owner = request.result ?? crypto.randomUUID().replaceAll('-', '')
      if (!request.result) store.add(owner, 'personalOwner')
    }
    tx.oncomplete = () => resolve(owner)
    tx.onabort = () => reject(tx.error)
  })
}

// A Google cursor must advance in the same commit as the changes it covers.
// Check both inputs again after the network round trip, including local deletes.
export function commitPersonalSync(
  db: IDBDatabase,
  account: Connection,
  next: Connection,
  before: PersonalEvent[],
  after: PersonalEvent[],
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const tx = db.transaction(['events', 'google'], 'readwrite')
    const events = tx.objectStore('events')
    const google = tx.objectStore('google')
    const current = google.get('account')
    const stored = events.getAll()
    let committed = false
    stored.onsuccess = () => {
      if (
        signal.aborted ||
        current.result?.revision !== account.revision ||
        JSON.stringify(stored.result.filter((e: Item) => e.source === 'personal')) !== JSON.stringify(before)
      )
        return
      const old = new Map(before.map((e) => [e.id, e]))
      for (const event of after) {
        if (event.source !== 'personal' || !event.id.startsWith('personal-') || event.occurrence)
          return tx.abort()
        if (JSON.stringify(event) !== JSON.stringify(old.get(event.id))) events.put(event)
        old.delete(event.id)
      }
      for (const id of old.keys()) events.delete(id)
      google.put(next, 'account')
      committed = true
    }
    tx.oncomplete = () => resolve(committed)
    tx.onabort = () => reject(tx.error ?? Error('Personal sync could not be saved.'))
  })
}

export function writePersonal(
  db: IDBDatabase,
  item: Item,
  remove = false,
  before?: PersonalEvent,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (item.source !== 'personal' || !item.id.startsWith('personal-')) throw Error('Read only')
    const tx = db.transaction('events', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => {
      const reason = item.occurrence || before?.repeat ? 'Series changed.' : 'This event changed.'
      reject(tx.error ?? new SyncError(reason + ' Reopen it before saving.'))
    }
    const store = tx.objectStore('events')
    if (before) {
      const check = store.get(item.id)
      check.onsuccess = () => {
        if (JSON.stringify(check.result) !== JSON.stringify(before.occurrence?.series ?? before)) tx.abort()
      }
    }
    if (item.occurrence) {
      // Merge into the latest record so edits to other dates survive.
      const read = store.get(item.id)
      read.onsuccess = () => {
        const series = read.result
        if (series?.source !== 'personal' || !series.repeat) return tx.abort()
        try {
          store.put(changeOccurrence(series, item, remove))
        } catch {
          tx.abort()
        }
      }
    } else if (remove) store.delete(item.id)
    else store.put(item)
  })
}

export function readFeeds(db: IDBDatabase): Promise<Feed[]> {
  return new Promise((resolve, reject) => {
    const read = db.transaction('ics').objectStore('ics').getAll()
    read.onsuccess = () => resolve(read.result)
    read.onerror = () => reject(read.error)
  })
}

// Each feed is independent. Check the revision within the transaction so a
// delayed response cannot resurrect a removed link or overwrite a newer copy.
export function saveFeed(db: IDBDatabase, id: string, revision?: string, next?: Feed): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('ics', 'readwrite')
    const store = tx.objectStore('ics')
    const read = store.get(id)
    read.onsuccess = () => {
      if (read.result?.revision !== revision) return tx.abort()
      if (next) store.put(next)
      else store.delete(id)
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? Error('Subscription changed in another tab.'))
  })
}
