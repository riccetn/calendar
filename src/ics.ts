import type { ParseRequest } from './ics-parse.js'
import { syncWindow } from './sync.js'
import type { Snapshot } from './sync.js'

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
const limit = 10 * 1024 * 1024

export async function fetchFeed(url: string, signal: AbortSignal) {
  try {
    const response = await fetch(feedUrl(url), {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    })
    if (!response.ok || !response.body)
      throw new FeedError('The publisher did not return a calendar. Check that the link is still published.')
    if (Number(response.headers.get('Content-Length')) > limit) {
      void response.body.cancel()
      throw new FeedError(tooLarge)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let size = 0,
      text = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      size += value.length
      if (size > limit) {
        void reader.cancel()
        throw new FeedError(tooLarge)
      }
      text += decoder.decode(value, { stream: true })
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof FeedError) throw e
    throw new FeedError(
      'Could not read the link. Check your connection. If the publisher blocks browser access (CORS), use the local helper.',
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
