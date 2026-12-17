import { button, el } from './dom.js'
import { modal, show } from './dialogs.js'
import { checkServer, getServer, saveServer, serverOrigin } from './server.js'

export function serverSettings() {
  show('Calendar server')
  const saved = getServer()
  const address = el('input')
  address.type = 'url'
  address.value = saved?.origin ?? location.origin
  address.autocomplete = 'off'
  address.spellcheck = false
  const url = el('label', 'field', 'Server address')
  url.append(address)
  const key = el('input')
  key.type = 'password'
  key.autocomplete = 'off'
  if (saved) key.placeholder = 'Leave blank to keep the current key'
  const field = el('label', 'field', 'Server key')
  field.append(key)
  const status = el('p', 'secondary')
  status.setAttribute('role', 'status')
  const actions = el('div', 'dialog-actions')
  const remove = button('Forget server', 'danger', () => {
    try {
      saveServer()
      modal.close()
    } catch {
      status.textContent = 'Could not clear the server settings. Check site storage.'
    }
  })
  const connect = button('Check and save', 'solid primary', async () => {
    connect.disabled = remove.disabled = address.disabled = key.disabled = true
    status.textContent = 'Checking server…'
    status.className = 'secondary'
    try {
      const origin = serverOrigin(address.value.trim())
      const secret = key.value.trim() || (origin === saved?.origin ? saved.key : '')
      if (!secret) throw Error('Enter the server key for this address.')
      const server = await checkServer({ origin, key: secret, google: '' })
      if (!modal.open || !connect.isConnected) return
      saveServer(server)
      serverSettings()
    } catch (e) {
      status.className = 'error'
      status.textContent =
        e instanceof TypeError || e instanceof DOMException
          ? 'Check the server address, network, allowed origins and site storage.'
          : e instanceof Error
            ? e.message
            : 'Could not save this server.'
    } finally {
      connect.disabled = remove.disabled = address.disabled = key.disabled = false
    }
  })
  if (saved) {
    actions.append(remove)
    status.textContent = saved.google
      ? 'Saved for Outlook links and Google sign-in.'
      : 'Saved for Outlook links. Google uses browser sign-in.'
  }
  actions.append(connect)
  const help = el('a', '', 'Set up a Cloudflare Worker')
  help.href = 'https://github.com/riccetn/calendar/blob/main/docs/server.md'
  help.target = '_blank'
  help.rel = 'noopener noreferrer'
  modal.append(
    el(
      'p',
      '',
      'Calendar works without a server. Use only a server you trust. It receives private Outlook ICS links and can handle Google sign-in and renewal.',
    ),
    el(
      'p',
      'secondary',
      'This browser saves the address and server key. Never enter a Google client secret here.',
    ),
    url,
    field,
    help,
    status,
    actions,
  )
}
