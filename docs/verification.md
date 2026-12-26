# Implementation and acceptance tests

[Design guide](../README.md) · [Experience](experience.md) · [Architecture](architecture.md) · [Sync](sync.md)

These are planned checks for the future application. Use synthetic data for automation and dedicated test calendars for provider checks.

## Implementation order

1. **Personal calendar.** Compile strict TypeScript to native modules with `tsc`. Build the interval model, native IndexedDB schema, editor and [DOM Agenda view](rendering.md). Add backup and restore, then verify offline reload and concurrent edits.
2. **Calendar views.** Add Week, Month, calendar visibility and the responsive drawer. Seed fixtures for local events, locked imports, overlaps, all-day spans and daylight saving transitions.
3. **Snapshot replacement.** Build the reader interface, coordinator and transactional import writer against a paginated fake provider. Simulate late responses, incomplete downloads and quota failure.
4. **Provider connections.** Register browser clients, implement one adapter at a time and verify actual scopes, identity binding, paging and occurrence dates with test accounts.
5. **Release review.** Confirm consent-screen configuration, applicable provider verification requirements, production origins, privacy notice, browser storage behavior and keyboard access. Measure request volume before finalizing polling and coverage defaults.

## Automated checks

Use a fixed clock for date tests. Run pure mapping and overlap tests in TypeScript. Run storage, service worker and multi-tab tests against real IndexedDB in Chromium, Firefox and WebKit.

| Exercise | Required result |
| --- | --- |
| Serve the compiled modules and static assets with all third-party requests blocked | Personal, navigation, editing and offline reload work. No authentication library loads before its provider is chosen. |
| Load with light, dark and unspecified preferences, including an offline reload | The first paint and native controls follow the browser. The fallback is light. |
| Change light to dark and back with a draft open | Colors update immediately. Focus, selection, draft, scroll and calendar colors persist. No database write, reload or sync is triggered. |
| Verify both themes and browser forced colors | Normal text reaches 4.5:1 contrast, large text and essential non-text indicators reach 3:1. Locks, labels, focus and current date remain distinguishable. |
| Render a title containing `<img src=x>` in Agenda and details | The literal title appears. No image node or extra request is created. |
| Refresh the focused row, remove it, then switch views repeatedly | Focus follows the row or returns to its date heading. Each click opens one dialog. |
| Finish a slow Week query after switching to Month during a refresh | Month remains visible. Any open draft keeps its values. |
| Run without native Temporal | The UI labels UTC, keeps date-only spans intact and prevents ambiguous named-zone edits. |
| With Personal sync off, create, edit, reload offline, then delete a Personal event | Each committed change survives reload. No provider request contains event data. |
| Confirm a Google destination, edit offline, reconnect and sync twice | Existing and new Personal events upload once. Edits and deletions affect only linked copies. The app displays each event once. |
| Create, move and delete Google events on the linked calendar, including outside the display range | Changes reach Personal on refresh. Hiding Google leaves the Personal records visible. Repeated sync and reload produce no duplicates. |
| Edit the same field on both sides while offline, then reconnect | Review conflicts shows both versions. The chosen version reaches both calendars. A newer edit requires another review. |
| Expire the Google sync token or fail the final page | Expiry triggers a complete read. A failed page preserves local records and the last committed token. |
| Change and skip individual repeating Personal events | Google shows the same dates and changes, including moved exceptions outside the display window. |
| Edit a writable Google event after changing its version remotely | Google rejects the stale write, the draft stays open and the user can refresh. |
| Open the same draft in two tabs and save both | The second editor sees a revision conflict and retains its draft. |
| Save June 13–14 all day and switch between Tokyo and Los Angeles | Both dates remain occupied. June 15 stays clear. |
| Create a meeting from 23:00 to midnight, then extend it to 01:00 | The next day gains the event only after the extension. |
| Enter 02:30 on March 8, 2026 and 01:30 on November 1, 2026 in New York | Reject the missing spring time. Offer both offsets for the autumn time and preserve the chosen instant. |
| Import identical IDs from two calendars and from two accounts | All entries remain distinct. A second identical refresh adds no duplicates. |
| Return an empty page with a continuation, then a moved occurrence | The moved occurrence appears exactly once after the last page. |
| Fail page two, abort a transaction after deleting old rows, or exceed the size limit | Each failure retains the old events, coverage and success timestamp. A later successful empty response clears only that calendar. |
| Disconnect during refresh, reconnect, then release the old response | No stale account data returns. Personal and unrelated imports remain intact. |
| Change accounts during reauthorization | The new subject cannot overwrite or read through the old connection. |
| Reload the same tab after Google sync, then use Sync now and reload again | Both reloads restore valid access without a popup or calendar picker. Expiry stays unchanged. |
| Reject the restored Google token with HTTP 401, then reload | Reconnect Google is available, cached events remain visible and the tab has discarded the rejected token. |
| Simulate 401, 403, 429 and offline recovery | Follow the [recovery table](sync.md). Never open a popup without a user action or retry during a cooldown. |
| Attempt to drag, delete, edit or RSVP to a locked import using mouse and keyboard | No command is offered. A forged local update targeting only a remote ID fails. |
| Inspect outbound calendar API traffic, including pagination | Only GET reaches read-only collections. Google writes require explicit consent and a writable selected calendar. Reject unexpected hosts, redirects and credential-bearing URLs. Authentication traffic is checked separately. |
| Export, clear site data and restore Personal | Restore preserves all local spans, notes and locations. Export contains no accounts, imports or tokens. |
| Upgrade with an old tab open, then force migration failure | The old tab closes its connection or the upgrade reports blocking. Aborting preserves the previous schema and data. |

## Provider walkthrough

Run this once for Google, once for Outlook.com and once for a Microsoft 365 work account where permitted.

1. In the provider UI, create a weekly meeting with one moved occurrence, one canceled occurrence and a separate all-day trip across a clock change. Include a second calendar that will stay unselected.
2. Connect in the app. Check the consent prompt and granted calendar permissions against the [request contract](sync.md). Decline once to check that Personal remains usable. Approve on retry and select just the test calendar.
3. Compare each occurrence and trip date with the provider. Repeat in a distant display zone. Check both edges of the coverage window. Confirm no event request targets the unselected calendar.
4. Change an event and remove another in the provider. Refresh in the app. Confirm that both changes appear. With Personal sync disabled, add a local event and verify the provider remains unchanged. For Google, reconnect with editing enabled and verify direct edits. Enable Personal sync on the test calendar and check creation, edits and deletion in both directions.
5. Expire the session, reconnect, then disconnect offline. Reload and verify the cached account is gone. Check IndexedDB, session storage, local storage, Cache Storage and logs for residual event payloads or credentials.

## Usability and performance

Complete creation, filtering, reconnect and disconnect by keyboard and screen reader. Test at 320 px, 390 px, tablet width and desktop, including 200% zoom. Compare the desktop [light](week.svg) and [dark](week-dark.svg) views and the mobile [light](agenda.svg) and [dark](agenda-dark.svg) views. Confirm readable focus, source labels, accessible overflow and no false empty states.

As an initial target, measure 50 warm week changes with 10,000 imported occurrences across multiple calendars and 1,000 local events on a representative midrange phone. Aim for the 95th percentile below 200 ms from input to painted events. Record the device, browser, scan counts, peak refresh memory and time to commit. Use the measurements to decide whether to add a day index or stage larger snapshots in IndexedDB.
