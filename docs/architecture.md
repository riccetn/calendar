# Browser architecture and IndexedDB

[Design guide](../README.md) · [Provider protocol](sync.md) · [Acceptance tests](verification.md)

Serve static HTML, CSS and JavaScript over HTTPS. Install the pinned dependencies with `npm ci`. Run `tsc` with strict checking, target ES2022, preserve ES modules and include the DOM types. Use relative imports ending in `.js` in the TypeScript source. Emit to a public assets directory and load the entry point with `<script type="module" src="./assets/main.js"></script>`. Static hosting needs no bundler, package resolver or application server.

## Browser APIs

| Responsibility | Implementation |
| --- | --- |
| Views | Semantic HTML, [direct DOM updates](rendering.md), CSS Grid and media queries |
| Appearance | [Shared UI](../README.md#shared-ui) with CSS custom properties, `light-dark()` and `color-scheme` for native controls |
| State | A typed object per tab for view, focus date and filters. Plain functions handle navigation and invalidate affected views. |
| Storage | `indexedDB.open`, native transactions, `IDBKeyRange` and cursors. Generate local keys with `crypto.randomUUID()`. |
| Time | Native `Temporal` for named-zone arithmetic, `Intl.DateTimeFormat` for localized dates, ISO week numbers and a 24-hour clock |
| Sync | `fetch`, `URL`, `URLSearchParams` and `AbortController` for calendar requests |
| Offline and tabs | Service Worker, Cache Storage, `BroadcastChannel`, Page Visibility and optional Web Locks |
| Backup | `Blob`, a temporary object URL with a download link, and a file input with `File.text()` for restore |

Keep the core free of runtime packages. The two optional [sign-in adapters](sync.md) isolate provider authentication. Calendar arithmetic, validation, storage and rendering have no imports from those adapters.

## Data flow

```mermaid
flowchart LR
    UI[Week, Month, Agenda] -->|date range| Query[Calendar reader]
    Query -->|read| DB[(IndexedDB)]
    UI -->|local changes| Local[Personal editor]
    Local -->|localEvents| DB
    UI -->|connect or refresh| Sync[Refresh coordinator]
    Sync -->|GET| Google[Google Calendar API]
    UI -->|authorized Google edits| Writes[Google event writer]
    DB <-->|two-way Personal sync| Writes
    Google -->|changes and cancellations| Writes
    Writes -->|POST, PATCH, DELETE| Google
    Sync -->|GET| Graph[Microsoft Graph]
    Google --> Map[Validate and normalize]
    Graph --> Map
    Map -->|complete calendar snapshot| Cache[Import writer]
    Cache -->|imports and coverage| DB
```

Navigation and filter changes request a new range. Data changes trigger a reread only after commit. The editor passes changes to the appropriate writer. For [two-way Google sync](sync.md#google-event-writes), the coordinator compares Personal and Google with the last agreed version of each event. It rechecks the connection revision and local records before committing Personal changes, normalized Google records, links and the incremental sync token in one IndexedDB transaction. An account session supplies authorization to its own provider adapter only.

Cache versioned same-origin static assets with a service worker for offline reload after first use. Fetch application updates on the next online visit. Bypass caching for OAuth, API responses and third-party scripts. Load provider SDKs only when connecting. Calendar data lives in IndexedDB.

## Domain contracts

```ts
type Provider = "google" | "outlook"
type Day = string // validated ISO calendar date, YYYY-MM-DD
type Span =
  | { kind: "timed", startMs: number, endMs: number, zone: string }
  | { kind: "allDay", first: Day, until: Day }

type Fields = { title: string, span: Span, location?: string }
type Personal = Fields & {
  source: "local", id: string, revision: number, notes?: string
}
type Imported = Readonly<Fields & {
  source: Provider, calendarId: string, occurrenceId: string
}>
type Entry = Personal | Imported
type WindowDates = { first: Day, until: Day, zone: string }

interface PersonalEditor {
  create(input: Fields & { notes?: string }): Promise<Personal>
  update(event: Personal): Promise<Personal>
  remove(id: string, expectedRevision: number): Promise<void>
}

interface CalendarReader {
  list(range: WindowDates): Promise<readonly Entry[]>
}

interface ProviderReader {
  listCalendars(signal: AbortSignal): AsyncIterable<{
    remoteId: string, label: string
  }>
  occurrences(remoteId: string, range: WindowDates,
              signal: AbortSignal): AsyncIterable<readonly Imported[]>
}
```

Bind each reader to one authorized account. Yield batches from the adapter and commit only after iteration completes normally. Narrow on `source` and access to choose detail actions. The Personal editor validates input at runtime, generates a fresh local UUID on create and looks up update/delete targets only in `localEvents`. Google edits use the remote ID and ETag in a separate write path.

## Database version 1

Open `calendar` on a stable origin. Use array keys for compound identity to avoid collisions between unrelated IDs. All timestamps below are UTC milliseconds.

| Object store | Primary key | Indexes and contents |
| --- | --- | --- |
| `localEvents` | `id` | Personal record, indexed by `span.endMs` and separately by `span.until` |
| `accounts` | `id` (UUID) | Unique `[provider, subject]`, local label, connection status |
| `calendars` | `id` (UUID) | Unique `[accountId, remoteId]`, index on `accountId`, label, visibility, color, generation, coverage, last success, last error code |
| `imports` | `[calendarId, occurrenceId]` | Imported record, indexes on `calendarId`, `[calendarId, span.endMs]` and `[calendarId, span.until]` |
| `preferences` | `key` | View, display zone, local visibility and color |

Calendar derives event colors from shared CSS custom properties. The theme switch stores an explicit choice under `calendar-theme` in localStorage. Selecting System removes the key. Other Calendar tabs follow storage changes.

Only selected remote calendars have rows. The Personal calendar exists independently of accounts. Store coverage as a `WindowDates` value plus its resolved instant bounds. Missing success or coverage means the calendar has never completed a refresh. Keep access tokens, page URLs and provider response bodies out of IndexedDB. The Google connection includes a non-exportable key for [restoring the tab session](sync.md#connect-an-account).

### Reading a range

Treat every interval as half-open. For the selected dates resolve local midnights in the display zone to instants `a` and `b`. In a single read transaction, load visible calendars and metadata, then read both kinds of events from each relevant store.

- **Timed** — seek ends strictly after `a`, then keep rows with `startMs < b`. For imports the compound index range is `IDBKeyRange.bound([id, a], [id, Infinity], true, false)`.
- **All-day** — seek exclusive ends after the first visible date and keep `first < range.until`. Use a date string upper bound of `"9999-12-31"` for the same calendar. Missing nested keys automatically omit the other span kind from each index.
- **Combine** — clip presentation to the visible range and each import's confirmed coverage. Retain the original span in details. Sort all-day first, then by start, duration and stable key. Never merge across calendars by title, time or iCalendar UID.

This finds events that started before the view. A query may scan many future rows, especially for Personal. Benchmark before adding a day index. A day index would increase both migration cost and write volume for long events.

### Time rules

Feature-detect native `Temporal` at startup. Where unavailable, keep the calendar usable in UTC with `Date.UTC`, UTC getters and `Intl` formatting. Label the fallback, keep date-only events unchanged and disable named-zone editing until supported. Preserve saved zone preferences. Mark imports that need unavailable zone conversion incomplete. Compute the ISO week-year from the Thursday of each Monday-based week.

Resolve wall times in an IANA zone. Ask which offset to use for repeated times and reject nonexistent local times with a valid alternative. Store instants plus the source zone when known, using UTC if only an instant is available. Changing the display zone preserves instants. Add calendar days to obtain day boundaries, since a day can have 23 or 25 hours. Distinguish repeated hours in the grid by offset and mark skipped hours unavailable.

Keep all-day dates independent of display zone. June 13 through 14 becomes `[2026-06-13, 2026-06-15)`. A timed event ending exactly at midnight does not occupy the following day. After a display zone change, check existing coverage by both instants and dates and refresh to cover newly exposed edges.

### Writes and concurrent tabs

Use the native request lifecycle. Queue related operations synchronously or in the preceding request's success handler while the transaction is active. Finish network calls and validation before opening a write transaction. Resolve writes on the transaction's `complete` event. A successful individual request can still be rolled back.

For example, the editor can insert a validated, newly constructed local row with this helper. The caller creates the ID and initial revision. The unique key protects against accidental replacement.

```ts
function insertPersonal(db: IDBDatabase, event: Personal): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("localEvents", "readwrite")
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error("Save aborted"))
    tx.objectStore("localEvents").add(event)
  })
}
```

- In a read/write transaction, compare the editor's expected revision with the stored revision. Reject a missing or changed row, keep the draft and offer to reload the latest version. Otherwise increment the revision or delete the row. Await transaction completion before publishing.
- On refresh start, increment and capture the calendar's generation in a short transaction. Fetch outside IndexedDB. In one final read/write transaction across `accounts`, `calendars` and `imports`, recheck membership and generation, delete the prior rows by calendar index, insert the validated replacement and update coverage and success time. Preserve current display settings. Abort on any error. A late failure may update the error code only if its generation is still current.
- Use Web Locks where available to avoid duplicate refreshes. The generation check protects against stale writes even without locks. Stop syncing or disconnect deletes the relevant calendar rows and imports atomically. Reconnecting after removal creates new UUIDs. A late response cannot recreate a deleted row.
- Notify the initiating view and use `BroadcastChannel` to invalidate affected queries in other tabs after commit. Send IDs only. On focus, re-read current state even if a notification was missed. On disconnect, also invalidate the in-memory session in every tab.

### Durability and upgrades

Offer persistent storage via `navigator.storage.persist()` after the first save. Browsers can deny the request. Provide a local JSON export with version, export time and Personal rows. Exclude all imported data and credentials. A restore validates the full file and previews the count, then inserts new IDs atomically after confirmation. Warn that restoring twice can create duplicates.

Run ordered schema changes in the upgrade transaction. Close old connections on `versionchange` and show a reload prompt. On a blocked upgrade, identify other tabs as the likely cause. Abort a failed migration without dropping the database. On quota errors preserve existing events, retain unsaved input, expose export and let the user choose which imports to clear. See [IndexedDB transactions and upgrades](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB).
