# Optional Calendar server

Calendar runs on static hosting without contacting a Worker. A Worker of your own can read published Outlook feeds that block cross-origin requests and handle Google OAuth. It also serves the same static app. No database is required.

**Keep using your current Calendar address to keep your data.** The Worker site and GitHub Pages have separate browser storage. You can connect the Pages app to the Worker without moving your calendars.

## Deploy on Cloudflare

1. Use Node.js 24 and run `npm ci`. Sign in with `npx cf auth login`. If you want Google sign-in, follow the [Google client setup](../README.md#set-up-a-google-web-client) and set the public `GOOGLE_CLIENT_ID` in your shell before building. For example, in PowerShell use `$env:GOOGLE_CLIENT_ID = '123-example.apps.googleusercontent.com'`. Keep it set for subsequent deployments. `OUTLOOK_CLIENT_ID` is optional and only needed for Microsoft Graph.
2. Run `npm run deploy:server`. Save the printed `https://calendar-server.<subdomain>.workers.dev` origin. To check the build without uploading, run `npm run deploy:server -- --dry-run`.
3. Generate a private server key with `node -e "console.log(crypto.randomUUID())"` and keep it in your password manager. Run the following command and paste the key at the prompt.

   ```sh
   npx cf workers secrets update SERVER_KEY --worker calendar-server --type secret_text
   ```

4. For Google, store the **matching web client secret** using the next command. Skip this step to use only the Outlook relay. Keep both [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/) out of Git and the static build.

   ```sh
   npx cf workers secrets update GOOGLE_CLIENT_SECRET --worker calendar-server --type secret_text
   ```

5. Open **Calendar server** in the sidebar or Calendars drawer. Enter the Worker origin and the server key. Choose **Check and save**. The result shows whether Google is configured. Check again after changing the Worker settings. **Forget server** stops future Worker requests and removes the saved address and key. It leaves subscriptions and cached events in place.

The Worker accepts its own origin and the exact origins in [cloudflare.config.ts](../cloudflare.config.ts). For a fork, replace the Pages origin and remove any origins you do not use. All projects on a single Pages origin share browser storage. Only use origins and Workers you trust. The browser stores the server key in local storage, readable by scripts on that origin. Replace the Worker secret and update each browser if the key leaks.

## Use the two features

- **Outlook** — Paste the original published ICS link under **Add iCalendar link** or choose **Sync now** for an existing subscription. The Worker accepts HTTPS paths under `/owa/calendar/` ending in `.ics` on `outlook.office.com`, `outlook.office365.com` and `outlook.live.com`. It checks every redirect, limits feeds to 10 MiB and returns only complete iCalendar responses. The private URL goes in a POST body. The Worker sees the URL and feed contents, so keep request bodies and subrequest URLs out of logs. If the Worker cannot be reached, Calendar tries a direct request. Other publishers and local helper links always go directly to their host.
- **Google** — Register each origin where you open Calendar under **Authorized JavaScript origins**. The [Google Identity Services popup](https://developers.google.com/identity/oauth2/web/guides/use-code-model) uses the calling page origin for code exchange. No callback page is needed. Connect or reconnect Google with **Use Calendar server** checked. Uncheck it to use browser-only sign-in. Calendar reads and writes events directly through Google. Redeploy older Workers before enabling [Google editing and Personal sync](../README.md#sync-personal-with-google) so they recognize the event editing scope on sign-in and renewal.

When Google issues a refresh token, the Worker encrypts it in a ticket bound to the calling origin and Google client, valid for up to seven days. The browser keeps that ticket with the access token in the encrypted tab session after **Sync selected**. The Worker stores no per-user records. A ticket authorizes renewal, so treat it like a credential. If Google omits a refresh token, access lasts until the access token expires. Reconnect if needed. **Disconnect Google** clears local copies and the session. To invalidate the grant at Google, use [Google Account connections](https://myaccount.google.com/connections).

## Local development

Put `SERVER_KEY=<development key>` in an ignored `.dev.vars` file in the project root. For Google, add `GOOGLE_CLIENT_SECRET=<development secret>` there and set the matching public `GOOGLE_CLIENT_ID` in the shell. Run `npm run dev:server` and open the printed URL. Use that origin in **Calendar server** and in the Google development client. Restart after TypeScript edits to rebuild the browser files.

## GitHub Actions

The [Calendar server workflow](../.github/workflows/server.yml) tests and deploys on pushes to main or manual runs on main when both `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are configured as repository secrets. Use a token scoped to deploy Workers in your account. Set the public client IDs as repository variables. Set the Worker secrets separately as above. The existing Pages workflow runs independently.
