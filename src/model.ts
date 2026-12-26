export type View = 'week' | 'month' | 'agenda'

/** Local wall-clock strings with exclusive end boundaries. */
export interface EventFields {
  id: string
  title: string
  start: string
  end: string
  allDay: boolean
  location: string
  notes: string
}
export type ProviderName = 'google' | 'outlook'
export const providerNames = { google: 'Google', outlook: 'Outlook', ics: 'iCalendar' }
export interface ImportedItem extends EventFields {
  source: ProviderName | 'ics'
  calendarId: string
  calendarName: string
  startMs?: number
  endMs?: number
  google?: { id: string; etag?: string; series?: string; editable: boolean }
}
export type Pattern = 'daily' | 'weekly' | 'monthly' | 'ordinal' | 'last' | 'yearly'
export interface Repeat {
  pattern: Pattern
  until?: string // Inclusive last start date
  // Original start date → changed fields, or null for a skipped occurrence.
  exceptions?: Record<string, Partial<Omit<EventFields, 'id'>> | null>
}
export interface PersonalEvent extends EventFields {
  source: 'personal'
  repeat?: Repeat
  /** Present only on occurrences generated for display. */
  occurrence?: { date: string; series: PersonalEvent }
}
export type Item = PersonalEvent | ImportedItem
export function editable(item: Item) {
  return item.source === 'personal' || (item.source === 'google' && !!item.google?.editable)
}

export const pad = (n: number) => String(n).padStart(2, '0')
export const day = (date: Date) =>
  [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
export const today = () => day(new Date())
export const date = (key: string) => new Date(key.slice(0, 10) + 'T12:00')
export function add(key: string, n: number) {
  const d = date(key)
  d.setDate(d.getDate() + n)
  return day(d)
}
export const monday = (key: string) => add(key, -((date(key).getDay() + 6) % 7))
// ISO week 1 contains January 4. Thursday determines the week-year.
// Compare date-only strings at UTC midnight so DST never shortens a week.
export function isoWeek(key: string) {
  const start = monday(key)
  const year = add(start, 3).slice(0, 4)
  const week = 1 + daysBetween(monday(year + '-01-04'), start) / 7
  return { year, week }
}
export const daysBetween = (a: string, b: string) =>
  (Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86400000
export const first = (key: string) => key.slice(0, 7) + '-01'
export function changeMonth(key: string, offset: number) {
  const d = date(first(key))
  d.setMonth(d.getMonth() + offset + 1, 0)
  d.setDate(Math.min(date(key).getDate(), d.getDate()))
  return day(d)
}
export const range = (key: string, count: number) => Array.from({ length: count }, (_, i) => add(key, i))
export function viewWindow(key: string, view: View) {
  const start = view === 'month' ? monday(first(key)) : view === 'week' ? monday(key) : key
  const until = view === 'month' ? add(monday(add(first(changeMonth(key, 1)), -1)), 7) : add(start, 7)
  return { first: start, until }
}
export const format = (key: string, options: Intl.DateTimeFormatOptions) =>
  date(key).toLocaleDateString('en-US', options)
export const fullDay = (key: string) => format(key, { weekday: 'long', month: 'long', day: 'numeric' })
export const clock = (v: string) => v.slice(11, 16)
export const minutes = (time: string) => Number(time.slice(11, 13)) * 60 + Number(time.slice(14, 16))
export const stamp = (key: string, min = 0) =>
  add(key, Math.floor(min / 1440)) + 'T' + pad(Math.floor(min / 60) % 24) + ':' + pad(min % 60)
export function timeLabel(item: Item) {
  if (item.allDay) return 'All day'
  return clock(item.start) + ' – ' + clock(item.end)
}

export type DragMode = 'move' | 'start' | 'end'
// Wall-clock arithmetic preserves the displayed time across DST boundaries.
function shift(value: string, delta: number) {
  const total = minutes(value) + delta
  const days = Math.floor(total / 1440)
  return stamp(add(value, days), total - days * 1440)
}

export function reschedule(item: Item, mode: DragMode, delta: number): Item {
  if (!editable(item) || !Number.isInteger(delta)) return item
  if (item.allDay && delta % 1440 !== 0) return item
  const start = mode === 'end' ? item.start : shift(item.start, delta)
  const end = mode === 'start' ? item.end : shift(item.end, delta)
  if (start >= end) return item
  return { ...item, start, end }
}
export function eventsFor(items: Item[], key: string) {
  const start = stamp(key),
    end = stamp(key, 1440)
  return items
    .filter((e) => e.start < end && e.end > start)
    .sort(
      (a, b) =>
        Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || b.end.localeCompare(a.end),
    )
}

// Assign overlapping appointments to columns within each connected group.
export function layout(sorted: Item[], key: string) {
  const group: { column: number; count: number }[] = []
  let ends: number[] = []
  return sorted.map((item) => {
    const start = item.start < stamp(key) ? 0 : minutes(item.start)
    const end = item.end >= stamp(key, 1440) ? 1440 : minutes(item.end)
    if (ends.every((t) => t <= start)) {
      group.length = 0
      ends = []
    }
    const free = ends.findIndex((t) => t <= start)
    const column = free < 0 ? ends.length : free
    ends[column] = end
    const slot = { item, start, end, column, count: ends.length }
    group.push(slot)
    if (free < 0) for (const other of group) other.count = ends.length
    return slot
  })
}
