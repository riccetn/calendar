import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handle } from '../server/worker.ts'
import { googleScopes, googleWriteScopes } from '../dist/server-contract.js'
import { checkServer, saveServer, serverOrigin } from '../dist/server.js'
import { fetchFeed } from '../dist/ics.js'
import { authorizeCode } from '../dist/google-server.js'
import { identity, listCalendars } from '../dist/google.js'
import { prepareGoogleSession, restoreGoogleSession } from '../dist/google-session.js'

const origin = 'https://riccetn.github.io'
const server = {
  origin: 'https://calendar.example',
  key: 'test-key',
  google: '123-example.apps.googleusercontent.com',
}
const env = {
  SERVER_KEY: server.key,
  GOOGLE_CLIENT_ID: server.google,
  GOOGLE_CLIENT_SECRET: 'worker-only',
  ALLOWED_ORIGINS: origin,
}
const signal = new AbortController().signal
const feed = 'https://outlook.office365.com/owa/calendar/private%40example.org/key/calendar.ics?x=a%2Bb'
const calendar = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR'
const grant = {
  access_token: 'access',
  scope: googleScopes.join(' '),
  expires_in: 3600,
  refresh_token: 'never-in-browser',
}

function call(route, value, send, headers = {}, bindings = env) {
  return handle(
    new Request(server.origin + '/api/' + route, {
      method: 'POST',
      headers: {
        Origin: origin,
        'X-Server-Key': server.key,
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(value),
    }),
    bindings,
    send,
  )
}

function storage(t) {
  for (const name of ['localStorage', 'sessionStorage']) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    const map = new Map()
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: {
        getItem: (k) => map.get(k),
        setItem: (k, v) => map.set(k, v),
        removeItem: (k) => map.delete(k),
      },
    })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
}

test('Worker serves the root and restricts API calls to configured origins, key and popup header', async () => {
  const root = await handle(new Request(server.origin), { ASSETS: { fetch: (req) => new Response(req.url) } })
  assert.equal(await root.text(), server.origin + '/index.html')
  const preflight = await handle(
    new Request(server.origin + '/api/outlook', { method: 'OPTIONS', headers: { Origin: origin } }),
    env,
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin)
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /X-Server-Key/)
  const bad = await call('ping', '', null, { Origin: origin + '.evil' })
  assert.equal(bad.status, 403)
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'), null)
  assert.equal((await call('ping', '', null, { 'X-Server-Key': 'wrong' })).status, 401)
  assert.equal((await call('ping', '', null, {}, {})).status, 403)
  assert.equal((await call('ping', '', null, {}, { ...env, SERVER_KEY: '' })).status, 401)
  assert.equal((await call('google/code', 'code', null, { 'X-Requested-With': '' })).status, 400)
  const noGoogle = { ...env, GOOGLE_CLIENT_SECRET: undefined }
  assert.deepEqual(await (await call('ping', '', null, { Origin: server.origin }, noGoogle)).json(), {
    outlook: true,
    google: '',
  })
  assert.equal((await call('google/code', 'code', null, {}, noGoogle)).status, 503)
  assert.equal((await call('outlook', 'a'.repeat(17000), null)).status, 413)
})

test('Outlook relay preserves signed URLs, verifies each destination and limits downloads', async () => {
  const requests = []
  const redirected = feed.replace('office365', 'office')
  const response = await call('outlook', feed, async (url, options) => {
    requests.push([url.href, options])
    return requests.length === 1 ? Response.redirect(redirected) : new Response(calendar)
  })
  assert.equal(await response.text(), calendar)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(
    requests.map(([url]) => url),
    [feed, redirected],
  )
  for (const [, options] of requests) {
    assert.equal(options.headers, undefined)
    assert.equal(options.redirect, 'manual')
  }
  for (const url of [
    feed.replace('https:', 'http:'),
    feed.replace('office365.com', 'office365.com.evil'),
    feed.replace('outlook.', 'user@outlook.'),
    feed.replace('/owa/calendar/', '/admin/'),
    feed.replace('.ics', '.html'),
    'https://127.0.0.1/owa/calendar/a.ics',
  ]) {
    const send = async () => {
      requests.push(url)
      return new Response(calendar)
    }
    assert.equal((await call('outlook', url, send)).status, 400)
    assert.equal((await call('outlook', feed, async () => Response.redirect(url))).status, 400)
  }
  assert.equal(requests.length, 2)
  assert.equal(
    (await call('outlook', feed, async () => new Response(new Uint8Array(10 * 1024 * 1024 + 1)))).status,
    413,
  )
  const login = await call('outlook', feed, async () => new Response('<html>' + feed + '</html>'))
  assert.equal(login.status, 502)
  assert.equal(await login.text(), '')
})

test('Google code exchange keeps secrets private and rejects incomplete, expired, modified or foreign grants', async (t) => {
  const sent = []
  const response = await call('google/code', 'one-time', async (url, options) => {
    sent.push({ url, ...options })
    return Response.json(grant)
  })
  const data = await response.json()
  assert.equal(sent[0].url, 'https://oauth2.googleapis.com/token')
  assert.equal(sent[0].redirect, 'manual')
  assert.equal(sent[0].body.get('redirect_uri'), origin)
  assert.equal(sent[0].body.get('client_secret'), env.GOOGLE_CLIENT_SECRET)
  assert.equal(sent[0].body.get('code'), 'one-time')
  assert.equal(data.access, grant.access_token)
  const single = await call('google/code', 'code', async () =>
    Response.json({ ...grant, refresh_token: undefined }),
  )
  assert.deepEqual(await single.json(), { access: grant.access_token, expiresIn: 3600 })
  assert.ok(data.ticket)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.ok(!JSON.stringify(data).includes(grant.refresh_token))
  assert.ok(!JSON.stringify(data).includes(env.GOOGLE_CLIENT_SECRET))
  const partial = await call('google/code', 'code', async () => Response.json({ ...grant, scope: 'openid' }))
  assert.equal(partial.status, 403)
  const rejected = await call('google/code', 'code', async () =>
    Response.json({ error: 'invalid_grant', error_description: 'private' }, { status: 400 }),
  )
  assert.equal(rejected.status, 401)
  assert.equal(await rejected.text(), '')
  const redirect = await call('google/code', 'code', async () =>
    Response.redirect('https://other.example/token', 307),
  )
  assert.equal(redirect.status, 502)
  assert.equal(redirect.headers.get('Location'), null)
  assert.equal(await redirect.text(), '')
  const send = async () => {
    sent.push('unexpected')
    return Response.json(grant)
  }
  assert.equal((await call('google/refresh', data.ticket.slice(4), send)).status, 401)
  assert.equal((await call('google/refresh', data.ticket, send, { Origin: server.origin })).status, 401)
  t.mock.method(Date, 'now', () => data.until)
  assert.equal((await call('google/refresh', data.ticket, send)).status, 401)
  assert.equal(sent.length, 1)
})

test('standalone, server-assisted and unavailable-server feed reads never proxy unrelated links', async (t) => {
  storage(t)
  for (const bad of [
    'http://calendar.example',
    'https://user@calendar.example',
    'https://calendar.example/path',
  ])
    assert.throws(() => serverOrigin(bad))
  const requests = []
  let offline = false
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options])
    if (!url.startsWith(server.origin)) return new Response('direct')
    if (offline) throw new TypeError('Offline')
    return handle(
      new Request(url, { ...options, headers: { ...options.headers, Origin: origin } }),
      env,
      async () => new Response(calendar),
    )
  })
  assert.equal(await fetchFeed(feed, signal), 'direct')
  saveServer(await checkServer({ ...server, google: '' }))
  assert.equal(await fetchFeed(feed, signal), calendar)
  assert.equal(requests[2][0], server.origin + '/api/outlook')
  assert.equal(JSON.parse(requests[2][1].body), feed)
  assert.equal(requests[2][1].redirect, 'error')
  assert.equal(await fetchFeed('https://other.example/secret.ics', signal), 'direct')
  assert.equal(requests[3][1].headers, undefined)
  offline = true
  assert.equal(await fetchFeed(feed, signal), 'direct')
  assert.equal(requests.length, 6)
  saveServer()
  assert.equal(await fetchFeed(feed, signal), 'direct')
  assert.equal(requests.length, 7)
})

test('Google popup, encrypted tab restore and renewal verify identity before reading calendars', async (t) => {
  storage(t)
  saveServer(server)
  const sent = []
  let subject = 'original'
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(url)
    if (target.origin === server.origin)
      return handle(
        new Request(url, { ...options, headers: { ...options.headers, Origin: origin } }),
        env,
        async (_, opts) => {
          sent.push(Object.fromEntries(opts.body))
          return Response.json(
            sent.length === 1 ? grant : { ...grant, access_token: 'fresh', refresh_token: undefined },
          )
        },
      )
    if (target.hostname === 'openidconnect.googleapis.com') return Response.json({ sub: subject })
    reads++
    assert.equal(options.headers.Authorization, 'Bearer fresh')
    return Response.json({ items: [] })
  })
  const auth = {
    initCodeClient(options) {
      assert.equal(options.ux_mode, 'popup')
      assert.equal(options.include_granted_scopes, false)
      assert.equal(options.client_id, server.google)
      return {
        requestCode() {
          options.callback({ code: 'code' })
        },
      }
    },
  }
  const session = await authorizeCode(auth, server)
  const account = { subject: await identity(session, signal), clientId: server.google }
  const commit = await prepareGoogleSession(account, session)
  assert.equal(await restoreGoogleSession(account), undefined)
  commit()
  t.mock.method(Date, 'now', () => session.expires + 1000)
  const restored = await restoreGoogleSession(account)
  assert.deepEqual(await listCalendars(restored, signal), [])
  assert.equal(sent[1].grant_type, 'refresh_token')
  assert.equal(sent[1].refresh_token, grant.refresh_token)
  assert.equal(restored.googleGrant.ticket, session.googleGrant.ticket)
  subject = 'other'
  restored.expires = 0
  await assert.rejects(listCalendars(restored, signal), /original Google account/)
  assert.equal(reads, 1)
  saveServer({ ...server, origin: 'https://different.example' })
  await assert.rejects(listCalendars(restored, signal), /Reconnect/)
  assert.equal(sent.length, 3)
})

test('Google write consent survives a tab reload and fails closed on a read-only renewal', async (t) => {
  storage(t)
  saveServer(server)
  let write = true
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(url)
    if (target.hostname === 'openidconnect.googleapis.com') return Response.json({ sub: 'original' })
    assert.equal(target.origin, server.origin)
    return call(target.pathname.slice(5), JSON.parse(options.body), async () =>
      Response.json({ ...grant, scope: (write ? googleWriteScopes : googleScopes).join(' ') }),
    )
  })
  const auth = {
    initCodeClient(options) {
      assert.equal(options.scope, googleWriteScopes.join(' '))
      return { requestCode: () => options.callback({ code: 'code' }) }
    },
  }
  const session = await authorizeCode(auth, server, true)
  const account = { subject: await identity(session, signal), clientId: server.google, googleWrite: true }
  const commit = await prepareGoogleSession(account, session)
  commit()
  const restored = await restoreGoogleSession(account)
  assert.ok(restored.googleWrite)
  await restored.renew()
  write = false
  await assert.rejects(restored.renew(), /allow event editing/)
  await assert.rejects(authorizeCode(auth, server, true), /allow event editing/)
})

test('a rejected Google request only retries once, even if the new token also fails', async (t) => {
  let renewals = 0
  const session = {
    access: 'old',
    expires: Date.now() + 60000,
    renew: async () => {
      renewals++
      session.access = 'new'
    },
  }
  const attempts = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    attempts.push(options.headers.Authorization)
    return new Response(null, { status: 401 })
  })
  await assert.rejects(listCalendars(session, signal), (e) => e.status === 401)
  assert.equal(renewals, 1)
  assert.deepEqual(attempts, ['Bearer old', 'Bearer new'])
})
