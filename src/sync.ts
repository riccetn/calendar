import type { View } from './model.js'
import { add, day, minutes, pad, stamp, today, viewWindow } from './model.js'
import type { ImportedItem, ProviderName } from './model.js'
import type { Server } from './server.js'
import type { PersonalState } from './google-personal.js'

export type Calendar = { id: string; name: string; writable?: boolean }
export type Session = {
  access: string
  expires: number
  subject?: string
  googleWrite?: boolean
  googleGrant?: { origin: string; ticket: string; until: number }
  renew?: (signal?: AbortSignal) => Promise<void>
  dispose?: () => void
}
export type WindowDates = { first: string; until: string }
export type Snapshot = Calendar & {
  events: ImportedItem[]
  window: WindowDates
  synced: number
  error?: string
}
export type Connection = {
  clientId: string
  subject: string
  sessionKey?: CryptoKey
  googleWrite?: boolean
  personal?: { calendarId: string; owner: string; state?: PersonalState }
  calendars: Snapshot[]
  revision: string
}

export function syncWindow(key = today()): WindowDates {
  return { first: add(key, -30), until: add(key, 91) }
}

export function outsideWindow(window: WindowDates, key: string, view: View) {
  const visible = viewWindow(key, view)
  return visible.first < window.first || visible.until > window.until
}

export const refreshPeriod = 15 * 60 * 1000
export const when = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function local(ms: number) {
  const d = new Date(ms)
  return day(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

// Re-evaluate the device zone when reading cached events after travel.
export function displayTime(item: ImportedItem) {
  if (item.allDay || item.startMs === undefined || item.endMs === undefined) return item
  const start = local(item.startMs),
    end = local(item.endMs)
  // Very short events and repeated wall times still need a visible interval.
  return { ...item, start, end: end > start ? end : stamp(start, minutes(start) + 1) }
}

export class SyncError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly retryAt = 0,
  ) {
    super(message)
  }
}

export interface Provider {
  id: ProviderName
  title: string
  setup: string
  instructions: string
  address: () => string
  clientLabel: string
  placeholder: string
  invalid: string
  revokeUrl: string
  validClientId: (value: string) => boolean
  prepare: (id: string, server?: Server, write?: boolean) => Promise<() => Promise<Session>>
  sessionCache?: {
    restore: (account?: Connection) => Promise<Session | undefined>
    prepare: (account: Connection, session: Session) => Promise<() => void>
    clear: () => void
  }
  identity: (session: Session, signal: AbortSignal) => Promise<string>
  listCalendars: (session: Session, signal: AbortSignal) => Promise<Calendar[]>
  download: (cal: Calendar, window: WindowDates, session: Session, signal: AbortSignal) => Promise<Snapshot>
}
