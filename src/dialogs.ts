import { providerNames, add, clock, fullDay, stamp } from './model.js'
import type { ImportedItem, Item } from './model.js'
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
      'Personal events stay in this browser. Clearing site data removes them. Google, Outlook and iCalendar subscriptions are optional and read only. Disconnecting clears the imported copies on this device.',
    ),
    el('p', '', 'Times use your device’s local clock. Weeks start on Monday.'),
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

export function editor(
  d: string,
  minute: number,
  save: (item: Item, remove: boolean) => Promise<void>,
  item?: Item,
) {
  show(item ? 'Edit event' : 'New event')
  const form = el('form')
  const cal = el('div', 'detail')
  cal.append(icon('calendar'), 'Personal · On this device')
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
    if (end.input.value === previous || end.input.value < start.input.value)
      end.input.value = start.input.value
    previous = start.input.value
  }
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
  const submit = el('button', 'primary solid', item ? 'Save changes' : 'Save event')
  const cancel = button('Cancel', 'plain', () => modal.close())
  actions.append(cancel, submit)
  async function commit(value: Item, remove = false) {
    try {
      submit.disabled = true
      await save(value, remove)
      modal.close()
    } catch {
      message.textContent = 'Could not save in this browser. Check site storage and try again.'
      submit.disabled = false
    }
  }
  if (item) {
    const del = button('Delete', 'danger', () => {
      if (confirm('Delete “' + item.title + '” on ' + fullDay(item.start) + '?')) void commit(item, true)
    })
    actions.prepend(del)
  }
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
    void commit({
      id: item?.id ?? 'personal-' + crypto.randomUUID(),
      source: 'personal',
      title: label,
      start: startAt,
      end: endAt,
      allDay: box.checked,
      location: location.input.value.trim(),
      notes: text.value.trim(),
    })
  }
  let map = eventMap(location.input.value)
  location.input.oninput = () => {
    const next = eventMap(location.input.value)
    map.replaceWith(next)
    map = next
  }
  form.append(cal, title.wrap, whole, dates, location.wrap, map, notes, message, actions)
  modal.append(form)
  title.input.focus()
}
