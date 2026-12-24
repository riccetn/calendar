import {
  providerNames,
  changeMonth,
  clock,
  date,
  eventsFor,
  first,
  format,
  fullDay,
  isoWeek,
  layout,
  monday,
  pad,
  range,
  stamp,
  timeLabel,
  today,
} from './model.js'
import type { Item } from './model.js'
import { button, el, icon } from './dom.js'
import { enableDrag } from './drag.js'

export interface Actions {
  pick: (key: string) => void
  create: (key: string, minute?: number) => void
  open: (item: Item) => void
  drop: (item: Item) => Promise<void>
}
const zone = () =>
  Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
    .formatToParts(new Date())
    .find((p) => p.type === 'timeZoneName')?.value
const short = (key: string) => format(key, { weekday: 'short' })
const num = (key: string) => String(date(key).getDate())

export function weekNumber(key: string, prefix = '') {
  const { week, year } = isoWeek(key)
  const n = el('span', 'week-number', prefix + pad(week))
  n.title = 'ISO week ' + week + ' of ' + year
  n.setAttribute('aria-label', n.title)
  return n
}

function card(item: Item, style: string, actions: Actions) {
  const b = button('', 'event ' + style, () => actions.open(item))
  b.dataset.id = item.id
  b.dataset.start = item.start
  b.title = item.title + ' · ' + timeLabel(item)
  const repeating = item.source === 'personal' && item.occurrence
  if (repeating) b.title += ' · Repeating event'
  if (item.source !== 'personal') {
    b.dataset.color = { google: 'green', outlook: 'blue', ics: 'amber' }[item.source]
    b.title += ' · ' + item.calendarName + ' · ' + providerNames[item.source] + ' · Read only'
  }
  b.setAttribute('aria-label', b.title)
  const title = el('strong', '', item.title)
  if (style === 'timed' || style === 'agenda-entry') {
    const line = el('span', 'card-line')
    if (item.source !== 'personal') line.append(icon('lock'))
    if (repeating) line.append(icon('repeat'))
    const source =
      item.source !== 'personal'
        ? item.calendarName + ' · ' + providerNames[item.source] + ' · Read only'
        : item.location || 'Personal'
    line.append(el('span', '', style === 'timed' ? timeLabel(item) : source))
    b.append(title, line)
  } else {
    if (item.source !== 'personal') b.append(icon('lock'))
    if (repeating) b.append(icon('repeat'))
    if (!item.allDay) b.append(el('span', 'small-time', clock(item.start)))
    b.append(title)
  }
  return b
}

function strip(days: string[], selected: string, actions: Actions) {
  const row = el('div', 'date-strip')
  for (const key of days) {
    const b = button('', 'day-head', () => actions.pick(key))
    b.dataset.day = key
    const n = el('span', 'date-number', num(key))
    if (key === today()) n.setAttribute('aria-current', 'date')
    if (key === selected) b.classList.add('selected')
    b.setAttribute('aria-label', fullDay(key))
    b.append(el('span', 'weekday', short(key)), n)
    row.append(b)
  }
  return row
}

export function week(key: string, items: Item[], actions: Actions) {
  const days = range(monday(key), 7)
  const wrap = el('div', 'week')
  const header = strip(days, key, actions)
  const gutter = el('span', 'gutter week-label')
  gutter.append(weekNumber(key, 'W'), el('span', '', zone()))
  header.prepend(gutter)
  const all = el('div', 'all-day')
  const label = el('span', 'gutter', 'All day')
  all.append(label)
  for (const item of items.filter(
    (i) => i.allDay && i.end > stamp(days[0]) && i.start < stamp(days[6], 1440),
  )) {
    const firstDay = days.findIndex((d) => stamp(d, 1440) > item.start)
    const last = days.filter((d) => stamp(d) < item.end).length
    const b = card(item, 'banner', actions)
    b.style.gridColumn = firstDay + 2 + ' / ' + (last + 2)
    enableDrag(b, item, 'banner', days[firstDay], actions.drop, days[6])
    all.append(b)
  }
  const body = el('div', 'hours')
  const grid = el('div', 'timeline')
  const labels = el('div', 'labels')
  for (let h = 1; h < 24; h++) {
    const text = el('span', '', clock(stamp(key, h * 60)))
    text.style.top = (h / 24) * 100 + '%'
    labels.append(text)
  }
  grid.append(labels)
  for (const [i, d] of days.entries()) {
    const col = el(
      'section',
      'day-column calendar-cell' + (i > 4 ? ' weekend' : '') + (d === today() ? ' today' : ''),
    )
    col.dataset.day = d
    col.setAttribute('aria-label', fullDay(d))
    const slot = button('', 'slot', () => actions.create(d))
    slot.setAttribute('aria-label', 'New event on ' + fullDay(d))
    slot.onclick = (event) => {
      const rect = slot.getBoundingClientRect()
      const minute = event.detail
        ? Math.min(1410, Math.floor(((event.clientY - rect.top) / rect.height) * 48) * 30)
        : 540
      actions.create(d, minute)
    }
    col.append(slot)
    for (const s of layout(
      eventsFor(items, d).filter((e) => !e.allDay),
      d,
    )) {
      const b = card(s.item, 'timed', actions)
      b.style.top = 'calc(' + s.start / 14.4 + '% + 2px)'
      b.style.height = 'max(18px, calc(' + (s.end - s.start) / 14.4 + '% - 5px))'
      b.style.left = 'calc(' + (100 * s.column) / s.count + '% + 4px)'
      b.style.width = 'calc(' + 100 / s.count + '% - 8px)'
      if (s.end - s.start < 50) b.classList.add('short')
      enableDrag(b, s.item, 'timed', d, actions.drop)
      col.append(b)
    }
    if (d === today()) col.append(el('div', 'now marker'))
    grid.append(col)
  }
  body.append(grid)
  wrap.append(header, all, body)
  return wrap
}

export function month(key: string, items: Item[], actions: Actions) {
  const start = monday(first(key))
  const end = first(changeMonth(key, 1))
  const days = range(start, 42)
  while (days.length > 28 && days[days.length - 7] >= end) days.splice(-7)
  const grid = el('div', 'month')
  grid.style.gridTemplateRows = '32px repeat(' + days.length / 7 + ', minmax(0,1fr))'
  grid.append(el('span', 'weekday', 'Wk'))
  for (const d of days.slice(0, 7)) grid.append(el('span', 'weekday', short(d)))
  for (const [i, d] of days.entries()) {
    if (i % 7 === 0) grid.append(weekNumber(d))
    const list = eventsFor(items, d)
    const cell = el('section', 'month-cell calendar-cell')
    cell.dataset.day = d
    if (d.slice(0, 7) !== key.slice(0, 7)) cell.classList.add('outside')
    if (d === today()) cell.classList.add('today')
    const n = button(num(d), 'date-number', () => actions.pick(d))
    n.setAttribute('aria-label', fullDay(d) + ', ' + list.length + ' events')
    if (d === today()) n.setAttribute('aria-current', 'date')
    cell.append(n)
    const compact = matchMedia('(max-width: 720px)').matches
    const maximum = compact ? 0 : innerHeight < 760 ? 1 : 2
    for (const item of list.slice(0, maximum)) {
      const b = card(item, 'month-entry', actions)
      enableDrag(b, item, 'month', d, actions.drop)
      cell.append(b)
    }
    if (list.length > maximum)
      cell.append(
        button(
          compact ? String(list.length) + ' events' : '+' + (list.length - maximum) + ' more',
          'more',
          () => actions.pick(d),
        ),
      )
    cell.onclick = (e) => {
      if (e.target === cell) {
        if (compact) actions.pick(d)
        else actions.create(d)
      }
    }
    grid.append(cell)
  }
  return grid
}

export function agenda(key: string, items: Item[], actions: Actions) {
  const wrap = el('div', 'agenda')
  wrap.append(strip(range(monday(key), 7), key, actions))
  const list = el('div', 'agenda-list')
  for (const d of range(key, 7)) {
    const section = el('section', 'agenda-day')
    section.dataset.day = d
    const heading = el('h2', '', fullDay(d))
    const meta = el('span', 'secondary')
    meta.append(weekNumber(d, 'W'), ' · ' + zone())
    heading.append(meta)
    section.append(heading)
    const entries = eventsFor(items, d)
    if (!entries.length)
      section.append(button('No events · Add event', 'link empty', () => actions.create(d)))
    for (const item of entries) {
      const row = el('div', 'agenda-row')
      const when = el('div', 'when', item.allDay ? 'All day' : clock(item.start))
      if (!item.allDay) when.append(el('span', 'secondary', clock(item.end)))
      const b = card(item, 'agenda-entry', actions)
      enableDrag(b, item, 'agenda', d, actions.drop)
      row.append(when, b)
      section.append(row)
    }
    list.append(section)
  }
  wrap.append(list)
  return wrap
}

export function updateMarker() {
  const line = document.querySelector<HTMLElement>('.marker')
  const now = new Date()
  if (line) {
    line.style.top = (now.getHours() * 60 + now.getMinutes()) / 14.4 + '%'
    line.title = pad(now.getHours()) + ':' + pad(now.getMinutes())
  }
}
