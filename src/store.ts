import { samples, today } from './model.js'
import type { Item } from './model.js'

export function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open('riccetn-calendar-demo', 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('events',{keyPath:'id'})
      for (const item of samples(today())) store.add(item)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function readAll(db: IDBDatabase): Promise<Item[]> {
  return new Promise((resolve,reject) => {
    const request = db.transaction('events').objectStore('events').getAll()
    request.onsuccess = () => resolve(request.result)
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
