import { obsoleteIds } from './migration.js'
import type { Item, ProviderName } from './model.js'
import type { Connection } from './sync.js'

// Keep the existing database name so previously created events remain available.
export function openStore(onBlocked:()=>void): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open('riccetn-calendar-demo', 4)
    request.onblocked = onBlocked
    request.onupgradeneeded = event => {
      request.result.createObjectStore('outlook')
      if (event.oldVersion<3) request.result.createObjectStore('google')
      if (event.oldVersion===0) {
        request.result.createObjectStore('events',{keyPath:'id'})
      } else if (event.oldVersion===1) {
        // Reads and deletes share the upgrade transaction. A failure rolls back both.
        const store=request.transaction!.objectStore('events')
        const rows=store.getAll()
        rows.onsuccess=()=>{
          for (const id of obsoleteIds(rows.result)) store.delete(id)
        }
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function readConnection(db:IDBDatabase, provider:ProviderName):Promise<Connection|undefined> {
  return new Promise((resolve,reject)=>{
    const read=db.transaction(provider).objectStore(provider).get('account')
    read.onsuccess=()=>resolve(read.result)
    read.onerror=()=>reject(read.error)
  })
}

// Compare the previous revision inside the write transaction. A late refresh
// cannot restore calendars removed by another tab or overwrite newer data.
export function replaceConnection(db:IDBDatabase, provider:ProviderName, previous:Connection|undefined, next?:Connection):Promise<void> {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(provider,'readwrite')
    const store=tx.objectStore(provider)
    const read=store.get('account')
    read.onsuccess=()=>{
      if (read.result?.revision!==previous?.revision) return tx.abort()
      if (next) store.put(next,'account')
      else store.delete('account')
    }
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error ?? Error('Calendars changed in another tab. Please retry.'))
  })
}

export function readAll(db: IDBDatabase): Promise<Item[]> {
  return new Promise((resolve,reject) => {
    const request = db.transaction('events').objectStore('events').getAll()
    request.onsuccess = () => resolve(request.result.filter((item:Item)=>item.source==='personal'))
    request.onerror = () => reject(request.error)
  })
}

export function writePersonal(db: IDBDatabase, item: Item, remove = false): Promise<void> {
  return new Promise((resolve,reject) => {
    if (item.source !== 'personal' || !item.id.startsWith('personal-')) throw Error('Read only')
    const tx = db.transaction('events','readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    const store = tx.objectStore('events')
    if (remove) store.delete(item.id)
    else store.put(item)
  })
}
