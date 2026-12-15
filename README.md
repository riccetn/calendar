# Calendar

[Open Calendar](https://riccetn.github.io/calendar/) to start with an empty Personal calendar. Create, edit and delete events in Week, Month or Agenda. Times use your device’s local clock. The light and dark themes follow your browser preference.

**Your events live in IndexedDB in this browser profile on this device.** Clearing site data removes them. There is no server backup or cross-device sync. Google Calendar and Outlook are not connected.

The calendar uses TypeScript, the DOM and CSS Grid with zero runtime dependencies. The first visit after upgrading from the demo removes untouched samples and keeps events you created or changed. Close older Calendar tabs if the upgrade is waiting.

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

These design documents and their mockups include planned features such as provider authorization, synchronization, offline reload and backups.

| Document | What it covers |
| --- | --- |
| [Using the calendar](docs/experience.md) | Desktop and mobile layouts, editing, calendar selection, accessibility and offline states |
| [Browser architecture](docs/architecture.md) | Native APIs, TypeScript contracts, IndexedDB transactions and concurrent changes |
| [DOM rendering](docs/rendering.md) | HTML structure, rendering example, event handling and focus preservation |
| [Theme stylesheet](docs/theme.css) | Browser-selected colors for the calendar, controls, events and keyboard focus |
| [Read-only sync](docs/sync.md) | Google and Microsoft permissions, requests, recurrence, refresh and recovery |
| [Implementation and acceptance tests](docs/verification.md) | Delivery sequence, provider checks and failure scenarios |
