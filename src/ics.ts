import type { ParseRequest } from './ics-parse.js'
import { syncWindow } from './sync.js'
import type { Snapshot } from './sync.js'
import { getServer, requestServer } from './server.js'
import { boundedText, feedLimit, outlookFeed } from './server-contract.js'

export type Feed = Snapshot & { url: string; revision: string }
export class FeedError extends Error {}

export function feedUrl(value: string) {
  let link: URL
  try {
    link = new URL(value.trim().replace(/^webcal:\/\//i, 'https://'))
  } catch {
    throw new FeedError('Paste the complete HTTPS or webcal link.')
  }
  const helper = link.origin === 'http://127.0.0.1:48261' && /^\/[a-f0-9]{64}\.ics$/.test(link.pathname)
  if ((!helper && link.protocol !== 'https:') || link.username || link.password) {
    throw new FeedError('Use an HTTPS or webcal link without a username or password.')
  }
  link.hash = ''
  return link.href
}

const tooLarge = 'This feed exceeds the 10 MiB limit.'

export async function fetchFeed(url: string, signal: AbortSignal) {
  const link = feedUrl(url)
  const server = outlookFeed(new URL(link)) ? getServer() : undefined
  try {
    let response: Response | undefined
    if (server) {
      response = await requestServer(
        server,
        'outlook',
        link,
        AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      ).catch(() => undefined)
      signal.throwIfAborted()
      if (response?.status === 413) throw new FeedError(tooLarge)
      if (!response?.ok) response = undefined
    }
    response ??= await fetch(link, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    })
    if (!response.ok || !response.body)
      throw new FeedError('The publisher did not return a calendar. Check that the link is still published.')
    const text = await boundedText(response, feedLimit)
    if (text === undefined) throw new FeedError(tooLarge)
    return text
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof FeedError) throw e
    throw new FeedError(
      server
        ? 'Could not read this Outlook link. Check Calendar server settings and the published link.'
        : 'Could not read the link. If the publisher blocks browser access (CORS), set up Calendar server for Outlook or use the local helper.',
    )
  }
}

function parse(request: ParseRequest, signal: AbortSignal): Promise<Snapshot> {
  const worker = new Worker(new URL('./ics-worker.js', import.meta.url), { type: 'module' })
  const stop = AbortSignal.any([signal, AbortSignal.timeout(20000)])
  return new Promise<Snapshot>((resolve, reject) => {
    stop.onabort = () => reject(new FeedError('Calendar processing timed out.'))
    worker.onerror = () => reject(new FeedError('Could not load the iCalendar reader. Reload and retry.'))
    worker.onmessage = ({ data }) => {
      if (data) resolve(data)
      else
        reject(
          new FeedError(
            'Could not read a complete iCalendar feed. Use the published ICS link instead of the HTML sharing page.',
          ),
        )
    }
    worker.postMessage(request)
  }).finally(() => {
    stop.onabort = null
    worker.terminate()
  })
}

export async function downloadFeed(
  id: string,
  name: string,
  url: string,
  signal: AbortSignal,
): Promise<Feed> {
  const text = await fetchFeed(url, signal)
  signal.throwIfAborted()
  const snapshot = await parse({ text, id, name, window: syncWindow() }, signal)
  signal.throwIfAborted()
  return { ...snapshot, url, revision: crypto.randomUUID() }
}
