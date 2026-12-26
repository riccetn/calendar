# Calendar sync

[Design guide](../README.md) · [Storage and transactions](architecture.md) · [Verification](verification.md)

**Calendar access starts read only.** Google supports optional event editing and a separate, explicitly confirmed Personal sync destination. Outlook and iCalendar remain read only. OAuth requests have their own transport and may require POST.

## Connect an account

Only authentication uses external code. Load Google Identity Services on demand from Google's official script origin. Load a pinned browser distribution of MSAL from a same-origin static asset only for Outlook. Prepare the library when the user chooses the provider, then enable a Connect button whose click opens the popup directly. Keep each library out of the application's startup imports. A blocked or failed script leaves the local calendar and other provider available.

Implement both calendar readers with the browser's `fetch` API. Construct URLs with `URL` and `URLSearchParams`, check `response.ok` before parsing and pass the run's `AbortSignal` to each request. Use the provider's JSON endpoints directly. Calendar access requires no client packages.

Register separate public browser clients for development and production. Enable Google Calendar API and configure authorized JavaScript origins. Register a Microsoft SPA with exact redirect URIs, supporting personal Microsoft accounts and work or school accounts with an Outlook mailbox. Use HTTPS in production. Ship only public client IDs and configuration. Do not embed client secrets.

| | Google Calendar | Outlook via Microsoft Graph |
| --- | --- | --- |
| Browser library | Google Identity Services token client, popup from a user gesture | MSAL Browser, authorization code with PKCE and popup |
| Calendar permissions | `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and either `https://www.googleapis.com/auth/calendar.events.readonly` or, for editing, `https://www.googleapis.com/auth/calendar.events` | Delegated `Calendars.ReadBasic` |
| Identity | Also request `openid`. Fetch `sub` from the Google OpenID Connect UserInfo endpoint with the access token. | Use the MSAL account's home account ID and tenant ID together as the subject. MSAL handles its standard identity and token renewal scopes. |
| Renewal | On expiry, offer Reconnect to call `requestAccessToken()` from a user action. | Call `acquireTokenSilent` for the bound account. If interaction is required, offer Reconnect. |

Set Google's `include_granted_scopes` to false. Check the requested scopes on sign-in and renewal. Keep the granted access mode in the encrypted tab session. Only offer edits for selected calendars with `owner` or `writer` access. Do not request Graph application permissions, mail access or shared-calendar write access. Limit Outlook to calendars readable through the delegated permission. Tenant policies may block consent.

Verify the provider and subject before associating a new token with an existing account. Require disconnect before switching accounts. Configure MSAL with `memoryStorage` and the popup flow.

For Google, save the access token and its original expiry in `sessionStorage` only after a confirmed calendar selection commits. Encrypt them with AES-GCM using a fresh IV, the client ID and verified subject as authenticated data, and a non-exportable key stored with the connection in IndexedDB. Preserve the key across snapshot revisions. On reload, restore only an unexpired session that decrypts for this connection. This works offline without loading the sign-in library. Same-origin scripts can still use the key. If session storage is unavailable, continue in memory. Discard the tab session on expiry, HTTP 401, an unreadable entry or disconnect. Deleting the connection also removes its key.

With the [optional Worker](server.md), Google Identity Services uses its popup code client. The Worker checks the calling origin, server key and popup header before exchanging the code. When Google supplies a refresh token, the Worker returns an encrypted renewal ticket. Keep it with the access token in the encrypted tab session. On expiry or HTTP 401, try one renewal and verify the subject again before using the new access token. Browser-only sessions keep the token flow described above.

## Request contract

Encode IDs as single path segments. Send the bearer token only in the authorization header to the matching API origin. Reject redirects. A calendar picker uses a fully paged list and fetches events only for confirmed selections.

### Google Calendar API v3

Base URL `https://www.googleapis.com/calendar/v3`.

```http
GET /calendar/v3/users/me/calendarList?minAccessRole=reader
GET /calendar/v3/calendars/{calendarId}/events?timeMin={from}&timeMax={to}&singleEvents=true&showDeleted=false
```

- Use the returned calendar ID, summary and time zone. `minAccessRole=reader` excludes free/busy-only calendars.
- Use RFC 3339 bounds with offsets. `timeMin` is an exclusive lower bound on event end, and `timeMax` an exclusive upper bound on start. Preserve the request parameters and follow `nextPageToken` with `pageToken` until absent, including after an empty page.
- Ask for partial responses with `fields` including `nextPageToken` and the necessary item fields. Use `id` for occurrence identity, `summary` for title and `location` when present. Skip `status=cancelled`. With `singleEvents=true` the provider expands recurring series, including moved exceptions.
- Map `start.date` and `end.date` directly to an all-day span. For `dateTime`, honor the offset or resolve with the supplied IANA zone. Preserve a known event zone. Never parse an offset-free time in the browser's implicit zone.

### Google event writes

```http
GET /calendar/v3/calendars/{calendarId}/events?singleEvents=false&showDeleted=true
GET /calendar/v3/calendars/{calendarId}/events?singleEvents=false&showDeleted=true&syncToken={token}
POST /calendar/v3/calendars/{calendarId}/events
PATCH /calendar/v3/calendars/{calendarId}/events/{eventId}
DELETE /calendar/v3/calendars/{calendarId}/events/{eventId}
```

Direct edits require a selected writable calendar and the same verified account. Only ordinary, unlocked organizer events without guests offer editing. Patch changed fields only. Use the occurrence ID for repeated Google events. Include the last [ETag in If-Match](https://developers.google.com/workspace/calendar/api/guides/version-resources) for edits and deletions. A stale version requires a refresh. Preserve the draft on failure.

Personal saves commit locally first. After selection, on local changes, on reload and during refresh, reconcile both calendars across all dates. Serialize runs across tabs with Web Locks when available. Read the chosen calendar using [Google incremental sync](https://developers.google.com/workspace/calendar/api/guides/sync). Follow every page, require a final `nextSyncToken` and use it on the next run. On HTTP 410, rebuild the remote snapshot while preserving local changes and the last agreed versions. An omitted item in an incremental response is unchanged. An explicit cancellation or absence from a complete replacement can establish deletion.

Recognize app-created events by matching the installation ID in both the [private extended properties](https://developers.google.com/workspace/calendar/api/guides/extended-properties) and the Google event ID prefix. Their local key and field digest also help recover interrupted inserts. Give new Google events a stable Personal ID scoped to the account, calendar and event. Keep invitations, special events and unsupported schedules in the Google view. For supported [recurring series](https://developers.google.com/workspace/calendar/api/guides/recurringevents), match exceptions by original start date, including skipped and moved dates. The app also recognizes its own exclusions with separate edited events. Suppress linked copies in the Google display.

Compare both sides with the last agreed record. Merge independent changes to title, notes, location and schedule. Treat dates, times and repeat details as one field. Keep conflicting edits and edit/delete conflicts for review, then recheck both versions before applying a choice. Commit changes and the sync token together only if the connection and local records still match. A display-window boundary, hidden calendar, disabled destination or disconnect never triggers deletion.

### Microsoft Graph v1.0

Base URL `https://graph.microsoft.com/v1.0`.

```http
GET /v1.0/me/calendars?$select=id,name
GET /v1.0/me/calendars/{id}/calendarView?startDateTime={from}&endDateTime={to}&$select=id,subject,start,end,location,isAllDay,isCancelled,originalStartTimeZone
Prefer: outlook.timezone="UTC", IdType="ImmutableId"
```

- Use ISO 8601 instants with explicit offsets. Request UTC for returned times. Repeat the preference header on each event page. Use the complete `@odata.nextLink` unchanged after checking the exact HTTPS Graph origin and expected collection path. Stop when absent.
- `calendarView` expands occurrences and exceptions in the requested interval. Use event `id` as occurrence identity, skip `isCancelled`, map `subject` and `location.displayName`. Do not request bodies, attachments or attendees.
- Parse each `dateTime` with its paired `timeZone`. For timed events retain the original zone when supported. Translate Windows zone names with a versioned static lookup derived from Unicode CLDR's Windows zone data, including its attribution. Load the table only for Outlook. For `isAllDay`, recover midnight boundaries in the originating zone before extracting the first and exclusive end dates. If the zone is custom or ambiguous and the dates cannot be established, flag the refresh as incomplete. Verify this path with real cross-zone and daylight saving fixtures before release.

For either provider, substitute “Busy” for a missing title, render fields as plain text and keep only the normalized fields in the [event model](architecture.md). A malformed interval or missing ID fails that calendar's refresh. Keep matching appointments from different calendars distinct.

## Refresh protocol

Use a complete, bounded snapshot per calendar for the display cache. This makes a cancellation, a move out of range and a disappearing recurring occurrence all follow the same replacement rule. Google's `syncToken` cannot be combined with `timeMin` or `timeMax`. Keep the Personal sync token separate from this shifting range.

1. On connect, Sync now, or a return to a visible online tab, check each selected calendar. For automatic refresh, skip successes less than 15 minutes old unless the day or zone changed. Recheck every 15 minutes while visible. Coalesce triggers and limit concurrency to two calendars. Never open a popup from a timer.
2. Freeze the display zone and today's date for the run. The proposed coverage is `[today − 30 days, today + 91 days)`. Pad requests by two calendar days at each edge to include all-day events in distant zones. Convert padded midnights to instants. Trim results to the unpadded window with the overlap rules in the storage design.
3. Capture the selected calendar's generation. Collect validated pages in memory by occurrence ID. Ignore identical duplicates. Abort on inconsistent duplicates, repeated page tokens, cancellation or a failed page. For an oversized result, stop with an explicit size error at 10,000 occurrences per calendar. Calibrate this initial limit on mobile.
4. Commit the complete replacement and coverage in the [same transaction](architecture.md). A valid empty result clears old imports for this calendar. A partial response never advances the success time. A successful replacement also drops previously cached dates outside the rolling window.
5. Update the calendar's status and notify other tabs. Schedule a new run if the window changed during the fetch. Manual sign-in applies only to its own account. Run two-way Personal sync separately when enabled.

**Example.** Wednesday's copy contains a 10 AM meeting and a lunch. A new page moves the meeting to 11 AM. Page two fails. Keep both prior events and show the last refresh time. On a complete retry the meeting appears at 11 AM and the canceled lunch is absent. Replace the old copy once. Personal events remain unchanged.

## Recovery and privacy

| Condition | Response |
| --- | --- |
| Offline, timeout or 5xx | Keep the prior snapshot marked stale. For transient failures use up to three retries with exponential backoff and jitter while visible and online. |
| 429 or Google rate-limit error | Respect `Retry-After` when present, pause that account and use bounded backoff. Manual refresh also respects the cooldown. |
| 401 or expired grant | Attempt silent renewal once if supported, then mark the account as needing sign-in. Never loop interactive consent. |
| 403 access denied or 404 | Distinguish quota errors first. Recheck calendar access. On confirmed loss of access purge that calendar and notify the user. An incomplete list cannot establish removal. |
| User disconnects | Cancel requests, clear the session and delete the account's rows and imports. Provider grants remain until revoked in provider settings. |
| Invalid data, size limit or failed transaction | Report an incomplete refresh with the affected calendar and last success. Offer Retry. Preserve prior coverage. |

Use a restrictive Content Security Policy with explicit SDK and API origins, and disallow framing of the main app. Keep tokens, provider payloads, names, IDs, event details and URLs with query strings out of logs and analytics. IndexedDB is accessible to same-origin scripts and anyone using this browser profile. Offline copies can remain readable after remote access changes until the app detects the change. Explain that limitation at connection time.

## Provider references

- Google [token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model), [client options](https://developers.google.com/identity/oauth2/web/reference/js-reference) and [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- Google [calendar list](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list), [event queries](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) and [event fields](https://developers.google.com/workspace/calendar/api/v3/reference/events)
- Microsoft [calendar list](https://learn.microsoft.com/en-us/graph/api/user-list-calendars?view=graph-rest-1.0), [calendar view](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0) and [event fields](https://learn.microsoft.com/en-us/graph/api/resources/event?view=graph-rest-1.0)
- Microsoft [immutable IDs](https://learn.microsoft.com/en-us/graph/outlook-immutable-id) and [MSAL browser caching](https://learn.microsoft.com/en-us/entra/msal/javascript/browser/caching)
