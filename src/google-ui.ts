import type { Provider } from './sync.js'
import { authorize, download, identity, listCalendars, loadIdentity, validClientId } from './google.js'

export const google: Provider = {
  id: 'google',
  title: 'Google Calendar',
  setup: 'Google Cloud setup',
  instructions:
    'Enable the Google Calendar API and create a Web application OAuth client. Add this authorized JavaScript origin in Google Cloud.',
  address: () => location.origin,
  clientLabel: 'Google OAuth web client ID',
  placeholder: '…apps.googleusercontent.com',
  invalid: 'Enter the web client ID ending in .apps.googleusercontent.com.',
  revokeUrl: 'https://myaccount.google.com/connections',
  validClientId,
  identity,
  listCalendars,
  download,
  async prepare(id) {
    const auth = await loadIdentity()
    return () => authorize(auth, id)
  },
}
