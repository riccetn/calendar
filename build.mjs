import { cp, copyFile, readFile, writeFile } from 'node:fs/promises'
import { copyAssets, stylesheet, themeHead, themeSwitch } from '@riccetn/shared-ui'

await cp('public', 'dist', { recursive: true })
copyAssets('dist')
await writeFile('dist/theme.css', stylesheet)
const page = await readFile('public/index.html', 'utf8')
await writeFile(
  'dist/index.html',
  page
    .replace('<!-- theme-head -->', themeHead('calendar-theme'))
    .replace('<!-- theme-switch -->', themeSwitch),
)

// A browser OAuth client ID is public. Never embed credentials or tokens.
const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
if (clientId) {
  const { validClientId } = await import('./dist/google.js')
  if (!validClientId(clientId)) throw Error('Expected a Google Web application client ID')
  const html = await readFile('dist/index.html', 'utf8')
  await writeFile(
    'dist/index.html',
    html.replace('name="google-client-id" content=""', 'name="google-client-id" content="' + clientId + '"'),
  )
}

// This browser key must be restricted to Maps Embed API and the deployed origins.
const mapsKey = process.env.GOOGLE_MAPS_EMBED_KEY?.trim()
if (mapsKey) {
  if (!/^[a-zA-Z0-9_-]+$/.test(mapsKey)) throw Error('Invalid Maps Embed key')
  const html = await readFile('dist/index.html', 'utf8')
  await writeFile(
    'dist/index.html',
    html.replace('name="maps-embed-key" content=""', 'name="maps-embed-key" content="' + mapsKey + '"'),
  )
}

// Serve the pinned MSAL browser and popup bridge scripts locally.
const azure = 'node_modules/@azure/msal-browser/'
await copyFile(azure + 'lib/msal-browser.min.js', 'dist/msal-browser.min.js')
await copyFile(azure + 'lib/redirect-bridge/msal-redirect-bridge.min.js', 'dist/msal-redirect-bridge.min.js')
await copyFile(azure + 'LICENSE', 'dist/msal-LICENSE.txt')

const cldr = 'node_modules/cldr-core/'
const data = JSON.parse(await readFile(cldr + 'supplemental/windowsZones.json', 'utf8'))
const zones = data.supplemental.windowsZones.mapTimezones
  .map((entry) => entry.mapZone)
  .filter((zone) => zone._territory === '001')
  .map((zone) => [zone._other, zone._type])
await writeFile(
  'dist/windows-zones.js',
  '// Unicode CLDR, see unicode-LICENSE.txt\nexport const windowsZones = ' +
    JSON.stringify(Object.fromEntries(zones)) +
    '\n',
)
await copyFile(cldr + 'LICENSE', 'dist/unicode-LICENSE.txt')

const microsoftId = process.env.OUTLOOK_CLIENT_ID?.trim()
if (microsoftId) {
  const { validClientId } = await import('./dist/outlook-ui.js')
  if (!validClientId(microsoftId)) throw Error('Expected a Microsoft Entra application client ID')
  const html = await readFile('dist/index.html', 'utf8')
  await writeFile(
    'dist/index.html',
    html.replace(
      'name="outlook-client-id" content=""',
      'name="outlook-client-id" content="' + microsoftId + '"',
    ),
  )
}

// Only the iCalendar worker imports this library.
await copyFile('node_modules/ical.js/dist/ical.min.js', 'dist/ical-lib.js')
await copyFile('node_modules/ical.js/LICENSE', 'dist/ical-LICENSE.txt')
