// Optional local reader for publishers that do not enable browser CORS.
// Run with Node.js 24. No installation, configuration file or URL arguments.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

const host = '127.0.0.1:48261'
const origins = new Set(['https://riccetn.github.io', 'http://localhost:3000'])
const outlook = new Set([
  'https://outlook.office.com',
  'https://outlook.office365.com',
  'https://outlook.live.com',
])

async function readCalendar(source) {
  const signal = AbortSignal.timeout(25000)
  let url = source
  for (let i = 0; i < 5; i++) {
    const response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit' })
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      await response.body?.cancel()
      const next = new URL(response.headers.get('location'), url)
      if (
        next.username ||
        next.password ||
        (next.origin !== source.origin && !(outlook.has(source.origin) && outlook.has(next.origin)))
      )
        break
      url = next
      continue
    }
    if (!response.ok || !response.body) break
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 10 * 1024 * 1024) throw Error()
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks).toString('utf8').trim()
    if (!/^BEGIN:VCALENDAR\r?\n/i.test(data) || !/\nEND:VCALENDAR$/i.test(data)) break
    return data
  }
  throw Error()
}

export function createHelper(value) {
  const source = new URL(value.trim().replace(/^webcal:\/\//i, 'https://'))
  if (source.protocol !== 'https:' || source.username || source.password) throw Error()
  source.hash = ''
  // A stable local link lets a saved subscription reconnect after a restart.
  const path = '/' + createHash('sha256').update(source.href).digest('hex') + '.ics'
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin
    if (
      req.headers.host !== host ||
      req.url !== path ||
      !origins.has(origin) ||
      !['GET', 'OPTIONS'].includes(req.method)
    ) {
      res.writeHead(403).end()
      return
    }
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET')
      res.setHeader('Access-Control-Allow-Private-Network', 'true')
      res.writeHead(204).end()
      return
    }
    try {
      const data = await readCalendar(source)
      res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8' }).end(data)
    } catch {
      res.writeHead(502).end()
    }
  })
  return { server, link: 'http://' + host + path }
}

if (import.meta.main) {
  // Avoid shell history, terminal echo and persisting the original link.
  const output = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  const prompt = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) })
  console.log('Paste the published HTTPS calendar link and press Enter. Your input is hidden.')
  const value = await prompt.question('')
  prompt.close()
  try {
    const { server, link } = createHelper(value)
    server.on('error', () => {
      console.error('Cannot open port 48261. Check whether the helper is already running.')
      process.exitCode = 1
    })
    server.listen(48261, '127.0.0.1', () => {
      console.log('Paste the following private link into Calendar and leave this window open.')
      console.log(link)
      console.log('Press Ctrl+C to stop.')
    })
  } catch {
    console.error('Enter a published HTTPS or webcal link without a username or password.')
    process.exitCode = 1
  }
}
