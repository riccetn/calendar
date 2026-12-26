import { changeGoogleEvent } from './google.js'
import { digest, equal, mergeEvent, readGoogleChanges, sameEvent } from './google-personal.js'
import type { Conflict, GoogleCopy, PersonalState, Resolution } from './google-personal.js'
import { date, day, pad } from './model.js'
import type { EventFields, ImportedItem, PersonalEvent, Repeat } from './model.js'
import { matches, occurrence } from './repeat.js'
import { SyncError } from './sync.js'
import type { Connection, Session } from './sync.js'

type Draft = EventFields & { repeat?: Repeat }

function instant(wall: string) {
  const d = new Date(wall)
  if (day(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) !== wall)
    throw new SyncError('This time does not exist in your device’s time zone. Choose another time.', 400)
  return d.toISOString()
}

function boundary(wall: string, allDay: boolean, previous?: boolean) {
  // PATCH merges nested objects. Clear the old representation on conversion.
  if (allDay)
    return { date: wall.slice(0, 10), ...(previous === false && { dateTime: null, timeZone: null }) }
  return {
    dateTime: instant(wall),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(previous && { date: null }),
  }
}

function rule(event: Draft, repeat: Repeat) {
  const { pattern, until } = repeat
  let frequency = pattern.toUpperCase()
  if (pattern === 'ordinal' || pattern === 'last') {
    const first = date(event.start)
    const index = pattern === 'last' ? -1 : Math.ceil(first.getDate() / 7)
    const weekday = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][first.getDay()]
    frequency = 'MONTHLY;BYDAY=' + index + weekday
  }
  const compact = (key: string) =>
    event.allDay ? key.replaceAll('-', '') : instant(key + event.start.slice(10)).replace(/[-:]|\.000/g, '')
  const lines = ['RRULE:FREQ=' + frequency + (until ? ';UNTIL=' + compact(until) : '')]
  for (const key of Object.keys(repeat.exceptions ?? {})) {
    if (matches(event.start.slice(0, 10), key, repeat))
      lines.push((event.allDay ? 'EXDATE;VALUE=DATE:' : 'EXDATE:') + compact(key))
  }
  return lines
}

// Patch only the fields edited by the user. For example, a title change must
// preserve Google's original time zone, second precision and description.
export function googleFields(event: Draft, before?: EventFields) {
  const previous = before?.allDay
  const dates =
    !before || event.start !== before.start || event.end !== before.end || event.allDay !== before.allDay
  return {
    ...(event.title !== before?.title && { summary: event.title }),
    ...(event.location !== before?.location && { location: event.location }),
    ...(event.notes !== before?.notes && { description: event.notes }),
    ...(dates && {
      start: boundary(event.start, event.allDay, previous),
      end: boundary(event.end, event.allDay, previous),
    }),
    ...(event.repeat && { recurrence: rule(event, event.repeat) }),
  }
}

function destination(account: Connection, session: Session, id: string) {
  const cal = account.calendars.find((c) => c.id === id)
  if (!account.googleWrite || !session.googleWrite || session.subject !== account.subject || !cal?.writable)
    throw new SyncError('Reconnect the original Google account and allow event editing.')
  return cal
}

export async function saveGoogle(
  account: Connection,
  session: Session,
  signal: AbortSignal,
  calendarId: string,
  event: Draft,
  before?: ImportedItem,
  remove = false,
) {
  const cal = destination(account, session, calendarId)
  if (!before) {
    if (remove) throw new SyncError('Select a Google event to delete.')
    await changeGoogleEvent(cal, session, signal, {
      method: 'POST',
      body: { id: event.id, ...googleFields(event) },
    })
    return
  }
  if (
    before.source !== 'google' ||
    before.calendarId !== cal.id ||
    !before.google?.editable ||
    event.id !== before.id ||
    isPersonalCopy(account, before)
  )
    throw new SyncError('This event is read only.')
  const { id, etag } = before.google
  if (remove) await changeGoogleEvent(cal, session, signal, { method: 'DELETE', id, etag })
  else {
    const body = googleFields(event, before)
    if (Object.keys(body).length)
      await changeGoogleEvent(cal, session, signal, { method: 'PATCH', id, etag, body })
  }
}

export function isPersonalCopy(account: Connection, item: ImportedItem) {
  const target = account.personal
  return !!(
    target &&
    item.source === 'google' &&
    item.calendarId === target.calendarId &&
    item.google &&
    (target.state?.linked.has(item.google.series ?? item.google.id) ??
      (item.google.series ?? item.google.id).startsWith(target.owner))
  )
}

// Same digest as the original one-way sync, used to identify changes on
// the first two-way run and recover inserts whose response was lost.
function version({ title, start, end, allDay, location, notes, repeat }: Draft) {
  return digest(JSON.stringify([title, start, end, allDay, location, notes, repeat]))
}

function master(item: PersonalEvent, parts?: Map<string, GoogleCopy>) {
  if (!item.repeat || !parts) return item
  const exceptions = { ...item.repeat.exceptions }
  // Google-managed exceptions already replace their original instance.
  for (const [key, part] of parts) if (part.parent) delete exceptions[key]
  return { ...item, repeat: { ...item.repeat, exceptions } }
}

function schedule(item?: PersonalEvent) {
  const repeat = item?.repeat
  if (!repeat) return
  return [item.start, item.allDay, repeat.pattern, repeat.until, Object.keys(repeat.exceptions ?? {}).sort()]
}

export async function syncPersonal(
  account: Connection,
  session: Session,
  signal: AbortSignal,
  items: PersonalEvent[],
  resolution?: Resolution,
) {
  if (!account.personal) return
  const { owner, calendarId, state: previous } = account.personal
  const cal = destination(account, session, calendarId)
  if (!/^[a-f0-9]{32}$/.test(owner)) throw new SyncError('Choose a Personal sync destination again.')
  const { rows, token, masters, remote, parts, blocked, scope } = await readGoogleChanges(
    cal,
    session,
    signal,
    owner,
    previous,
  )
  const base = new Map(previous?.base)
  const local = new Map(items.map((item) => [item.id, item]))
  const conflicts: Conflict[] = []
  const linked = new Set<string>()
  const state: PersonalState = { token, rows, base, linked }
  let issue: SyncError | undefined

  async function remove(copy: GoogleCopy) {
    if (!copy.fields) return
    const { id, etag } = copy
    await changeGoogleEvent(cal, session, signal, { method: 'DELETE', id, etag })
    if (copy.parent) rows.set(id, { id, parent: copy.parent, original: copy.original })
    else rows.delete(id)
  }

  async function write(key: string, value: Draft, before?: GoogleCopy, changeRule = true) {
    const id = before?.id ?? owner + crypto.randomUUID().replaceAll('-', '')
    const fields = googleFields(changeRule ? value : { ...value, repeat: undefined }, before?.fields)
    const body = { ...(changeRule && before?.recurrence?.length && { recurrence: [] }), ...fields }
    if (!Object.keys(body).length) return
    const ours = !before || (!before.parent && id.startsWith(owner))
    const revision = ours ? await version(value) : undefined
    const payload = {
      ...body,
      ...(ours && {
        extendedProperties: {
          private: { calendarOwner: owner, calendarKey: key, calendarRevision: revision },
        },
      }),
    }
    const response = await changeGoogleEvent(
      cal,
      session,
      signal,
      before
        ? { method: 'PATCH', id, etag: before.etag, body: payload }
        : { method: 'POST', body: { ...payload, id } },
    )
    if (response?.id !== id || !response.etag)
      throw new SyncError('Google did not confirm the event version. Sync again.')
    const { title, start, end, allDay, location, notes } = value
    rows.set(id, {
      ...before,
      id,
      key: before?.parent ? undefined : key,
      revision,
      etag: response.etag,
      fields: { id, title, start, end, allDay, location, notes },
      recurrence: body.recurrence ?? before?.recurrence,
    })
    linked.add(id)
  }

  async function apply(id: string, desired?: PersonalEvent) {
    const main = masters.get(id)
    const group = parts.get(id)
    if (!desired) {
      if (main) await remove(main)
      for (const part of group?.values() ?? []) {
        if (!part.parent) await remove(part)
        else rows.delete(part.id)
      }
      return
    }
    const value = master(desired, group)
    const prior = remote.get(id)
    const changed = !equal(schedule(value), schedule(prior && master(prior, group)))
    await write(id, value, main, changed)
    const repeat = desired.repeat
    for (const d of new Set([...Object.keys(repeat?.exceptions ?? {}), ...(group?.keys() ?? [])])) {
      const part = group?.get(d)
      const included = repeat && matches(desired.start.slice(0, 10), d, repeat)
      const edit = included ? repeat.exceptions?.[d] : undefined
      if (edit || (included && part?.parent && edit === undefined && part.fields)) {
        const event = { ...occurrence(desired, d), ...edit }
        await write(id + '/' + d, event, part?.fields ? part : undefined, false)
      } else if (part && (!part.parent || (included && edit === null))) await remove(part)
    }
  }

  for (const id of new Set([...local.keys(), ...masters.keys(), ...base.keys()])) {
    signal.throwIfAborted()
    const here = local.get(id)
    const there = remote.get(id)
    const copy = masters.get(id)
    if (here && (here.source !== 'personal' || !id.startsWith('personal-') || here.occurrence))
      throw new SyncError('Invalid Personal event.')
    if (id.startsWith('personal-google-') && !id.startsWith(scope)) continue
    if (blocked.has(id)) {
      if (here || base.has(id))
        issue ??= new SyncError(
          'A linked Google event is locked, has guests or uses an unsupported repeat rule.',
        )
      continue
    }
    if (copy) linked.add(copy.id)
    for (const part of parts.get(id)?.values() ?? []) linked.add(part.id)
    let original = base.get(id)
    if (!original && !there && id.startsWith('personal-google-')) continue
    if (!original && here && there && copy?.revision && !sameEvent(here, there)) {
      if ((await version(here)) === copy.revision) original = here
      else if ((await version(there)) === copy.revision) original = there
    }
    const merged = mergeEvent(original, here, there)
    let desired = merged.value
    if (merged.conflict) {
      if (resolution?.id === id && sameEvent(resolution.local, here) && sameEvent(resolution.remote, there))
        desired = resolution.use === 'local' ? here : there
      else {
        conflicts.push({ id, local: here, remote: there })
        continue
      }
    }
    try {
      if (!sameEvent(desired, there)) await apply(id, desired)
    } catch (e) {
      if (!(e instanceof SyncError) || ![400, 422].includes(e.status) || !desired) throw e
      issue ??= new SyncError('“' + desired.title + '” (' + desired.start.slice(0, 10) + ') · ' + e.message)
      continue
    }
    if (desired) {
      local.set(id, desired)
      base.set(id, desired)
    } else {
      local.delete(id)
      base.delete(id)
    }
  }
  signal.throwIfAborted()
  return { state, items: [...local.values()], conflicts, issue }
}
