# Rendering the calendar with the DOM

[Design guide](../README.md) · [Layouts](experience.md) · [TypeScript contracts](architecture.md)

Use one HTML document. Keep the toolbar, sidebar, main view container, status region and editor in the document for the life of the tab. Each view is a TypeScript function that updates a specific element. The DOM holds focus, scroll position and unsaved form input. IndexedDB holds committed events.

## Shared theme

The [build](../build.mjs) renders `themeHead('calendar-theme')` before the stylesheets and `themeSwitch` in the sidebar. The [shared UI](../README.md#shared-ui) provides `theme.css`, `shared-ui.js` and the local fonts. The app loads `calendar.css` last. Call `installTheme('calendar-theme')` once from the main module. The sidebar moves into the drawer on narrow screens with its listeners intact.

System follows the device through CSS. Light and Dark set `data-theme` on the root, so native controls and the rest of the page change together. The theme switch works for the open page even when the browser blocks storage.

Event buttons use the `event` class. Personal events use the shared accent. Imported events set `data-color` to `green`, `blue` or `amber`. Mark today with `aria-current="date"` and use `:focus-visible` for keyboard focus.

## Page structure

| Region | HTML and CSS | Update behavior |
| --- | --- | --- |
| Navigation | `header`, native buttons and a heading for the visible dates | Change the heading and selected view on navigation. |
| Calendar picker | `aside` with labeled checkboxes grouped by account | Update the affected row on selection or status changes. |
| Week | Seven labeled day sections in CSS Grid with a separate all-day lane | Position event buttons by minute and overlap lane. Keep DOM order chronological. Move the current-time marker independently. |
| Month | A table with weekday headers and a button for each date | Rebuild weeks when the month changes. Refresh individual cells after edits. |
| Agenda | Date headings followed by ordered lists | Replace only the lists for affected dates, including both dates of a moved event. |
| Editor and details | A persistent `<dialog>` with a labeled form or read-only details | Open with `showModal()`. Submit with `FormData` and native constraint validation. Keep the dialog open until the save commits. |
| Sync status | `role="status"` with a text node | Announce changes without redrawing the calendar or moving focus. |

Use media queries to collapse the sidebar and adjust spacing. Use `matchMedia` to choose an initial view when there is no saved preference. Never discard an open draft on a resize.

## Example — one day in Agenda

This example uses default provider colors. In the full view, apply any saved calendar color instead. The caller supplies sorted [entries](architecture.md) and a label function that includes the time, title, source and read-only state. Treat all account names, titles, notes and locations as untrusted text.

```ts
function eventKey(entry: Entry): string {
  return entry.source === "local"
    ? JSON.stringify(["local", entry.id])
    : JSON.stringify([entry.source, entry.calendarId, entry.occurrenceId])
}

function renderDay(
  list: HTMLOListElement,
  entries: readonly Entry[],
  label: (entry: Entry) => string,
  heading: HTMLElement
): void {
  const active = document.activeElement
  const focusedKey = active instanceof HTMLButtonElement && list.contains(active)
    ? active.dataset.key
    : undefined
  const fragment = document.createDocumentFragment()
  let restore: HTMLButtonElement | undefined

  for (const entry of entries) {
    const row = document.createElement("li")
    const button = document.createElement("button")
    button.type = "button"
    button.className = "event"
    if (entry.source !== "local") button.dataset.color = { google: "green", outlook: "blue" }[entry.source]
    button.dataset.key = eventKey(entry)
    button.textContent = label(entry)
    if (button.dataset.key === focusedKey) restore = button
    row.append(button)
    fragment.append(row)
  }

  list.replaceChildren(fragment)
  if (focusedKey !== undefined) {
    (restore ?? heading).focus({ preventScroll: true })
  }
}
```

Set `tabindex="-1"` on the date heading so focus has a destination when a row disappears. Keep the list and its scroll container mounted. Show empty, loading and incomplete states in a sibling status element using the calendar's coverage metadata.

## Event handling and data updates

1. **Mount once.** Attach a delegated click listener to the view container with `addEventListener`. Use `closest("button[data-key]")` and check containment. Look up the key in the current entry map. Ignore a missing entry. Native buttons also send clicks on keyboard activation.
2. **Choose actions from the record.** Check the stored entry's source, event restrictions and authorized calendar access. Read-only details contain no mutation controls. A data attribute identifies a row and grants no permissions.
3. **Navigate safely.** Increment a request counter for each range read. Capture it before awaiting IndexedDB and discard the response if a newer request has started. Update the entry map and visible DOM together. A delayed week read must never overwrite a newly selected month.
4. **Refresh narrowly.** After a commit, query the affected dates and render just those visible regions. A sync status update must leave the editor, keyboard focus and scroll position alone. Use `textContent` for provider strings and keep markup in static HTML or trusted templates.
5. **Leave a view.** Abort view-specific listeners using an `AbortController` signal, cancel marker timers and invalidate pending reads. Keep account refresh jobs independent of the displayed view.
