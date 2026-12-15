# Calendar

[Open Calendar](https://riccetn.github.io/calendar/) to start with an empty Personal calendar. Create, edit and delete events in Week, Month or Agenda. Times use your device’s local clock. The light and dark themes follow your browser preference.

**Personal events stay in IndexedDB in this browser profile on this device.** Clearing site data removes them. There is no server backup or cross-device sync for Personal. Google Calendar is optional and read only. Outlook remains planned.

The calendar uses TypeScript, the DOM and CSS Grid. The core has zero runtime dependencies. Connecting Google loads Google Identity Services directly from Google. Close older Calendar tabs if a database upgrade is waiting.

## Google Calendar

Open **Connect Google Calendar** in the sidebar or the Calendars drawer. If the site already has a client ID, continue with Google, grant both calendar permissions, select the calendars you want and choose **Sync selected**. Otherwise, follow these steps first.

### Set up a Google web client

1. In [Google Cloud Console](https://console.cloud.google.com/), select or create a project. Enable the [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) in that project.
2. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), choose **Get started** if prompted. Supply an app name, support email and contact email. For personal Gmail use **External**. While the app is in Testing, add your own account under [Audience → Test users](https://console.cloud.google.com/auth/audience).
3. Under [Data Access](https://console.cloud.google.com/auth/scopes), add `openid`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and `https://www.googleapis.com/auth/calendar.events.readonly`. Save the changes. Public distribution may require verification by Google.
4. Open [Clients](https://console.cloud.google.com/auth/clients) and choose **Create client → Web application**. Under **Authorized JavaScript origins** add `https://riccetn.github.io` for the published site. Omit the project path and trailing slash. For local development add `http://localhost:3000` to a development client. Leave redirect URIs empty for this popup flow.
5. Copy the public **Client ID** ending in `.apps.googleusercontent.com`. Paste it into the app under **Google Cloud setup** and choose **Continue with Google**. Keep the client secret private. The app never needs it.

If Google reports an origin mismatch, compare the origin shown in the app with your registered origin. Check the test user and both calendar permissions if Google denies access. Allow time for Google Cloud changes to propagate.

For a shared deployment, optionally save the public ID in **Settings → Secrets and variables → Actions → Variables** as `GOOGLE_CLIENT_ID` and rerun **Calendar Pages**. For a local build set the same environment variable before `npm run build`. This embeds the public ID in the HTML. Never put secrets in this variable.

### Sync and privacy

Connect one account and choose multiple calendars. The app reads the previous 30 days, today and the next 90 days. It refreshes while the tab is visible and authorized, about every 15 minutes. Use **Sync now** for an immediate refresh. Tokens stay in memory. After a reload or expiry, use **Reconnect Google** and choose the same account.

Green events are locked. Make changes in Google Calendar. Uncheck a calendar to hide it, or use **Manage → Choose calendars** to remove its copies. The app keeps the public client ID, Google account identifier, selected calendar names and IDs, sync metadata and event summaries, times and locations in IndexedDB. Copies remain visible to anyone using that browser profile, even after sign-out. Use **Manage → Disconnect Google** to clear them. Revoke the grant separately in [Google Account connections](https://myaccount.google.com/connections).

## Scheduling

The calendar uses Monday-based ISO weeks and a 24-hour clock. The week containing January 4 is week 01. Enter times as `14:30` or `1430`.

- **Week** — Drag a Personal event to another day or time. Drag its top or bottom edge to adjust the start or end in 15-minute steps.
- **Month and all-day events** — Drag between dates, or drag the left or right edge to change a date.
- **Agenda** — Drag the dotted grip to another day. Use the top or bottom edge to resize a timed event.

Press Escape to cancel a drag. Click or tap the event to edit exact dates and times.

## Run locally

Use Node.js 24 and npm. From the repository root run

```sh
npm ci
npm test
python3 -m http.server 3000 --directory dist
```

Open [localhost:3000](http://localhost:3000). `npm test` compiles the app and runs the calendar tests. Run `npm run build` after edits to refresh the static files in `dist/`. Any static HTTP server can serve this directory.

## GitHub Pages

In **Settings → Pages**, choose **GitHub Actions** as the source. The [Calendar Pages workflow](.github/workflows/pages.yml) builds and tests every pull request to `main`. Pushes to `main` also deploy `dist/` to GitHub Pages. To deploy again, choose **Actions → Calendar Pages → Run workflow** on `main`.

The app uses relative asset URLs so it works at the project path `/calendar/`. Only the compiled client and static assets are published. Each visitor gets a separate browser database.

## Design guide

These design documents and their mockups include planned features such as Outlook sync, offline reload and backups.

| Document | What it covers |
| --- | --- |
| [Using the calendar](docs/experience.md) | Desktop and mobile layouts, editing, calendar selection, accessibility and offline states |
| [Browser architecture](docs/architecture.md) | Native APIs, TypeScript contracts, IndexedDB transactions and concurrent changes |
| [DOM rendering](docs/rendering.md) | HTML structure, rendering example, event handling and focus preservation |
| [Theme stylesheet](docs/theme.css) | Browser-selected colors for the calendar, controls, events and keyboard focus |
| [Read-only sync](docs/sync.md) | Google and Microsoft permissions, requests, recurrence, refresh and recovery |
| [Implementation and acceptance tests](docs/verification.md) | Delivery sequence, provider checks and failure scenarios |
