# Calendar

[Open Calendar](https://riccetn.github.io/calendar/) to start with an empty Personal calendar. Create, edit and delete events in Week, Month or Agenda. Times use your device’s local clock. Calendar follows your device’s theme by default. Choose **System**, **Light** or **Dark** at the bottom of the sidebar or the **Calendars** drawer. The browser remembers your choice for Calendar.

**Personal events are saved in this browser profile.** You can [sync Personal with Google](#sync-personal-with-google) and edit Google events directly. Both features are optional. Clearing site data removes the local calendar. You can also connect one Outlook account and subscribe to multiple iCalendar links for read-only access.

The calendar uses TypeScript, the DOM and CSS Grid. The core uses a locally served theme module shared with Audiobook Catalog. Connecting Google loads Google Identity Services directly from Google. Connecting Outlook loads Microsoft's sign-in library (MSAL) and a time zone table derived from Unicode CLDR from this site. Close older Calendar tabs if a database upgrade is waiting.

## Repeating Personal events

Set the start date and time, then choose **Repeat**. For a Friday meeting, pick the first Friday you want, set **Start time** to **14:00** and select **Every Friday**. For the first Sunday of each month, pick a first Sunday and select **Monthly on the first Sunday**.

Leave **Repeat until** empty to continue indefinitely, or choose the last date on which an occurrence may start. Times stay on the local clock. Dates that don't exist, such as a fifth Sunday in some months, are skipped.

Open an occurrence to change or delete just that date. Dragging and resizing also affect only that occurrence. Choose **Edit series** to change the schedule or delete the entire series.

## Event maps

Personal and imported events with a location offer Google Maps search and directions without a key. Common online meeting labels and URLs are skipped. Selecting a link or **Show map** sends the location to Google. Check the result for ambiguous place names.

To enable **Show map**, [enable Maps Embed API](https://developers.google.com/maps/documentation/embed/get-started) in a Google Cloud project with billing. Create a separate browser API key, restrict it to **Maps Embed API** and allow only your website origins (for example `https://riccetn.github.io/*`). The key is visible in the built HTML. Never use an OAuth secret or server key.

Set `GOOGLE_MAPS_EMBED_KEY` in GitHub **Settings → Secrets and variables → Actions → Variables** and rerun the deployment workflow. For local builds set the same environment variable before `npm run build` and allow your development origin on a separate development key.

## Optional Cloudflare Worker

Calendar works as a standalone static site. To read Outlook ICS links blocked by CORS or renew Google access automatically, [deploy your own Calendar server](docs/server.md). In the sidebar, open **Calendar server**, enter the Worker address and server key, and choose **Check and save**. You can keep using GitHub Pages with the same local calendars.

## iCalendar links

**No Entra app or client ID is needed for a published ICS link.** In Outlook on the web, open **Settings → Calendar → Shared calendars → Publish a calendar**. Choose the calendar and the least detail you want to share. Copy the **ICS** link. Anyone with the published link may be able to read those details. Keep it private and follow your organization's sharing policy.

1. In [Calendar](https://riccetn.github.io/calendar/), choose **Add iCalendar link** in the sidebar or the **Calendars** drawer.
2. Paste the published HTTPS or webcal link. You can give it a name or use the publisher's name.
3. Choose **Subscribe**. Amber events are read only. Make changes in the original calendar.

Calendar checks for changes every 15 minutes while open and visible. **Sync now** checks immediately, though Outlook may take longer to update its published copy. Each successful refresh replaces the previous 30 days, today and the next 90 days. Removed events disappear. Failed downloads keep the last complete copy. Uncheck a calendar to hide it, or use **Manage** to replace the link or **Unsubscribe**. To stop sharing at the source, unpublish in Outlook.

The browser stores the link and selected event data in IndexedDB on this device. Anyone with access to this browser profile may be able to read them. Direct requests go to the publisher without cookies or a referrer. The app never sends the link to a public proxy. The feed must be readable without signing in. GitHub Pages cannot add cross-origin access (CORS) to another site's responses.

### If the browser cannot read the link

If the ICS file downloads in a browser but Calendar reports a browser access error, the publisher may block cross-origin reads. For published Outlook links, [connect your Worker](docs/server.md) and retry the original link. The Worker receives the private URL and calendar contents. Other feeds still go directly to the publisher.

You can also use this optional local helper. It works with one link at a time and requires Node.js 24.7 or later.

1. Download [ics-helper.mjs](scripts/ics-helper.mjs) using GitHub's **Download raw file** button. In its folder run `node ics-helper.mjs`.
2. Paste the original published link at the hidden prompt and press Enter. The helper keeps it in memory and prints a private link starting with `http://127.0.0.1:48261/`.
3. In Calendar, subscribe to that local link. Allow the browser's local network permission if prompted. The helper and browser must run on the same computer. Leave the terminal open for refreshes.

Press Ctrl+C to stop. Restart with the same published link to resume the existing subscription. The helper listens only on this computer, accepts reads from the Calendar site or `http://localhost:3000` with the matching private path, and fetches only the configured feed. It cannot grant access to unpublished calendars or feeds requiring authentication.

### Format support

The app loads [ical.js 2.2.1](https://github.com/kewisch/ical.js/tree/v2.2.1) ([source](https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz), [MPL 2.0](https://riccetn.github.io/calendar/ical-LICENSE.txt)) in a worker on demand. It reads events, recurring occurrences, exceptions and cancellations, using embedded time zones or the browser's time zone data with the CLDR Windows mapping. All-day dates keep their calendar dates. Event titles, locations and times are saved. Descriptions, attendees and attachments are omitted. Each feed is limited to 10 MiB and 10,000 events in the sync window, with bounds on processing time and recurrence expansion.

## Outlook Calendar

Open **Connect Outlook Calendar** in the sidebar or the Calendars drawer. If the site already has an application ID, choose **Continue with Microsoft**, sign in to an Outlook.com or Microsoft 365 mailbox, select calendars and choose **Sync selected**. Otherwise, register an app first.

### Register a Microsoft application

1. In [Microsoft Entra](https://entra.microsoft.com/), open **App registrations → New registration**. You need permission to register apps in a Microsoft Entra directory. If your organization restricts app registration or consent, ask your administrator for help.
2. Name the app and choose **Accounts in any organizational directory and personal Microsoft accounts**.
3. Under **Redirect URI**, choose **Single-page application (SPA)**. For this site, enter exactly `https://riccetn.github.io/calendar/outlook-redirect.html` and choose **Register**. For a local development registration use `http://localhost:3000/outlook-redirect.html`. The app uses authorization code flow with PKCE. Leave implicit grants disabled.
4. Open **API permissions → Add a permission → Microsoft Graph → Delegated permissions**. Select **Calendars.ReadBasic** and choose **Add permissions**. You can remove the default `User.Read` permission from a new registration dedicated to Calendar. No mail or write permissions are needed.
5. In **Overview**, copy the public **Application (client) ID**. Paste it under **Microsoft Entra setup** in Calendar and choose **Continue with Microsoft**. Never create or paste a client secret for Calendar.

If sign-in fails, allow popups and check that **Authentication** lists the exact redirect URI shown by Calendar under the SPA platform. Make sure the account has an Outlook mailbox.

To supply the public ID for all visitors, optionally set the GitHub Actions variable `OUTLOOK_CLIENT_ID` under **Settings → Secrets and variables → Actions → Variables** and rerun **Calendar Pages**. For local builds, set the same environment variable before `npm run build`. The build embeds this ID in the HTML.

### Outlook sync and privacy

Blue events are locked. Make changes in Outlook. Calendar reads the previous 30 days, today and the next 90 days. It refreshes about every 15 minutes while the tab is visible and authorized. Choose **Sync now** to refresh immediately. If a calendar refresh fails, the last complete copy stays visible. Check **Manage** for details.

Tokens stay in memory. Calendar tries to renew access while open. After a reload, choose **Reconnect Outlook** and sign in to the same account. The public application ID, account and calendar identifiers, calendar names, sync status, event titles, times and locations stay in IndexedDB. Anyone using this browser profile can see the saved events even after sign-out.

Uncheck a calendar to hide it. Use **Manage → Choose calendars** to remove individual calendars, or **Manage → Disconnect Outlook** to clear all Outlook copies on this device. To revoke access at Microsoft, use [personal account permissions](https://account.live.com/consent/Manage) or [My Apps](https://myapplications.microsoft.com/) for work and school accounts.

## Google Calendar

Open **Connect Google Calendar** in the sidebar or the Calendars drawer. Access is read only by default. If the site already has a client ID, choose whether to enable editing, continue with Google, select the calendars you want and choose **Sync selected**. Otherwise, [set up a Google web client](#set-up-a-google-web-client) first.

### Sync Personal with Google

1. Check **Allow Google event editing and Personal sync** when connecting. If you already have a read-only connection, choose **Manage → Enable editing and Personal sync** or **Reconnect Google**.
2. Choose **Continue with Google** and grant event access. Under **Sync Personal with Google**, choose one calendar you can edit. Leave this setting off if you only want to edit Google events directly.
3. Choose **Sync selected** and confirm the calendar. **Two-way sync includes past and future events, locations and notes.** People with access to that Google calendar may see your Personal events.

Create, edit or delete an event in either calendar to update both. Editable Google events appear once under **Personal** and stay available offline. Supported repeating events include skipped and moved dates. Invitations, events with guests, locked or special events and repeat rules Personal cannot represent stay in the Google view.

The app syncs when you save a Personal event and about every 15 minutes while the tab is visible and connected. Choose **Sync now** for an immediate refresh. You can edit Personal offline. When you reconnect, independent changes merge automatically. If both sides changed the same field or one deleted an event the other edited, use **Review conflicts** to choose which version to keep.

To stop, use **Manage → Choose calendars**, set **Sync Personal with Google** to **Off** and choose **Sync selected**. Stopping or disconnecting leaves events in both calendars. Events originally imported from Google sync only with their original account and calendar. Changing the destination keeps those events on this device and leaves previous Google copies in place.

### Edit Google events directly

With editing enabled, use the **Calendar** menu in **New event** to save directly to a writable Google calendar. Open an unlocked green event to change or delete it, or drag to move or resize it. Direct changes require an active connection. For a repeating Google event, changes apply to the selected occurrence. Manage the entire Google series, events with guests, and special or locked events in Google Calendar.

### Set up a Google web client

1. In [Google Cloud Console](https://console.cloud.google.com/), select or create a project. Enable the [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com) in that project.
2. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), choose **Get started** if prompted. Supply an app name, support email and contact email. For personal Gmail use **External**. While the app is in Testing, add your own account under [Audience → Test users](https://console.cloud.google.com/auth/audience).
3. Under [Data Access](https://console.cloud.google.com/auth/scopes), add `openid`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and `https://www.googleapis.com/auth/calendar.events.readonly`. For editing and Personal sync also add `https://www.googleapis.com/auth/calendar.events`. Save the changes. Public distribution may require verification by Google. [Google Calendar scopes](https://developers.google.com/workspace/calendar/api/auth)
4. Open [Clients](https://console.cloud.google.com/auth/clients) and choose **Create client → Web application**. Under **Authorized JavaScript origins** add `https://riccetn.github.io` for the published site. Omit the project path and trailing slash. For local development add `http://localhost:3000` to a development client. Leave redirect URIs empty for this popup flow.
5. Copy the public **Client ID** ending in `.apps.googleusercontent.com`. Paste it into the app under **Google Cloud setup** and choose **Continue with Google**. The browser never needs the client secret. Only configure it on the [optional Worker](docs/server.md).

If Google reports an origin mismatch, compare the origin shown in the app with your registered origin. Check the test user and both calendar permissions if Google denies access. Allow time for Google Cloud changes to propagate.

For a shared deployment, optionally save the public ID in **Settings → Secrets and variables → Actions → Variables** as `GOOGLE_CLIENT_ID` and rerun **Calendar Pages**. For a local build set the same environment variable before `npm run build`. This embeds the public ID in the HTML. Never put secrets in this variable.

### Sync and privacy

If your saved server supports Google, **Use Calendar server** enables popup code exchange and automatic renewal when Google issues a refresh token. Uncheck it to sign in directly, including when the server is offline. [Server setup and session lifetime](docs/server.md#use-the-two-features).

Connect one account and choose multiple calendars. The Google display cache covers the previous 30 days, today and the next 90 days. Two-way Personal sync covers all dates on the linked calendar. The app refreshes while the tab is visible and authorized, about every 15 minutes. Use **Sync now** for an immediate refresh.

After **Sync selected**, you can reload the same tab without signing in again while Google access is valid. Calendar keeps the encrypted access token in that tab’s session storage and a non-exportable encryption key with the connection in IndexedDB. Scripts running on the same origin can still use the session. If the tab session ends, storage is blocked, or Google access expires or is revoked, choose **Reconnect Google** and use the same account. [Google’s browser token flow](https://developers.google.com/identity/oauth2/web/guides/use-token-model#token_expiration) requires a user action for a new token.

Uncheck a calendar to hide it. Hiding a calendar does not stop sync. Use **Manage → Choose calendars** to remove its display cache. The app keeps the public client ID, Google account identifier, selected calendar names and IDs, sync metadata, event summaries, times, locations and editable event descriptions in IndexedDB. Copies remain visible to anyone using that browser profile, even after sign-out. **Manage → Disconnect Google** clears the Google cache and connection. Personal records and a random identifier used to recognize copies on reconnect stay in the browser. Revoke the grant separately in [Google Account connections](https://myaccount.google.com/connections).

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

## Shared UI

Calendar and Audiobook Catalog use the same `@riccetn/shared-ui` package for the palette, Inter text, Archivo headings, sidebar, controls and theme switch. The build copies the fonts and licenses into `dist/fonts/` and writes the shared styles to `dist/theme.css`. The [calendar stylesheet](public/calendar.css) adds the date grids, event colors and responsive layout.

The package is pinned in `vendor/` so this repository builds independently. Edit shared components in the `shared-ui` repository. With a sibling checkout, run `npm install --no-save --ignore-scripts ../shared-ui` to preview edits, then rebuild. Use `npm ci` to restore the pinned version.

## Development tools

- Run `npm run lint` to check TypeScript and Node.js files with ESLint. Use `npm run lint:fix` to apply automatic fixes.
- Run `npm run format:check` to check formatting or `npm run format` to format TypeScript and JavaScript modules with Prettier.
- Run `npm run docs` to generate the TypeDoc API reference. Open `api-docs/index.html` locally. The generated files stay out of Git and the Calendar Pages deployment.

## GitHub Pages

In **Settings → Pages**, choose **GitHub Actions** as the source. The [Calendar Pages workflow](.github/workflows/pages.yml) builds and tests every pull request to `main`. Pushes to `main` also deploy `dist/` to GitHub Pages. To deploy again, choose **Actions → Calendar Pages → Run workflow** on `main`.

The app uses relative asset URLs so it works at the project path `/calendar/`. Only the compiled client and static assets are published. Each visitor gets a separate browser database.

## Design guide

These design documents and their mockups include planned features such as offline reload and backups.

| Document | What it covers |
| --- | --- |
| [Using the calendar](docs/experience.md) | Desktop and mobile layouts, editing, calendar selection, accessibility and offline states |
| [Browser architecture](docs/architecture.md) | Native APIs, TypeScript contracts, IndexedDB transactions and concurrent changes |
| [DOM rendering](docs/rendering.md) | HTML structure, rendering example, event handling and focus preservation |
| [Shared UI](#shared-ui) | Styles, fonts and the theme switch shared with Audiobook Catalog |
| [Calendar sync](docs/sync.md) | Google and Microsoft permissions, requests, recurrence, refresh and recovery |
| [Implementation and acceptance tests](docs/verification.md) | Delivery sequence, provider checks and failure scenarios |
