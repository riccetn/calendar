import { add, changeMonth, date, editable, first, format, fullDay, monday, range, today } from './model.js'
import type { Item, PersonalEvent, View } from './model.js'
import { personalEvents } from './repeat.js'
import { button, el, get, icon, iconButton } from './dom.js'
import { agenda, month, updateMarker, week, weekNumber } from './views.js'
import { editor, importedDetails, info, modal } from './dialogs.js'
import { google } from './google-ui.js'
import { outlook } from './outlook-ui.js'
import { setupFeeds } from './ics-ui.js'
import { serverSettings } from './server-ui.js'
import { setupSync } from './sync-ui.js'
import { SyncError } from './sync.js'
import { openStore, readAll, writePersonal } from './store.js'
import { installTheme } from './shared-ui.js'

installTheme('calendar-theme')
const mobile = matchMedia('(max-width: 720px)')
const compact = matchMedia('(max-width: 1030px)')
const side = get('sidebar')
const drawer = get<HTMLDialogElement>('drawer')
const content = get('content')
const choice = get<HTMLSelectElement>('view-choice')
const personal = get<HTMLInputElement>('personal')
const storage = get('storage')
let key = today()
let miniKey = key
let view: View = mobile.matches ? 'agenda' : 'week'
let db: IDBDatabase | undefined
let items: PersonalEvent[] = []
type Sync = Awaited<ReturnType<typeof setupSync>>
const sources: Sync['events'][] = []
let googleSync: Sync | undefined
const changes = typeof BroadcastChannel === 'function' ? new BroadcastChannel('calendar-personal') : undefined
let timer = 0

function notify(text: string) {
  get('status').textContent = text
  clearTimeout(timer)
  timer = window.setTimeout(() => (get('status').textContent = ''), 3500)
}

function renderMini() {
  const box = get('mini')
  const header = el('div', 'mini-header')
  function shift(n: number) {
    miniKey = changeMonth(miniKey, n)
    renderMini()
  }
  header.append(
    el('h2', '', format(miniKey, { month: 'long', year: 'numeric' })),
    iconButton('prev', 'Previous month', () => shift(-1)),
    iconButton('next', 'Next month', () => shift(1)),
  )
  const grid = el('div', 'mini-grid')
  const days = range(monday(first(miniKey)), 42)
  grid.append(el('span', 'week-column', 'Wk'))
  for (const d of days.slice(0, 7)) grid.append(el('span', '', format(d, { weekday: 'narrow' })))
  if (days[35] >= first(changeMonth(miniKey, 1))) days.length = 35
  for (const [i, d] of days.entries()) {
    if (i % 7 === 0) grid.append(weekNumber(d))
    const b = button(String(date(d).getDate()), '', () => {
      drawer.close()
      navigate(d, view === 'month' ? 'agenda' : view)
    })
    b.setAttribute('aria-label', format(d, { dateStyle: 'full' }))
    b.title = fullDay(d)
    if (d.slice(0, 7) !== miniKey.slice(0, 7)) b.classList.add('outside')
    if (view === 'week' && monday(d) === monday(key)) {
      b.classList.add('selected-range')
      if (i % 7 === 0) b.classList.add('left')
      if (i % 7 === 6) b.classList.add('right')
    }
    const label = el('span', '', b.textContent!)
    if (d === today()) label.setAttribute('aria-current', 'date')
    if (d === key && d !== today()) label.classList.add('picked')
    b.replaceChildren(label)
    grid.append(b)
  }
  box.replaceChildren(header, grid)
}

function period() {
  if (view === 'month' || mobile.matches) return format(key, { month: 'long', year: 'numeric' })
  const start = view === 'week' ? monday(key) : key
  const end = add(start, 6)
  const otherYear = start.slice(0, 4) !== end.slice(0, 4)
  const otherMonth = start.slice(0, 7) !== end.slice(0, 7)
  const width = innerWidth < 1180 || otherMonth ? 'short' : 'long'
  return (
    format(start, { month: width, day: 'numeric', year: otherYear ? 'numeric' : undefined }) +
    ' – ' +
    (otherMonth
      ? format(end, { month: width, day: 'numeric', year: 'numeric' })
      : date(end).getDate() + ', ' + date(end).getFullYear())
  )
}

function navigate(d: string, next: View = view) {
  key = miniKey = d
  view = next
  render()
}

async function savePersonal(item: PersonalEvent, remove = false, before?: Item) {
  await writePersonal(db!, item, remove, before?.source === 'personal' ? before : undefined)
  items = await readAll(db!)
  if (!remove) personal.checked = true
  changes?.postMessage('changed')
  googleSync?.personalChanged()
}

function newEvent(d = key, minute?: number, item?: Item) {
  if (!db) return notify('Enable site storage to edit Personal events.')
  drawer.close()
  const now = new Date()
  const start =
    d === today() ? Math.min(1410, (now.getHours() * 2 + (now.getMinutes() < 30 ? 1 : 2)) * 30) : 540
  editor(
    d,
    minute ?? start,
    async (value, remove, googleId) => {
      if (googleId) {
        if (!googleSync) throw new SyncError('Reconnect Google to save changes.')
        await googleSync.save(googleId, value, remove, item?.source === 'google' ? item : undefined)
      } else await savePersonal({ ...value, source: 'personal' }, remove, item)
      const target = value.start.slice(0, 10)
      const sameSeries =
        item?.source === 'personal' &&
        item.occurrence &&
        value.repeat &&
        item.occurrence.series.start.slice(0, 10) === target
      if (!remove && !sameSeries && (target !== key || view === 'week')) {
        navigate(target)
        const event = Array.from(content.querySelectorAll<HTMLElement>('.event')).find(
          (b) =>
            b.dataset.id ===
              (googleId && !item ? JSON.stringify(['google', googleId, value.id]) : value.id) &&
            b.dataset.start === value.start,
        )
        event?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      } else render(true)
      notify(remove ? 'Event deleted' : googleId ? 'Saved to Google Calendar' : 'Saved on this device')
    },
    item,
    googleSync?.options(item),
  )
}

const actions = {
  pick: (d: string) => navigate(d, 'agenda'),
  create: newEvent,
  open: (item: Item) =>
    item.source !== 'personal' && !editable(item)
      ? importedDetails(item)
      : newEvent(item.start.slice(0, 10), undefined, item),
  async drop(value: Item, original: Item) {
    if (!db || !editable(value)) return notify('This event is read only.')
    try {
      if (value.source === 'google' && original.source === 'google' && googleSync) {
        await googleSync.save(value.calendarId, value, false, original)
        return notify('Saved to Google Calendar')
      }
      if (value.source !== 'personal') return
      await savePersonal(value, false, original)
      render(true)
      notify(value.occurrence ? 'Only this occurrence updated' : 'Event updated')
    } catch (e) {
      notify(e instanceof SyncError ? e.message : 'Unable to save the change. Check site storage.')
    }
  },
}
const views = { week, month, agenda }

function render(keepScroll = false) {
  const left = content.scrollLeft
  const old = content.querySelector('.hours, .agenda-list')?.scrollTop
  const visible = [
    ...(personal.checked ? personalEvents(items, key, view) : []),
    ...sources.flatMap((events) => events(key, view)),
  ]
  get('period').textContent = period()
  choice.value = view
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
    b.setAttribute('aria-pressed', String(b.dataset.view === view))
  }
  renderMini()
  content.replaceChildren(views[view](key, visible, actions))
  const hours = content.querySelector<HTMLElement>('.hours')
  if (hours) {
    hours.scrollTop =
      keepScroll && old !== undefined ? old : (hours.firstElementChild!.clientHeight * 7.75) / 24
    if (keepScroll) content.scrollLeft = left
    else if (mobile.matches) {
      const col = hours.querySelector<HTMLElement>('.day-column.today')
      if (col) col.scrollIntoView({ inline: 'center', block: 'nearest' })
    }
  } else if (keepScroll && old !== undefined && view === 'agenda') {
    content.querySelector('.agenda-list')!.scrollTop = old
  }
  updateMarker()
}

function step(n: number) {
  navigate(view === 'month' ? changeMonth(key, n) : add(key, 7 * n))
}
function placeSidebar() {
  drawer.close()
  if (compact.matches) {
    drawer.replaceChildren(
      iconButton('close', 'Close calendars', () => drawer.close()),
      side,
    )
  } else document.body.prepend(side)
}
const commands: Record<string, () => void> = {
  new: () => newEvent(),
  prev: () => step(-1),
  next: () => step(1),
  today: () => navigate(today()),
  drawer: () => drawer.showModal(),
  server: () => {
    drawer.close()
    serverSettings()
  },
  info: () => {
    drawer.close()
    info()
  },
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-action]')) {
  const name = b.dataset.action!
  if (
    name === 'prev' ||
    name === 'next' ||
    name === 'new' ||
    name === 'server' ||
    name === 'info' ||
    (name === 'drawer' && b.classList.contains('icon'))
  )
    b.prepend(icon(name))
  b.onclick = commands[name]
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]'))
  b.onclick = () => navigate(key, b.dataset.view as View)
choice.onchange = () => navigate(key, choice.value as View)
for (const dialog of [modal, drawer]) {
  dialog.onclick = (e) => {
    const r = dialog.getBoundingClientRect()
    if (
      e.target === dialog &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
      dialog.close()
  }
}
compact.onchange = placeSidebar
mobile.onchange = () => render(true)
placeSidebar()
document.querySelector('.check')!.append(icon('check'))
personal.onchange = () => render(true)

function storageNotice(message: string) {
  storage.hidden = false
  storage.textContent = message
}

try {
  db = await openStore(() => storageNotice('Close other Calendar tabs to finish updating your calendar.'))
  db.onversionchange = () => {
    db?.close()
    db = undefined
    storageNotice('Calendar has been updated. Reload this tab to continue.')
  }
  items = await readAll(db)
  storage.hidden = true
} catch {
  db = undefined
  storageNotice('Cannot access your events. Allow site storage and reload this page to use Calendar.')
}
render()
if (db) {
  if (changes)
    changes.onmessage = async () => {
      if (!db) return
      items = await readAll(db)
      googleSync?.personalChanged()
      render(true)
    }
  for (const provider of [google, outlook]) {
    try {
      const source = await setupSync(
        provider,
        db,
        () => render(true),
        async () => {
          if (db) items = await readAll(db)
        },
      )
      if (provider.id === 'google') googleSync = source
      sources.push(source.events)
    } catch {
      get(provider.id).textContent = 'Could not load ' + provider.title + '. Reload to try again.'
    }
  }
  try {
    sources.push(await setupFeeds(db, () => render(true)))
  } catch {
    get('ics').textContent = 'Could not load iCalendar subscriptions. Reload to try again.'
  }
  render(true)
}
let current = today()
setInterval(() => {
  if (current !== today()) {
    current = today()
    render(true)
  } else updateMarker()
}, 30000)
