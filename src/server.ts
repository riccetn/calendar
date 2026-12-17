import { validClientId } from './server-contract.js'

const storageKey = 'calendar.server.v1'
export type Server = { origin: string; key: string; google: string }

export function serverOrigin(value: string) {
  const url = new URL(value)
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('Enter the HTTPS origin of your Worker.')
  return url.origin
}

export function getServer(): Server | undefined {
  try {
    const saved = localStorage.getItem(storageKey)
    if (!saved) return
    const server: Server = JSON.parse(saved)
    if (server.key && serverOrigin(server.origin) === server.origin) return server
  } catch {
    // A standalone installation can run with storage disabled.
  }
}

export function saveServer(server?: Server) {
  if (server) localStorage.setItem(storageKey, JSON.stringify(server))
  else localStorage.removeItem(storageKey)
}

export function requestServer(server: Server, route: string, value: string, signal: AbortSignal) {
  return fetch(server.origin + '/api/' + route, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    // Keep the Origin header on same-origin POSTs without disclosing the page path.
    referrerPolicy: 'origin',
    cache: 'no-store',
    headers: {
      'X-Server-Key': server.key,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(value),
    signal,
  })
}

export async function checkServer(server: Server) {
  const response = await requestServer(server, 'ping', '', AbortSignal.timeout(5000))
  if (response.status === 401) throw Error('Check the server key.')
  if (!response.ok) throw Error('Check the server address and allowed origins.')
  const result = await response.json()
  if (result?.outlook !== true || (result.google !== '' && !validClientId(result.google)))
    throw Error('This is not a Calendar server.')
  return { ...server, google: result.google as string }
}
