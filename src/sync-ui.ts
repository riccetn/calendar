import { button, el, get, icon } from './dom.js'
import { modal, show } from './dialogs.js'
import { add, format, providerNames } from './model.js'
import type { View } from './model.js'
import { displayTime, outsideWindow, refreshPeriod, SyncError, syncWindow, when } from './sync.js'
import type { Calendar, Connection, Provider, Session, Snapshot } from './sync.js'
import { readConnection, replaceConnection } from './store.js'
import { getServer } from './server.js'

const dayLabel = (d: string) => format(d, { day: 'numeric', month: 'short', year: 'numeric' })

function link(text: string, href: string) {
  const a = el('a', '', text)
  a.href = href
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  return a
}

export function sourceRow(cal: Calendar, name: string, hidden: Set<string>, redraw: () => void) {
  const row = el('label', 'source')
  const input = el('input')
  input.type = 'checkbox'
  input.checked = !hidden.has(cal.id)
  input.setAttribute('aria-label', cal.name + ' · ' + name)
  input.onchange = () => {
    if (input.checked) hidden.delete(cal.id)
    else hidden.add(cal.id)
    redraw()
  }
  const check = el('span', 'check')
  check.append(icon('check'))
  const text = el('span', 'source-text', cal.name)
  text.append(el('span', 'secondary', name + ' · Read only'))
  row.append(input, check, text, icon('lock'))
  return row
}

export async function setupSync(provider: Provider, db: IDBDatabase, redraw: () => void) {
  const { id, title, identity, listCalendars, download, sessionCache } = provider
  const name = providerNames[id]
  const message = (error: unknown) =>
    error instanceof SyncError
      ? error.message
      : error instanceof TypeError || error instanceof DOMException
        ? 'Could not refresh ' + name + '. Check your connection and try again.'
        : error instanceof Error
          ? error.message
          : name + ' could not refresh.'
  const panel = get(id)
  const notice = get(id + '-notice')
  const drawer = get<HTMLDialogElement>('drawer')
  const configured =
    document.querySelector<HTMLMetaElement>('meta[name="' + id + '-client-id"]')?.content ?? ''
  const hidden = new Set<string>()
  const channel =
    typeof BroadcastChannel === 'function' ? new BroadcastChannel('calendar-' + id + '-v3') : undefined
  let account = await readConnection(db, id)
  let session = await sessionCache?.restore(account)
  let task: AbortController | undefined
  let warning = ''
  let nextAttempt = 0
  let lastCheck = session && account ? Math.min(...account.calendars.map((cal) => cal.synced)) : 0

  function clearSession() {
    session?.dispose?.()
    session = undefined
    sessionCache?.clear()
  }

  function authorized() {
    if (session && !session.renew && session.expires <= Date.now()) clearSession()
    return session
  }

  function paint() {
    panel.replaceChildren()
    if (!account) {
      panel.append(button('Connect ' + title, 'link connect', signIn))
      return
    }
    for (const cal of account.calendars) {
      panel.append(sourceRow(cal, name, hidden, redraw))
    }
    const last = Math.min(...account.calendars.map((c) => c.synced))
    const cached = last ? 'Last sync ' + when(last) : 'Sync incomplete'
    const status = el('div', 'sync-status secondary', task ? 'Syncing…' : cached)
    if (!task && !authorized()) status.append(el('div', '', 'Sign in to refresh'))
    if (warning) status.append(el('div', 'error', warning))
    const refresh = button(authorized() ? 'Sync now' : 'Reconnect ' + name, 'link', () => {
      if (authorized()) void refreshSaved()
      else signIn()
    })
    refresh.disabled = !!task
    const manage = button('Manage', 'link', settings)
    const buttons = el('div', 'connection-actions')
    buttons.append(refresh, manage)
    panel.append(status, buttons)
  }

  async function reload() {
    const current = await readConnection(db, id)
    if (current?.revision === account?.revision) return
    task?.abort()
    task = undefined
    if (current?.subject !== account?.subject || current?.clientId !== account?.clientId) {
      clearSession()
      hidden.clear()
    }
    account = current
    warning = ''
    paint()
    redraw()
  }

  async function disconnect() {
    if (
      !confirm(
        'Remove ' +
          name +
          ' calendars and their cached events from this browser? Personal events and originals will stay unchanged.',
      )
    )
      return
    task?.abort()
    task = undefined
    clearSession()
    try {
      await replaceConnection(db, id, account)
      account = undefined
      hidden.clear()
      warning = ''
      nextAttempt = 0
      modal.close()
      channel?.postMessage('changed')
      paint()
      redraw()
    } catch {
      modal.append(el('p', 'error', 'Could not remove the cache. Reload and retry.'))
    }
  }

  function settings() {
    if (!account) return
    drawer.close()
    show(title)
    modal.append(
      el(
        'p',
        'secondary',
        'Visible calendars can be hidden in the sidebar. Stop syncing a calendar to remove its saved events.',
      ),
    )
    for (const cal of account.calendars) {
      const row = el('div', 'sync-row')
      row.append(el('strong', '', cal.name))
      if (cal.synced)
        row.append(
          el(
            'div',
            'secondary',
            'Synced ' +
              when(cal.synced) +
              ' · ' +
              dayLabel(cal.window.first) +
              ' – ' +
              dayLabel(add(cal.window.until, -1)),
          ),
        )
      if (cal.error) row.append(el('div', 'error', cal.error))
      modal.append(row)
    }
    const choose = button(authorized() ? 'Choose calendars' : 'Reconnect ' + name, 'link', () => {
      const active = authorized()
      if (active && account) void picker(active, account.clientId, account.subject)
      else signIn()
    })
    choose.disabled = !!task
    if (id === 'google' && session && !task && (session.googleGrant || getServer()?.google))
      modal.append(button('Reconnect Google', 'link', signIn))
    modal.append(
      choose,
      button('Disconnect ' + name, 'danger', () => void disconnect()),
      el('p', 'secondary', 'Disconnect clears local copies. Manage your permissions at the provider.'),
      link(
        id === 'outlook' ? 'Personal Microsoft account permissions' : name + ' account permissions',
        provider.revokeUrl,
      ),
    )
    if (id === 'outlook')
      modal.append(el('br'), link('Work or school permissions', 'https://myapplications.microsoft.com/'))
  }

  function signIn() {
    drawer.close()
    show('Connect ' + title)
    modal.append(
      el('p', '', 'Choose calendars to display alongside Personal. ' + name + ' events are read only.'),
      el(
        'p',
        'secondary',
        'This browser will keep copies from 30 days ago through 90 days ahead. They stay visible after sign-out until you disconnect.',
      ),
    )
    if (id === 'google')
      modal.append(
        el('p', 'secondary', 'This tab stays connected across reloads until Google access expires.'),
      )
    const server = id === 'google' ? getServer() : undefined
    const saved = account?.clientId || configured || server?.google || ''
    const useServer = el('input')
    useServer.type = 'checkbox'
    useServer.checked = !!server?.google
    if (server?.google) {
      const option = el('label', 'all-check', 'Use Calendar server for Google sign-in and automatic renewal')
      option.prepend(useServer)
      modal.append(option)
    }
    const input = el('input')
    input.value = server?.google || saved
    input.disabled = useServer.checked
    input.autocomplete = 'off'
    input.placeholder = provider.placeholder
    input.spellcheck = false
    const field = el('label', 'field', provider.clientLabel)
    field.append(input)
    const help = el('details', id + '-help connection-help')
    help.open = !saved
    help.append(
      el('summary', '', provider.setup),
      el('p', '', provider.instructions),
      el('code', '', provider.address()),
      el('p', '', 'Enter only the public client ID. Never enter a client secret.'),
      link('Setup instructions', 'https://github.com/riccetn/calendar#' + id + '-calendar'),
      field,
    )
    const error = el('p', 'error')
    error.setAttribute('role', 'alert')
    const caption = 'Continue with ' + (id === 'outlook' ? 'Microsoft' : name)
    const connect = button(caption, 'primary solid', () => {})
    modal.append(help, error, connect)
    let attempt = 0
    async function prepare() {
      const current = ++attempt
      const clientId = input.value.trim()
      error.textContent = ''
      connect.textContent = caption
      connect.disabled = true
      if (!provider.validClientId(clientId)) {
        help.open = true
        if (clientId) error.textContent = provider.invalid
        return
      }
      connect.textContent = 'Loading…'
      try {
        const login = await provider.prepare(clientId, useServer.checked ? server : undefined)
        if (current !== attempt || !connect.isConnected) return
        connect.textContent = caption
        connect.disabled = false
        connect.onclick = async () => {
          error.textContent = ''
          connect.disabled = true
          input.disabled = true
          useServer.disabled = true
          try {
            const active = await login()
            if (modal.open && connect.isConnected) await picker(active, clientId)
            else active.dispose?.()
          } catch (e) {
            error.textContent = message(e)
            connect.disabled = false
            useServer.disabled = false
            input.disabled = useServer.checked
          }
        }
      } catch (e) {
        if (current !== attempt) return
        error.textContent = message(e)
        connect.textContent = 'Retry'
        connect.disabled = false
        connect.onclick = prepare
      }
    }
    input.oninput = prepare
    useServer.onchange = () => {
      input.disabled = useServer.checked
      input.value = useServer.checked && server ? server.google : saved
      void prepare()
    }
    void prepare()
  }

  async function picker(active: Session, clientId: string, knownSubject?: string) {
    const before = account?.revision
    show('Choose calendars')
    const progress = el('p', 'secondary', 'Loading your calendars…')
    modal.append(progress)
    const controller = new AbortController()
    const { signal } = controller
    modal.addEventListener('close', () => controller.abort(), { once: true, signal })
    try {
      const subject = knownSubject ?? (await identity(active, signal))
      if (account && subject !== account.subject)
        throw Error(
          'This is a different ' + name + ' account. Reconnect the original account or disconnect it first.',
        )
      const available = await listCalendars(active, signal)
      if (signal.aborted || !progress.isConnected) {
        if (active !== session) active.dispose?.()
        return
      }
      progress.textContent =
        'Select calendars to sync. Deselecting a calendar removes its copies from this device.'
      if (!available.length) throw Error('This account has no readable calendars.')
      const selected = new Set(account?.calendars.map((c) => c.id))
      const list = el('div', id + '-picker connection-picker')
      if (active !== session)
        modal.addEventListener(
          'close',
          () => {
            if (active !== session) active.dispose?.()
          },
          { once: true },
        )
      const apply = button('Sync selected', 'primary solid', () => {
        const chosen = available.filter((c) => selected.has(c.id))
        if (!chosen.length) return
        if (account?.revision !== before) {
          progress.textContent = 'Calendar selection changed in another tab. Close this dialog and try again.'
          return
        }
        modal.close()
        if (session !== active) clearSession()
        session = active
        void sync(clientId, subject, chosen)
      })
      const update = () => {
        apply.disabled = !available.some((c) => selected.has(c.id))
      }
      for (const cal of available) {
        const label = el('label', 'all-check', cal.name)
        const box = el('input')
        box.type = 'checkbox'
        box.checked = selected.has(cal.id)
        box.onchange = () => {
          if (box.checked) selected.add(cal.id)
          else selected.delete(cal.id)
          update()
        }
        label.prepend(box)
        list.append(label)
      }
      update()
      modal.append(list, apply)
    } catch (e) {
      if (active !== session) active.dispose?.()
      else if (!signal.aborted && e instanceof SyncError && e.status === 401) {
        clearSession()
        paint()
      }
      if (!signal.aborted && progress.isConnected) {
        progress.className = 'error'
        progress.textContent = message(e)
        modal.append(button('Try again', 'link', signIn))
      }
    } finally {
      controller.abort()
    }
  }

  function noteFailure(e: unknown) {
    if (e instanceof SyncError) {
      if (e.status === 401) clearSession()
      nextAttempt = Math.max(nextAttempt, e.retryAt)
    }
    warning = message(e)
  }

  async function sync(clientId: string, subject: string, chosen: Calendar[], checkAccess = false) {
    const active = authorized()
    if (!active || task) return
    if (Date.now() < nextAttempt) {
      warning = name + ' is busy. Try again after ' + when(nextAttempt) + '.'
      paint()
      return
    }
    const previous = account
    const controller = new AbortController()
    task = controller
    const { signal } = controller
    const window = syncWindow()
    warning = ''
    lastCheck = Date.now()
    paint()
    if (!account) panel.replaceChildren(el('p', 'secondary', 'Syncing ' + name + ' calendars…'))
    try {
      if (checkAccess) {
        const available = await listCalendars(active, signal)
        chosen = available.filter((c) => chosen.some((old) => old.id === c.id))
        if (chosen.length !== previous?.calendars.length)
          warning = 'A calendar is no longer available. Its local copy was removed.'
      }
      const calendars: Snapshot[] = []
      for (const cal of chosen) {
        const prior = previous?.calendars.find((c) => c.id === cal.id)
        try {
          signal.throwIfAborted()
          if (!authorized() || nextAttempt > Date.now()) throw Error(warning || 'Reconnect to sync.')
          calendars.push(await download(cal, window, active, signal))
        } catch (e) {
          signal.throwIfAborted()
          noteFailure(e)
          const cached = prior ?? { ...cal, events: [], synced: 0, window }
          calendars.push({ ...cached, error: message(e) })
        }
      }
      signal.throwIfAborted()
      const next: Connection | undefined = calendars.length
        ? { clientId, subject, calendars, revision: crypto.randomUUID() }
        : undefined
      if (next && previous?.sessionKey) next.sessionKey = previous.sessionKey
      const saveSession =
        next && (!checkAccess || active.googleGrant) && authorized()
          ? await sessionCache?.prepare(next, active)
          : undefined
      signal.throwIfAborted()
      await replaceConnection(db, id, previous, next)
      if (signal.aborted) return
      account = next
      if (!account) clearSession()
      else if (saveSession && active === authorized()) saveSession()
      channel?.postMessage('changed')
    } catch (e) {
      if (signal.aborted) return
      noteFailure(e)
      await reload()
    } finally {
      if (task === controller) {
        task = undefined
        paint()
        redraw()
      }
    }
  }

  async function refreshSaved() {
    if (account) await sync(account.clientId, account.subject, account.calendars, true)
  }

  function tick() {
    if (!account || document.hidden || task) return
    if (!authorized()) {
      paint()
      return
    }
    if (
      navigator.onLine &&
      Date.now() >= nextAttempt &&
      Date.now() - lastCheck >= refreshPeriod &&
      !modal.open
    )
      void refreshSaved()
  }

  if (channel) channel.onmessage = () => void reload()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void reload().then(tick)
  })
  window.addEventListener('online', tick)
  setInterval(tick, 60000)
  paint()
  if (session) tick()

  return (key: string, view: View) => {
    const shown = account?.calendars.filter((cal) => !hidden.has(cal.id)) ?? []
    const outside = shown.some((cal) => outsideWindow(cal.window, key, view))
    const incomplete = shown.some((cal) => cal.error)
    notice.textContent =
      warning ||
      (incomplete
        ? name + ' refresh incomplete. Check Manage for details.'
        : outside
          ? 'Some dates are outside the ' + name + ' sync range.'
          : '')
    notice.hidden = !notice.textContent
    return shown.flatMap((cal) => cal.events.map(displayTime))
  }
}
