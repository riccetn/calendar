import ICAL from './ical-lib.js'
import { windowsZones } from './windows-zones.js'
import { displayTime } from './sync.js'
import type { Snapshot, WindowDates } from './sync.js'
import type { ImportedItem } from './model.js'

type Event = ICAL.Event
type Time = ICAL.Time
export type ParseRequest = { text: string; id: string; name: string; window: WindowDates }

// Many publishers omit VTIMEZONE for standard TZIDs. Supply the offset
// at each occurrence's wall time, including changes within a recurring series.
function registerZone(tzid: string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: windowsZones[tzid] ?? tzid,
    timeZoneName: 'longOffset',
  })
  const offset = (ms: number) => {
    const value = format.formatToParts(ms).find((p) => p.type === 'timeZoneName')!.value
    if (value === 'GMT') return 0
    const match = /^GMT([+-])(\d+):(\d+)$/.exec(value)
    if (!match) throw Error('Unsupported time zone.')
    return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 3600 + Number(match[3]) * 60)
  }
  const zone = new ICAL.Timezone({ tzid })
  zone.utcOffset = (t) => {
    const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second)
    // Resolve ambiguous and nonexistent local times using the earlier offset.
    const before = offset(wall - 86400000)
    const actual = offset(wall - before * 1000)
    return actual !== before && offset(wall - actual * 1000) === before ? before : actual
  }
  ICAL.TimezoneService.register(zone)
}

const cancelled = (e: Event) =>
  String(e.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED'
const occurrenceKey = (t: Time) => (t.isDate ? t.toString() : String(t.toJSDate().getTime()))
const dateOnly = (t: Time) => t.toString().slice(0, 10) + 'T00:00'

export function parseFeed({ text, id, name, window }: ParseRequest): Snapshot {
  text = text.trim()
  if (!/^BEGIN:VCALENDAR\r?\n/i.test(text) || !/\nEND:VCALENDAR$/i.test(text))
    throw Error('Incomplete calendar.')
  ICAL.TimezoneService.reset()
  const root = new ICAL.Component(ICAL.parse(text))
  if (root.name !== 'vcalendar' || root.getFirstPropertyValue('method') === 'CANCEL')
    throw Error('Expected a calendar feed.')
  const title =
    name ||
    String(root.getFirstPropertyValue('x-wr-calname') || root.getFirstPropertyValue('name') || '')
      .trim()
      .slice(0, 100) ||
    'Subscribed calendar'
  const groups = new Map<string, Event[]>()
  for (const component of root.getAllSubcomponents('vevent')) {
    for (const property of component.getAllProperties()) {
      if (!['dtstart', 'dtend', 'recurrence-id', 'exdate', 'rdate'].includes(property.name)) continue
      const tzid = property.getParameter('tzid')
      if (
        property.type !== 'date' &&
        typeof tzid === 'string' &&
        !ICAL.TimezoneService.has(tzid) &&
        !root.getTimeZoneByID(tzid)
      )
        registerZone(tzid)
      // ICAL.Time normalizes out-of-range fields. Reject malformed dates
      // before normalization silently moves an event into a different month.
      if (property.type === 'date' || property.type === 'date-time') {
        const raw = property.toJSON().slice(3)
        property.getValues().forEach((value, i) => {
          if (String(value).replace(/Z$/, '') !== String(raw[i]).replace(/Z$/, ''))
            throw Error('Invalid date.')
        })
      }
    }
    // Associate exceptions by UID ourselves. Some feeds also include detached
    // occurrences with no master or a matching EXDATE on the master.
    const event = new ICAL.Event(component, { exceptions: [] })
    const uid = event.uid
    if (!uid) throw Error('Missing event UID.')
    if (!groups.has(uid)) groups.set(uid, [])
    groups.get(uid)!.push(event)
  }

  const events = new Map<string, ImportedItem>()
  let remaining = 150000
  function include(event: Event, start: Time, end: Time, key: string) {
    if (!start || !end || start.isDate !== end.isDate) throw Error('Missing event dates.')
    const base: ImportedItem = {
      id: JSON.stringify(['ics', id, event.uid, key]),
      source: 'ics',
      calendarId: id,
      calendarName: title,
      title: event.summary?.trim() || 'Busy',
      location: event.location || '',
      notes: '',
      allDay: start.isDate,
      start: '',
      end: '',
    }
    let item: ImportedItem
    if (start.isDate) {
      item = { ...base, start: dateOnly(start), end: dateOnly(end) }
      if (item.start >= item.end) throw Error('Invalid all-day event.')
    } else {
      const startMs = start.toJSDate().getTime(),
        endMs = end.toJSDate().getTime()
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs)
        throw Error('Invalid event time.')
      item = displayTime({ ...base, startMs, endMs })
    }
    if (item.start >= window.until + 'T00:00' || item.end <= window.first + 'T00:00') return
    events.set(item.id, item)
    if (events.size > 10000) throw Error('Too many events.')
  }

  for (const group of groups.values()) {
    const exceptions = new Map<string, Event>()
    let master: Event | undefined
    for (const event of group) {
      if (event.isRecurrenceException()) {
        const key = occurrenceKey(event.recurrenceId)
        if ((event.sequence ?? 0) >= (exceptions.get(key)?.sequence ?? 0)) exceptions.set(key, event)
      } else if (!master || (event.sequence ?? 0) >= (master.sequence ?? 0)) master = event
    }
    if (master && cancelled(master)) continue
    for (const [key, event] of exceptions) {
      if (!cancelled(event)) include(event, event.startDate, event.endDate, key)
    }
    if (!master) continue
    if (!master.isRecurring()) {
      include(master, master.startDate, master.endDate, 'single')
      continue
    }
    let cancelledFrom = Infinity
    for (const event of exceptions.values()) {
      if (!event.modifiesFuture()) continue
      if (cancelled(event)) cancelledFrom = Math.min(cancelledFrom, event.recurrenceId.toJSDate().getTime())
      else master.relateException(event)
    }
    const iter = master.iterator()
    const stop = Math.min(cancelledFrom, Date.parse(window.until) + 2 * 86400000)
    for (let t = iter.next(); t; t = iter.next()) {
      if (--remaining < 0) throw Error('Too many recurrences.')
      if (t.toJSDate().getTime() >= stop) break
      const key = occurrenceKey(t)
      if (exceptions.has(key)) continue
      const { item, startDate, endDate } = master.getOccurrenceDetails(t)
      include(item, startDate, endDate, key)
    }
  }
  return { id, name: title, events: [...events.values()], window, synced: Date.now() }
}
