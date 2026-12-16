import type { Provider } from './sync.js'

export const validClientId = (id: string) => /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)
export const redirectUri = () => new URL('./outlook-redirect.html', location.href).href

// Load Graph handling and the Windows zone table only on demand.
export const outlook: Provider = {
  id: 'outlook',
  title: 'Outlook Calendar',
  setup: 'Microsoft Entra setup',
  instructions:
    'Register a single-page application with delegated Microsoft Graph permission Calendars.ReadBasic. Use this exact redirect URI.',
  address: redirectUri,
  clientLabel: 'Application (client) ID',
  placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  invalid: 'Enter the application ID from the app registration overview.',
  revokeUrl: 'https://account.live.com/consent/Manage',
  validClientId,
  async prepare(id) {
    return (await import('./outlook.js')).prepare(id)
  },
  async identity(session) {
    return (await import('./outlook.js')).identity(session)
  },
  async listCalendars(session, signal) {
    return (await import('./outlook.js')).listCalendars(session, signal)
  },
  async download(cal, window, session, signal) {
    return (await import('./outlook.js')).download(cal, window, session, signal)
  },
}
