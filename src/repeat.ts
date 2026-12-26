import { add, date, daysBetween, format, viewWindow } from './model.js'
import type { Pattern, PersonalEvent, Repeat, View } from './model.js'

const ordinal = (day: string) => Math.floor((Number(day.slice(8, 10)) - 1) / 7)
const isLast = (day: string) => add(day, 7).slice(0, 7) !== day.slice(0, 7)

export function repeatOptions(start: string): Partial<Record<Pattern, string>> {
  const weekday = format(start, { weekday: 'long' })
  const nth = ['first', 'second', 'third', 'fourth', 'fifth'][ordinal(start)]
  return {
    daily: 'Every day',
    weekly: 'Every ' + weekday,
    monthly: 'Monthly on day ' + date(start).getDate(),
    ordinal: 'Monthly on the ' + nth + ' ' + weekday,
    ...(isLast(start) && { last: 'Monthly on the last ' + weekday }),
    yearly: 'Yearly on ' + format(start, { month: 'long', day: 'numeric' }),
  }
}

export function matches(start: string, day: string, rule: Repeat) {
  if (day < start || (rule.until && day > rule.until)) return false
  switch (rule.pattern) {
    case 'daily':
      return true
    case 'yearly':
      return day.slice(5) === start.slice(5)
    case 'monthly':
      return day.slice(8) === start.slice(8)
    case 'weekly':
      return daysBetween(start, day) % 7 === 0
    case 'ordinal':
      return ordinal(day) === ordinal(start) && daysBetween(start, day) % 7 === 0
    case 'last':
      return isLast(day) && daysBetween(start, day) % 7 === 0
  }
}

export function occurrence(series: PersonalEvent, day: string): PersonalEvent {
  return {
    ...series,
    repeat: undefined,
    occurrence: { date: day, series },
    start: day + series.start.slice(10),
    end: add(day, daysBetween(series.start, series.end)) + series.end.slice(10),
  }
}

/** Search only the displayed dates and possible spillover from earlier starts. */
export function personalEvents(items: PersonalEvent[], key: string, view: View) {
  const window = viewWindow(key, view)
  const result: PersonalEvent[] = []
  for (const series of items) {
    const rule = series.repeat
    if (!rule) {
      result.push(series)
      continue
    }
    const start = series.start.slice(0, 10)
    const span = daysBetween(series.start, series.end) - Number(series.end.endsWith('T00:00'))
    const earliest = add(window.first, -span)
    for (let d = start > earliest ? start : earliest; d < window.until; d = add(d, 1)) {
      if (rule.until && d > rule.until) break
      if (rule.exceptions?.[d] === undefined && matches(start, d, rule)) result.push(occurrence(series, d))
    }
    // An edited occurrence can move into view from outside the search range.
    for (const [d, changes] of Object.entries(rule.exceptions ?? {})) {
      if (!changes || !matches(start, d, rule)) continue
      const item = { ...occurrence(series, d), ...changes }
      if (item.start < window.until + 'T00:00' && item.end > window.first + 'T00:00') result.push(item)
    }
  }
  return result
}

/** Keep unedited fields linked to the series, including after a drag or resize. */
export function changeOccurrence(series: PersonalEvent, item: PersonalEvent, remove: boolean) {
  const rule = series.repeat
  const day = item.occurrence?.date
  if (!rule || !day || !matches(series.start.slice(0, 10), day, rule)) throw Error('Series changed')
  const base = occurrence(series, day)
  const exceptions = { ...rule.exceptions }
  if (remove) exceptions[day] = null
  else {
    const changes: Partial<typeof base> = {}
    for (const key of ['title', 'location', 'notes'] as const) {
      if (item[key] !== base[key]) changes[key] = item[key]
    }
    if (item.start !== base.start || item.end !== base.end || item.allDay !== base.allDay) {
      changes.start = item.start
      changes.end = item.end
      changes.allDay = item.allDay
    }
    if (Object.keys(changes).length) exceptions[day] = changes
    else delete exceptions[day]
  }
  return { ...series, repeat: { ...rule, exceptions } }
}
