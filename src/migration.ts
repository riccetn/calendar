import { daysBetween, monday } from './model.js'
import type { Item } from './model.js'

export type LegacyItem = Omit<Item, 'source'> & { source: 'personal' | 'google' | 'outlook' }

// Version 1 generated IDs from the original start time. User-created IDs
// contain a UUID, even if the user entered the exact same event details.
function generatedId(row: LegacyItem) {
  return row.id === row.source + '-' + row.start && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(row.start)
}

function unchangedPersonal(row: LegacyItem, firstMonday: string | undefined) {
  if (row.allDay || row.notes !== '' || !row.end.startsWith(row.start.slice(0, 11))) return false
  const weekday = daysBetween(monday(row.start), row.start)
  // The original 17-week window began eight weeks before first use.
  const week = firstMonday ? daysBetween(firstMonday, monday(row.start)) / 7 - 8 : undefined
  const matches = (title: string, location = '') => row.title === title && row.location === location
  switch (weekday + ' ' + row.start.slice(11) + ' ' + row.end.slice(11)) {
    case '0 12:00 13:00':
      return matches('Swim', 'City pool')
    case '1 08:30 09:30':
      return matches('Morning run', 'Riverside Park')
    case '2 08:30 09:30':
      return week === undefined
        ? matches('Dentist') || matches('Yoga')
        : matches(week % 3 === 0 ? 'Dentist' : 'Yoga')
    case '2 16:00 17:30':
      return matches('Piano practice')
    case '3 09:00 10:30':
      return matches('Writing')
    case '4 13:30 14:30':
      return week === undefined
        ? matches('Groceries') || matches('Pack bags')
        : matches(week % 2 ? 'Groceries' : 'Pack bags')
    default:
      return false
  }
}

export function obsoleteIds(rows: LegacyItem[]): string[] {
  const generated = rows.filter(generatedId)
  // Read-only calendars always covered the entire original window.
  const weeks = new Set(generated.filter((row) => row.source !== 'personal').map((row) => monday(row.start)))
  const firstMonday = weeks.size === 17 ? [...weeks].sort()[0] : undefined
  return generated
    .filter(
      (row) =>
        row.source === 'google' ||
        row.source === 'outlook' ||
        (row.source === 'personal' && unchangedPersonal(row, firstMonday)),
    )
    .map((row) => row.id)
}
