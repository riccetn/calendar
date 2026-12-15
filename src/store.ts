import { obsoleteIds } from './migration.js'
import type { Item } from './model.js'

// Keep the existing database name so previously created events remain available.
export function openStore(onBlocked:()=>void): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open('riccetn-calendar-demo', 2)
    request.onblocked = onBlocked
    request.onupgradeneeded = event => {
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
