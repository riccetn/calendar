import type { OAuth } from './google.js'
import { identity } from './google.js'
import { getServer, requestServer } from './server.js'
import type { Server } from './server.js'
import { googleScopes, googleWriteScopes } from './server-contract.js'
import type { Session } from './sync.js'
import { SyncError } from './sync.js'

async function serverToken(
  server: Server,
  route: 'code' | 'refresh',
  value: string,
  signal: AbortSignal,
  write: boolean,
): Promise<Session> {
  const response = await requestServer(
    server,
    'google/' + route,
    value,
    AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  )
  if (!response.ok) {
    if (response.status === 403) throw new SyncError('Allow the requested Google calendar permissions.', 401)
    if (response.status === 401) throw new SyncError('Check the server key and reconnect Google.', 401)
    throw new SyncError('Google sign-in through Calendar server failed. Retry or use browser sign-in.')
  }
  const { access, expiresIn, ticket, until, googleWrite } = await response.json()
  if (write && googleWrite !== true) throw new SyncError('Reconnect Google and allow event editing.', 401)
  if (typeof access !== 'string' || !access || !Number.isFinite(expiresIn) || expiresIn <= 30)
    throw new SyncError('Invalid reply from Calendar server.')
  const session: Session = { access, expires: Date.now() + expiresIn * 1000 - 30000 }
  if (write) session.googleWrite = true
  if (typeof ticket === 'string' && ticket && Number.isFinite(until) && until > Date.now())
    session.googleGrant = { origin: server.origin, ticket, until }
  return session
}

export function attachRenewal(session: Session, clientId: string) {
  if (!session.googleGrant) return session
  session.renew = async (signal = new AbortController().signal) => {
    const server = getServer()
    const grant = session.googleGrant
    if (
      !grant ||
      grant.until <= Date.now() ||
      server?.origin !== grant.origin ||
      server.google !== clientId ||
      !session.subject
    )
      throw new SyncError('Reconnect Google to refresh your calendars.', 401)
    const fresh = await serverToken(server, 'refresh', grant.ticket, signal, !!session.googleWrite)
    if ((await identity(fresh, signal)) !== session.subject)
      throw new SyncError('Reconnect the original Google account.', 401)
    session.access = fresh.access
    session.expires = fresh.expires
    session.googleGrant = fresh.googleGrant
    if (!fresh.googleGrant) session.renew = undefined
  }
  return session
}

export function authorizeCode(auth: OAuth, server: Server, write = false): Promise<Session> {
  return new Promise((resolve, reject) => {
    auth
      .initCodeClient({
        client_id: server.google,
        scope: (write ? googleWriteScopes : googleScopes).join(' '),
        include_granted_scopes: false,
        ux_mode: 'popup',
        select_account: true,
        callback(result) {
          if (result.error || !result.code) reject(Error('Google sign-in was not completed.'))
          else
            resolve(
              serverToken(server, 'code', result.code, new AbortController().signal, write).then((session) =>
                attachRenewal(session, server.google),
              ),
            )
        },
        error_callback: () => reject(Error('Sign-in was closed or blocked. Allow popups and try again.')),
      })
      .requestCode()
  })
}
