import { providerNames, add, clock, daysBetween, fullDay, stamp } from './model.js'
import type { ImportedItem, Item, Pattern, PersonalEvent, Repeat } from './model.js'
import { SyncError } from './sync.js'
import type { Calendar } from './sync.js'
import { repeatOptions } from './repeat.js'
import { button, el, get, icon, iconButton } from './dom.js'
import { eventMap } from './maps.js'

export const modal = get<HTMLDialogElement>('modal')
export function show(title: string) {
  const h = el('h2', '', title)
  h.id = 'modal-heading'
  const head = el('div', 'modal-head')
  head.append(
    h,
    iconButton('close', 'Close', () => modal.close()),
  )
  modal.replaceChildren(head)
  if (!modal.open) modal.showModal()
  else head.querySelector('button')?.focus()
}

export function info() {
  show('About Calendar')
  modal.append(
    el(
      'p',
      '',
      'Personal events are saved in this browser. Clearing site data removes them. You can sync Personal both ways with a Google calendar. Edits and deletions apply to both. Outlook and iCalendar are read only.',
    ),
    el('p', '', 'Times use your device’s local clock. Weeks start on Monday.'),
    el(
      'p',
      '',
      'Choose a start date to see repeat options. Dragging a repeating event changes just that occurrence. Open it and choose Edit series to change all dates.',
    ),
    el(
      'p',
      '',
      'Drag events to move them, or drag their edges to resize. In Agenda, drag the dotted grip to another day. Tap an event for exact times.',
    ),
  )
}

export function importedDetails(item: ImportedItem) {
  const provider = providerNames[item.source]
  show(item.title)
  const start = item.start.slice(0, 10)
  const end = item.allDay ? add(item.end, -1) : item.end.slice(0, 10)
  const source = el('div', 'detail')
  source.append(icon('lock'), item.calendarName + ' · ' + provider + ' · Read only')
  const date = (key: string) => new Date(key + 'T12:00').toLocaleDateString('en-GB', { dateStyle: 'medium' })
  const span =
    date(start) +
    (item.allDay ? '' : ' · ' + clock(item.start)) +
    (start !== end ? ' – ' + date(end) : '') +
    (item.allDay ? ' · All day' : (start === end ? ' – ' : ' · ') + clock(item.end))
  modal.append(source, el('p', '', span))
  if (item.location) modal.append(el('p', '', item.location), eventMap(item.location))
  modal.append(
    el(
      'p',
      'secondary',
      item.source === 'ics'
        ? 'Edit this event in the original calendar.'
        : 'Edit this event in ' + provider + '.',
    ),
  )
}

function field(label: string, type: string, value: string) {
  const wrap = el('label', 'field', label)
  const input = el('input')
  input.type = type
  input.value = value
  wrap.append(input)
  return { wrap, input }
}

// Native time controls may display AM/PM regardless of the document locale.
function timeField(label: string, value: string) {
  const result = field(label, 'text', value)
  const { input } = result
  input.inputMode = 'numeric'
  input.placeholder = 'HH:MM'
  input.title = '24-hour time, e.g. 16:30'
  input.pattern = '([01][0-9]|2[0-3]):[0-5][0-9]'
  input.maxLength = 5
  input.oninput = () => {
    const digits = input.value.replace(':', '')
    if (/^[0-9]{4}$/.test(digits) && !input.value.includes(':')) {
      input.value = digits.slice(0, 2) + ':' + digits.slice(2)
    }
  }
  input.onblur = () => {
    input.value = input.value.replace(/^([0-9]):?([0-9]{2})$/, '0$1:$2')
  }
  return result
}

function repeatFields(start: HTMLInputElement, rule?: Repeat) {
  const wrap = el('label', 'field', 'Repeat')
  const select = el('select')
  wrap.append(select)
  const until = field('Repeat until (optional)', 'date', rule?.until ?? '')
  until.input.max = start.max
  function toggle() {
    until.wrap.hidden = until.input.disabled = !select.value
  }
  function update(pattern = select.value) {
    if (!start.value || !start.validity.valid) return
    until.input.min = start.value
    select.replaceChildren(new Option('Does not repeat', ''))
    for (const [value, label] of Object.entries(repeatOptions(start.value))) {
      select.add(new Option(label, value))
    }
    select.value = pattern === 'last' && !select.querySelector('[value="last"]') ? 'ordinal' : pattern
    toggle()
  }
  update(rule?.pattern)
  start.addEventListener('change', () => update())
  select.onchange = toggle
  function value(): Repeat | undefined {
    if (!select.value) return
    const repeat: Repeat = { pattern: select.value as Pattern }
    if (until.input.value) repeat.until = until.input.value
    return repeat
  }
  return { wrap, until: until.wrap, value }
}

export function editor(
  d: string,
  minute: number,
  save: (item: Omit<PersonalEvent, 'source'>, remove: boolean, googleId?: string) => Promise<void>,
  item?: Item,
  options?: { calendars: Calendar[]; target?: string },
) {
  const local = item?.source === 'personal' ? item : undefined
  const remote = item?.source === 'google' ? item : undefined
  const series = local?.occurrence?.series
  const single = series || remote?.google?.series
  show(single ? 'Edit this occurrence' : local?.repeat ? 'Edit series' : item ? 'Edit event' : 'New event')
  const form = el('form')
  const personal = options?.target
    ? 'Personal · Two-way sync · ' + options.target
    : 'Personal · On this device'
  const destination = el('select')
  if (!item && options?.calendars.length) {
    const field = el('label', 'field', 'Calendar')
    destination.add(new Option(personal, ''))
    for (const cal of options.calendars) destination.add(new Option('Google · ' + cal.name, cal.id))
    field.append(destination)
    form.append(field)
  } else {
    const cal = el('div', 'detail')
    cal.append(icon('calendar'), remote ? 'Google · ' + remote.calendarName : personal)
    form.append(cal)
  }
  if (series?.repeat) {
    const summary = el('div', 'series-summary')
    let dirty = false
    form.oninput = () => (dirty = true)
    summary.append(
      icon('repeat'),
      el('span', '', repeatOptions(series.start)[series.repeat.pattern]),
      button('Edit series', 'link', () => {
        if (!dirty || confirm('Discard changes to this occurrence and edit the series?'))
          editor(d, minute, save, series, options)
      }),
    )
    form.append(summary)
  }
  const title = field('Title', 'text', item?.title ?? '')
  title.input.placeholder = 'Add a title'
  title.input.required = true
  title.input.maxLength = 160
  const whole = el('label', 'all-check', 'All day')
  const box = el('input')
  box.type = 'checkbox'
  box.checked = item?.allDay ?? false
  whole.prepend(box)
  const a = item?.start ?? stamp(d, minute)
  const b = item?.end ?? stamp(d, minute + 60)
  const start = field('Start date', 'date', a.slice(0, 10))
  const end = field('End date', 'date', box.checked ? add(b, -1) : b.slice(0, 10))
  const from = timeField('Start time', box.checked ? '09:00' : clock(a))
  const to = timeField('End time', box.checked ? '10:00' : clock(b))
  const dates = el('div', 'date-fields')
  dates.append(start.wrap, from.wrap, end.wrap, to.wrap)
  for (const f of [start, end, from, to]) f.input.required = true
  for (const f of [start, end]) {
    f.input.min = '1000-01-01'
    f.input.max = '9998-12-31'
  }
  let previous = start.input.value
  start.input.onchange = () => {
    if (!start.input.value || !start.input.validity.valid) return
    const span = end.input.value ? Math.max(0, daysBetween(previous, end.input.value)) : 0
    end.input.value = add(start.input.value, span)
    previous = start.input.value
  }
  const repeat = series || remote ? undefined : repeatFields(start.input, local?.repeat)
  function toggle() {
    for (const f of [from, to]) f.wrap.hidden = f.input.disabled = box.checked
    dates.classList.toggle('whole', box.checked)
  }
  toggle()
  box.onchange = toggle
  const location = field('Location', 'text', item?.location ?? '')
  const notes = el('label', 'field', 'Notes')
  const text = el('textarea')
  text.value = item?.notes ?? ''
  text.rows = 2
  notes.append(text)
  const actions = el('div', 'dialog-actions')
  const message = el('p', 'error')
  message.setAttribute('role', 'alert')
  const submit = el(
    'button',
    'btn primary',
    local?.repeat ? 'Save series' : item ? 'Save changes' : 'Save event',
  )
  const cancel = button('Cancel', '', () => modal.close())
  actions.append(cancel, submit)
  const googleId = () => remote?.calendarId || destination.value || undefined
  async function commit(value: Omit<PersonalEvent, 'source'>, remove = false) {
    if (submit.disabled) return
    const controls = form.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      'input:enabled, select:enabled, textarea:enabled, button:enabled',
    )
    try {
      controls.forEach((element) => (element.disabled = true))
      await save(value, remove, googleId())
      if (form.isConnected) modal.close()
    } catch (e) {
      message.textContent =
        e instanceof SyncError
          ? e.message
          : 'Could not save in this browser. Check site storage and try again.'
      controls.forEach((element) => (element.disabled = false))
    }
  }
  if (item) {
    const del = button('Delete', 'danger', () => {
      const question = local?.repeat
        ? 'Delete the entire series “' + item.title + '”, including all edited occurrences?'
        : 'Delete “' + item.title + '” on ' + fullDay(item.start) + (single ? ' only?' : '?')
      const google = remote
        ? ' This deletes it from Google Calendar.'
        : options?.target
          ? ' This also removes the Google copy.'
          : ''
      if (confirm(question + google)) void commit(item, true)
    })
    actions.prepend(del)
  }
  const uuid = crypto.randomUUID()
  form.onsubmit = (event) => {
    event.preventDefault()
    const label = title.input.value.trim()
    const startAt = start.input.value + 'T' + (box.checked ? '00:00' : from.input.value)
    const endAt = box.checked ? stamp(add(end.input.value, 1)) : end.input.value + 'T' + to.input.value
    if (!label) {
      message.textContent = 'Please enter a title.'
      title.input.focus()
      return
    }
    if (endAt <= startAt) {
      message.textContent = 'The event must end after it starts.'
      return
    }
    const rule = repeat?.value()
    if (local?.repeat) {
      if (!rule) {
        if (!confirm('Stop repeating and keep only the event on ' + fullDay(startAt) + '?')) return
      } else if (local.repeat.pattern === rule.pattern && local.start.slice(0, 10) === start.input.value) {
        rule.exceptions = local.repeat.exceptions
      } else if (
        Object.keys(local.repeat.exceptions ?? {}).length &&
        !confirm('Changing the schedule will reset all edited and skipped occurrences. Continue?')
      )
        return
    }
    void commit({
      id: item?.id ?? (googleId() ? uuid.replaceAll('-', '') : 'personal-' + uuid),
      ...(rule && { repeat: rule }),
      ...(local?.occurrence && { occurrence: local.occurrence }),
      title: label,
      start: startAt,
      end: endAt,
      allDay: box.checked,
      location: remote ? location.input.value : location.input.value.trim(),
      notes: remote ? text.value : text.value.trim(),
    })
  }
  let map = eventMap(location.input.value)
  location.input.oninput = () => {
    const next = eventMap(location.input.value)
    map.replaceWith(next)
    map = next
  }
  form.append(title.wrap, whole, dates)
  if (repeat) form.append(repeat.wrap, repeat.until)
  form.append(location.wrap, map, notes, message, actions)
  modal.append(form)
  title.input.focus()
}
