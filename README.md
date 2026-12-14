# Calendar

A design for a TypeScript calendar that lets you plan around work and personal commitments in one browser. Create events on this device and see them alongside read-only events from Google Calendar and Outlook.

![Week view with local appointments, locked meetings from two providers, and a multi-day trip](docs/week.svg)

## Design guide

| Document | What it covers |
| --- | --- |
| [Using the calendar](docs/experience.md) | Desktop and mobile layouts, editing, calendar selection, accessibility and offline states |
| [TypeScript and IndexedDB](docs/architecture.md) | Module boundaries, event types, queries, migrations and concurrent changes |
| [Read-only sync](docs/sync.md) | Google and Microsoft permissions, requests, recurrence, refresh and recovery |
| [Implementation and acceptance tests](docs/verification.md) | Delivery sequence, provider checks and failure scenarios |

## First release

- **Local events stay on this device.** IndexedDB holds the editable calendar, preferences and imported copies. Anyone with access to the browser profile can see them. Clearing site data can erase local events.
- **Calendars sync into the app.** Users choose which calendars to import. Change imported events in their original calendar. There is no outgoing event queue.
- **Sync runs while the app is open.** The proposed default covers the previous 30 days, today and the next 90 days. The calendar shows when data is stale, incomplete or outside that range. Sign-in may be needed again after reload or token expiry.

This repository contains design documents and static mockups. The proposed app is a browser-only client with no application backend. The date range and refresh interval are product defaults to validate with real accounts.
