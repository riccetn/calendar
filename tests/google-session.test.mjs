import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearGoogleSession, prepareGoogleSession, restoreGoogleSession } from '../dist/google-session.js'

const connection = () => ({
  clientId: '12345-example.apps.googleusercontent.com',
  subject: 'verified-subject',
  calendars: [],
  revision: 'original',
})
const token = { access: 'fake-access-token', expires: Date.now() + 60000 }

function tab(t) {
  const entries = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: (key) => entries.delete(key),
    },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original)
    else delete globalThis.sessionStorage
  })
  return entries
}

test('a committed Google session survives reloads and snapshot revisions without extending expiry', async (t) => {
  const entries = tab(t)
  const account = connection()
  const commit = await prepareGoogleSession(account, token)
  assert.equal(entries.size, 0)
  commit()
  assert.equal(entries.size, 1)
  assert.ok(![...entries.values()][0].includes(token.access))
  assert.ok(!JSON.stringify(account).includes(token.access))
  assert.equal(account.sessionKey.extractable, false)
  const reloaded = structuredClone(account)
  assert.deepEqual(await restoreGoogleSession(reloaded), token)
  reloaded.revision = 'refreshed'
  assert.deepEqual(await restoreGoogleSession(reloaded), token)
  clearGoogleSession()
  assert.equal(await restoreGoogleSession(reloaded), undefined)
  assert.equal(entries.size, 0)
})

test('discard sessions when the account, OAuth client or connection key changes', async (t) => {
  const entries = tab(t)
  const account = connection()
  const commit = await prepareGoogleSession(account, token)
  const reconnected = connection()
  await prepareGoogleSession(reconnected, token)
  for (const other of [
    { ...account, subject: 'someone-else' },
    { ...account, clientId: '4321.apps.googleusercontent.com' },
    reconnected,
    connection(),
    undefined,
  ]) {
    commit()
    assert.equal(await restoreGoogleSession(other), undefined)
    assert.equal(entries.size, 0)
  }
})

test('a browser write grant remains bound to its verified account across reloads', async (t) => {
  tab(t)
  const account = { ...connection(), googleWrite: true }
  const commit = await prepareGoogleSession(account, { ...token, googleWrite: true })
  commit()
  assert.deepEqual(await restoreGoogleSession(account), {
    ...token,
    googleWrite: true,
    subject: account.subject,
  })
  assert.equal(await restoreGoogleSession({ ...account, googleWrite: false }), undefined)
})

test('expired or damaged Google sessions are removed on reload', async (t) => {
  const entries = tab(t)
  const account = connection()
  const commit = await prepareGoogleSession(account, token)
  commit()
  const [key, encrypted] = [...entries][0]
  entries.set(key, encrypted.slice(4))
  assert.equal(await restoreGoogleSession(account), undefined)
  assert.equal(entries.size, 0)
  commit()
  t.mock.method(Date, 'now', () => token.expires)
  assert.equal(await restoreGoogleSession(account), undefined)
  assert.equal(entries.size, 0)
  commit()
  assert.equal(entries.size, 0)
})

test('blocked session storage leaves in-memory sync usable', async (t) => {
  tab(t)
  Object.defineProperty(globalThis, 'sessionStorage', {
    get() {
      throw new DOMException('Blocked', 'SecurityError')
    },
  })
  const account = connection()
  const commit = await prepareGoogleSession(account, token)
  assert.doesNotThrow(commit)
  assert.equal(await restoreGoogleSession(account), undefined)
  assert.doesNotThrow(clearGoogleSession)
})
