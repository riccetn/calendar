import { add, date, day } from './model.js'
import type { EventFields, PersonalEvent, Repeat } from './model.js'
import { changeOccurrence, matches, occurrence } from './repeat.js'
import { normalize, personalChanges } from './google.js'
import type { Boundary, RemoteEvent } from './google.js'
import type { Calendar, Session } from './sync.js'
import { SyncError } from './sync.js'

// Keep only the event fields that Personal can edit, plus the identity and
// version needed for conditional writes. Native exceptions belong to a master.
export type GoogleCopy = {
  id: string
  etag?: string
  key?: string
  revision?: string
  parent?: string
  original?: string
  locked?: boolean
  fields?: EventFields
  recurrence?: string[]
}

export type PersonalState = {
  token: string
  rows: Map<string, GoogleCopy>
  base: Map<string, PersonalEvent>
  linked: Set<string>
}

export type Conflict = {
  id: string
  local?: PersonalEvent
  remote?: PersonalEvent
}

export type Resolution = Conflict & { use: 'local' | 'remote' }

export async function digest(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
}

function originalDate(value?: Boundary) {
  if (value?.date) return value.date
  if (value?.dateTime && Number.isFinite(Date.parse(value.dateTime))) return day(new Date(value.dateTime))
  throw new SyncError('Google returned an occurrence without its original date.')
}

function ruleDate(value: string) {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?$/.exec(value)
  if (!m) throw new SyncError('Google returned an invalid repeat date.')
  const key = m[1] + '-' + m[2] + '-' + m[3]
  return m[7] ? originalDate({ dateTime: key + 'T' + m[4] + ':' + m[5] + ':' + m[6] + 'Z' }) : key
}

// Only adopt rules that can round-trip through Personal. Leave more complex
// schedules in the Google view rather than silently simplifying the rule.
export function googleRepeat(start: string, lines: string[]): Repeat | undefined {
  const rules = lines.filter((line) => line.startsWith('RRULE:'))
  if (rules.length !== 1 || lines.some((line) => !/^(RRULE:|EXDATE[:;])/.test(line))) return
  const fields = Object.fromEntries(
    rules[0]
      .slice(6)
      .split(';')
      .map((part) => part.split('=')),
  )
  const { FREQ, INTERVAL, WKST, UNTIL, COUNT, BYDAY, BYMONTHDAY, BYMONTH, ...other } = fields
  if (Object.keys(other).length || (INTERVAL && INTERVAL !== '1') || (WKST && !/^[A-Z]{2}$/.test(WKST)))
    return
  const first = date(start)
  const weekday = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][first.getDay()]
  if (BYMONTH && (FREQ !== 'YEARLY' || +BYMONTH !== first.getMonth() + 1)) return
  if (BYMONTHDAY && (!['MONTHLY', 'YEARLY'].includes(FREQ) || +BYMONTHDAY !== first.getDate())) return
  let pattern: Repeat['pattern']
  if (FREQ === 'WEEKLY' && (!BYDAY || BYDAY === weekday)) pattern = 'weekly'
  else if (FREQ === 'MONTHLY' && BYDAY === '-1' + weekday && add(start, 7).slice(0, 7) !== start.slice(0, 7))
    pattern = 'last'
  else if (FREQ === 'MONTHLY' && BYDAY === Math.ceil(first.getDate() / 7) + weekday) pattern = 'ordinal'
  else if (BYDAY) return
  else if (FREQ === 'DAILY') pattern = 'daily'
  else if (FREQ === 'MONTHLY') pattern = 'monthly'
  else if (FREQ === 'YEARLY') pattern = 'yearly'
  else return
  const rule: Repeat = { pattern }
  const key = start.slice(0, 10)
  if (UNTIL) rule.until = ruleDate(UNTIL)
  if (COUNT) {
    if (UNTIL || !Number.isInteger(+COUNT) || +COUNT < 1 || +COUNT > 10000) return
    let remaining = +COUNT
    const step = pattern === 'daily' ? 1 : pattern === 'weekly' ? 7 : 0
    if (step) rule.until = add(key, (remaining - 1) * step)
    else {
      for (let d = key, i = 0; i < 40000; d = add(d, 1), i++) {
        if (matches(key, d, rule) && --remaining === 0) {
          rule.until = d
          break
        }
      }
      if (!rule.until) return
    }
  }
  for (const line of lines) {
    if (!line.startsWith('EXDATE')) continue
    for (const stamp of line.slice(line.indexOf(':') + 1).split(',')) {
      const d = ruleDate(stamp)
      if (matches(key, d, rule)) (rule.exceptions ??= {})[d] = null
    }
  }
  return rule
}

function remoteCopy(
  row: RemoteEvent,
  cal: Calendar,
  owner: string,
  scope: string,
  prior?: GoogleCopy,
): GoogleCopy | undefined {
  const { id, etag, recurringEventId: parent } = row
  if (row.status === 'cancelled') {
    if (parent) return { id, parent, original: originalDate(row.originalStartTime) }
    return
  }
  const meta = row.extendedProperties?.private
  const ours = meta?.calendarOwner === owner && id.startsWith(owner)
  if (!parent && !prior && !ours && (meta?.calendarOwner || !row.organizer?.self)) return
  if (!etag) throw new SyncError('Google returned an event without a version.')
  const original = parent ? originalDate(row.originalStartTime) : undefined
  const key = parent ? undefined : (prior?.key ?? (ours ? meta.calendarKey : scope + encodeURIComponent(id)))
  if (
    !parent &&
    (!key?.startsWith('personal-') || (key.startsWith('personal-google-') && !key.startsWith(scope)))
  )
    throw new SyncError('Google returned an invalid Personal link.')
  const locked = !!(
    row.attendees?.length ||
    row.attendeesOmitted ||
    row.locked ||
    (row.eventType && row.eventType !== 'default') ||
    (ours ? row.organizer?.self === false : !row.organizer?.self)
  )
  if (locked) {
    if (ours || prior || parent) return { id, key, etag, parent, original, locked }
    return
  }
  const item = normalize(row, cal)
  if (!item) throw new SyncError('Google returned an incomplete Personal event.')
  const { title, start, end, allDay, location } = item
  const fields = { id, title, start, end, allDay, location, notes: row.description ?? '' }
  return {
    id,
    key,
    etag,
    parent,
    original,
    fields,
    recurrence: row.recurrence,
    revision: meta?.calendarRevision,
  }
}

export async function readGoogleChanges(
  cal: Calendar,
  session: Session,
  signal: AbortSignal,
  owner: string,
  previous?: PersonalState,
) {
  // Google-origin records may only sync back to the account and calendar
  // they came from. Never forward them when the user changes destinations.
  const scope =
    'personal-google-' + encodeURIComponent(await digest(JSON.stringify([session.subject, cal.id]))) + '-'
  let token = previous?.token
  let changes
  try {
    changes = await personalChanges(cal, session, signal, token)
  } catch (e) {
    if (!token || !(e instanceof SyncError) || e.status !== 410) throw e
    token = undefined
    changes = await personalChanges(cal, session, signal)
  }
  const rows = new Map(token ? previous?.rows : undefined)
  for (const row of changes.rows.values()) {
    const known = previous?.rows.get(row.id)
    const copy = remoteCopy(row, cal, owner, scope, known)
    if (copy) rows.set(row.id, copy)
    else rows.delete(row.id)
  }
  const masters = new Map<string, GoogleCopy>()
  const parts = new Map<string, Map<string, GoogleCopy>>()
  const blocked = new Set<string>()
  for (const copy of rows.values()) {
    const { parent, key } = copy
    if (parent || !key || key.includes('/')) continue
    if (masters.has(key)) throw new SyncError('Google returned duplicate Personal copies.')
    masters.set(key, copy)
  }
  for (const copy of rows.values()) {
    const { parent, key } = copy
    if (!parent && !key?.includes('/')) continue
    const [id, d] = parent ? [rows.get(parent)?.key, copy.original] : key!.split('/')
    if (!id || !d || !masters.has(id)) {
      if (parent) rows.delete(copy.id)
      continue
    }
    const group = parts.get(id) ?? new Map<string, GoogleCopy>()
    if (group.has(d)) {
      // Google may also return a cancelled instance for our EXDATE.
      if (!copy.fields && parent) continue
      if (group.get(d)?.fields) throw new SyncError('Google returned duplicate occurrences.')
    }
    group.set(d, copy)
    parts.set(id, group)
  }
  const remote = new Map<string, PersonalEvent>()
  for (const [id, copy] of masters) {
    const rule =
      copy.recurrence?.length && copy.fields ? googleRepeat(copy.fields.start, copy.recurrence) : undefined
    if (!copy.fields || (copy.recurrence?.length && !rule)) {
      blocked.add(id)
      continue
    }
    let item: PersonalEvent = { ...copy.fields, id, source: 'personal', repeat: rule }
    for (const [key, part] of parts.get(id) ?? []) {
      if (part.locked) {
        blocked.add(id)
        break
      }
      if (!rule || !matches(item.start.slice(0, 10), key, rule)) continue
      const value = { ...occurrence(item, key), ...part.fields, id }
      item = changeOccurrence(item, value, !part.fields)
    }
    if (!blocked.has(id)) remote.set(id, item)
  }
  return { rows, token: changes.token, masters, parts, remote, blocked, scope }
}

export const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function fields(event: PersonalEvent) {
  const { title, location, notes, start, end, allDay, repeat } = event
  const dates = Object.entries(repeat?.exceptions ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const schedule = [start, end, allDay, repeat?.pattern, repeat?.until, dates]
  return { title, location, notes, schedule }
}

export function sameEvent(a?: PersonalEvent, b?: PersonalEvent) {
  return a && b ? equal(fields(a), fields(b)) : a === b
}

// A schedule is one unit: mixing two independently edited times or repeat
// rules can result in a negative interval or move exceptions to other dates.
export function mergeEvent(base: PersonalEvent | undefined, local?: PersonalEvent, remote?: PersonalEvent) {
  if (sameEvent(local, remote) || sameEvent(remote, base)) return { value: local }
  if (sameEvent(local, base)) return { value: remote }
  if (!base || !local || !remote) return { conflict: true }
  const previous = fields(base),
    here = fields(local),
    there = fields(remote)
  const value = { ...local }
  for (const key of ['title', 'location', 'notes', 'schedule'] as const) {
    if (equal(there[key], previous[key]) || equal(here[key], there[key])) continue
    if (!equal(here[key], previous[key])) return { conflict: true }
    if (key === 'schedule') {
      const { start, end, allDay, repeat } = remote
      Object.assign(value, { start, end, allDay, repeat })
    } else value[key] = there[key]
  }
  return { value }
}
