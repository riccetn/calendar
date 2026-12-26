# Using the calendar

[Design guide](../README.md) · [DOM rendering](rendering.md) · [Storage](architecture.md) · [Sync](sync.md)

A user checking Wednesday should see that the dentist appointment belongs to Personal, the team check-in comes from Outlook and lunch comes from Google. With Google editing enabled, both the appointment and an unlocked lunch can be rescheduled here.

## Light and dark themes

Choose System, Light or Dark in the sidebar or Calendars drawer. System follows changes to the device setting, even with an editor open. The focused date, scroll position and unsaved text stay in place.

Calendar uses the same warm grays, vermilion accent, Inter text and Archivo headings as Audiobook Catalog. Personal events use vermilion, Google uses green, Outlook uses blue and iCalendar subscriptions use amber. The layout sketches below show the earlier colors.

## Week on desktop

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="week-dark.svg">
  <img src="week.svg" alt="Desktop week view showing three calendars, a source key, a current-time marker and a sync control">
</picture>

**Navigation.** Open at today in the browser's time zone. Previous and Next move one visible period. Today returns to the current date. The mini month highlights the displayed week. Switching between Week, Month and Agenda preserves the focused date. Show ISO week numbers in each view and the mini month. Weeks start on Monday. Use a 24-hour clock throughout, including event forms.

**Reading a week.** Use CSS Grid for the seven day columns and sticky weekday headings. Keep the all-day lane visible as hours scroll. Mark the current time on today's column only. Clip multi-day items at week edges with continuation indicators. Lay overlapping timed events in adjacent lanes, sorted by start and then duration. If labels no longer fit, offer a count that opens the complete day agenda. Keep short events operable without obscuring their neighbors.

**Month.** Show all-day items first, then timed events. Display up to three rows per date where space permits. A “+3 more” button opens that date in Agenda. Selecting an empty date focuses it for New event.

**Source key.** The sidebar pairs each calendar name with its source. Use a lock on read-only cards and include provider and read-only state in their accessible names. Allow a local color preference per calendar.

## Agenda on a phone

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="agenda-dark.svg">
  <img src="agenda.svg" alt="Phone agenda for June 10 and 11 with explicit provider and read-only labels">
</picture>

Below 720 CSS pixels, default to Agenda. Use a date strip, a chronological list grouped by day and a bottom bar for Calendars, view selection and New event. Selecting a date scrolls to its heading. Offer previous and next weeks through the date picker as well as swipe. Month uses a compact day count and opens the agenda on selection. Show details and forms in a full-height sheet. At intermediate widths, collapse the sidebar into the Calendars drawer before compressing the time grid.

## Create and change events

Drag the body of a Personal event in Week to move it. Drag the top or bottom edge to change a timed event in 15-minute steps. Month cards and all-day bars use left and right handles for changing dates. In Agenda, use the dotted grip to move between dates. Show the proposed interval while dragging. Commit on a valid drop and leave the original intact on Escape, cancellation or an invalid drop. The editor provides an equivalent keyboard path.

1. **Start locally.** On first launch, show an empty Personal calendar with “Add your first event” and “Connect a calendar”. Sign-in is optional. Explain storage on this browser before the first save.
2. **Choose a time.** Select an empty slot or New event. Default to the selected slot or the next half hour on the focused date, with a one-hour duration. Default to Personal, show its Google destination if enabled, and offer direct creation on writable Google calendars. Offer title, start, end, time zone, all-day switch, optional location and notes.
3. **Save.** Require a nonblank title and positive duration. For all-day events show an inclusive last day and store the following date as the exclusive end. Explain invalid or repeated local times inline. Keep the form open with its values on any error. Close and announce “Saved on this device” only after the transaction commits.
4. **Open an event.** Show date, time, zone, calendar and location when available. Personal and editable Google events offer Edit and Delete. Confirm deletion by title and date. Omit change, delete, drag, resize and RSVP actions for locked events.

Personal events can repeat daily, weekly, monthly or yearly. The first date determines the weekday and monthly choices, including numbered weekdays and the last weekday of its kind. The optional repeat end date includes starts on that day. Open a repeating event to change one occurrence, or choose **Edit series** to work from the original start date. Drag and resize affect only one occurrence. Direct Google edits affect just the chosen occurrence.

## Manage calendars

Choose Google Calendar or Outlook, read what the app stores and grant access in a provider popup. Google editing is optional. [Two-way Personal sync](../README.md#sync-personal-with-google) also requires selecting and confirming a writable Google calendar. Show linked events once under Personal. When edits conflict, show both versions and offer a choice of which to keep. Cancel leaves previous selections intact. Show each connection separately, including the account label, selected calendars, covered dates and each last successful refresh.

| Control | Effect on this browser |
| --- | --- |
| Sidebar checkbox | Hide or show the calendar immediately. A hidden calendar still refreshes. |
| Stop syncing a calendar | Confirm and erase its cached events and settings. The provider keeps the calendar. |
| Sync now | Refresh selected calendars. Prompt for sign-in only through a user action. |
| Disconnect account | Confirm removal of all its cached data and the local session. Explain how to remove the app's grant in provider settings. |
| Export Personal | Download a versioned JSON backup of local events. Warn that the file contains readable personal data. Restore Personal previews a backup and adds its events after confirmation. |

## Tell users what the app knows

- **First refresh** — Show “Loading Studio…” alongside available calendars. A completed empty day says “No events”. A pending calendar cannot establish availability.
- **Stale or partial** — Show “Outlook needs sign-in · Last updated yesterday at 16:20” with Reconnect. A failed refresh leaves the previous complete copy visible with its timestamp. Show an aggregate success time only when all selected calendars are current, using the oldest success.
- **Offline** — Show cached events and keep local edits available. Explain “Offline · Showing saved events”. Restore refresh when online and authorized.
- **Beyond coverage** — Keep navigation and local events available. Mark affected dates “Imported events unavailable for these dates” with a link back to today. Never infer free time from missing data.
- **Storage trouble** — If IndexedDB cannot open, explain that saving is unavailable and offer Retry. If space runs out, keep the draft, offer export and suggest removing a cached calendar. Never erase Personal automatically.

## Accessibility

Use semantic buttons and checkboxes, visible focus, 44 px touch targets and WCAG AA text contrast. Provide a keyboard path for every gesture. In a grid use one tab stop, arrows to move, Enter to open and Escape to dismiss. Return focus to the invoking control, or the date if its event was deleted. Announce refresh results through a polite live region without moving focus. Agenda exposes the same events as a list with date headings. At 200% zoom, allow reflow to the compact layout.
