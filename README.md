# Calendar

A browser calendar built with TypeScript, the DOM, CSS Grid and IndexedDB. Explore Week, Month and Agenda with fictional appointments, calendar filters and automatic light and dark themes. The app has **zero runtime dependencies**.

On first use the demo seeds 17 weeks around today. Create, edit or delete Personal events in your browser. Google Calendar and Outlook events are read-only samples. The demo never signs in or contacts either provider. Dates and times use your device’s local clock.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/week-dark.svg">
  <img src="docs/week.svg" alt="Week view with local appointments, locked meetings from two providers, and a multi-day trip">
</picture>

The calendar follows your browser’s light or dark preference, including changes while the page is open. Preview the week in [light](docs/week.svg) or [dark](docs/week-dark.svg) and the agenda in [light](docs/agenda.svg) or [dark](docs/agenda-dark.svg).

## Scheduling

The calendar uses Monday-based ISO weeks and a 24-hour clock. The week containing January 4 is week 01. Enter times as `14:30` or `1430`.

- **Week** — Drag a Personal event to another day or time. Drag its top or bottom edge to adjust the start or end in 15-minute steps.
- **Month and all-day events** — Drag between dates, or drag the left or right edge to change a date.
- **Agenda** — Drag the dotted grip to another day. Use the top or bottom edge to resize a timed event.

Press Escape to cancel a drag. Click or tap the event to edit exact dates and times. Locked events stay read-only.

## Run locally

Use Node.js 24 and npm. From the repository root run

```sh
npm ci
npm test
python3 -m http.server 3000 --directory dist
```

Open [localhost:3000](http://localhost:3000). `npm test` compiles the app and runs the calendar tests. Run `npm run build` after edits to refresh the static files in `dist/`. Any static HTTP server can serve this directory.

The demo stores appointments in the `riccetn-calendar-demo` IndexedDB database. Clearing this database resets the samples and deletes local edits. Use fictional information on shared devices or origins.

## GitHub Pages

In **Settings → Pages**, choose **GitHub Actions** as the source. The [Calendar Pages workflow](.github/workflows/pages.yml) builds and tests every pull request to `main`. Pushes to `main` also deploy `dist/` to GitHub Pages. To deploy again, choose **Actions → Calendar Pages → Run workflow** on `main`.

The app uses relative asset URLs so it works at the project path `/calendar/`. Only the compiled client and static assets are published. Each visitor gets a separate browser database.

## Design guide

These documents include planned features beyond the demo, including provider authorization, synchronization, offline reload and backups.

| Document | What it covers |
| --- | --- |
| [Using the calendar](docs/experience.md) | Desktop and mobile layouts, editing, calendar selection, accessibility and offline states |
| [Browser architecture](docs/architecture.md) | Native APIs, TypeScript contracts, IndexedDB transactions and concurrent changes |
| [DOM rendering](docs/rendering.md) | HTML structure, rendering example, event handling and focus preservation |
| [Theme stylesheet](docs/theme.css) | Browser-selected colors for the calendar, controls, events and keyboard focus |
| [Read-only sync](docs/sync.md) | Google and Microsoft permissions, requests, recurrence, refresh and recovery |
| [Implementation and acceptance tests](docs/verification.md) | Delivery sequence, provider checks and failure scenarios |
