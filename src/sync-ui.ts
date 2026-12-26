import { button, el, get, icon } from './dom.js'
import { modal, show } from './dialogs.js'
import { add, format, providerNames } from './model.js'
import type { EventFields, ImportedItem, Item, Repeat, View } from './model.js'
import { displayTime, outsideWindow, refreshPeriod, SyncError, syncWindow, when } from './sync.js'
import type { Calendar, Connection, Provider, Session, Snapshot } from './sync.js'
import { commitPersonalSync, personalOwner, readAll, readConnection, replaceConnection } from './store.js'
import { isPersonalCopy, saveGoogle, syncPersonal } from './google-write.js'
import type { Conflict, Resolution } from './google-personal.js'
import { repeatOptions } from './repeat.js'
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
  text.append(el('span', 'secondary', name + (cal.writable ? ' · Can edit' : ' · Read only')))
  row.append(input, check, text)
  if (!cal.writable) row.append(icon('lock'))
  return row
}

export async function setupSync(
  provider: Provider,
  db: IDBDatabase,
  redraw: () => void,
  reloadPersonal: () => Promise<void>,
) {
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
  let pending = !!account?.personal
  let retryPersonal = 0
  let personalError = ''
  let conflicts: Conflict[] = []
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

  function target() {
    return account?.calendars.find((cal) => cal.id === account?.personal?.calendarId)
  }

  function writable() {
    return account?.googleWrite && authorized()?.googleWrite
      ? account.calendars.filter((cal) => cal.writable)
      : []
  }

  function paint() {
    panel.replaceChildren()
    if (id === 'google') {
      const personal = get('personal-status')
      const dest = target()
      personal.textContent = dest ? 'Two-way sync · ' + dest.name : 'On this device'
    }
    if (!account) {
      panel.append(button('Connect ' + title, 'link connect', () => signIn()))
      return
    }
    const editable = writable()
    for (const cal of account.calendars)
      panel.append(
        sourceRow({ id: cal.id, name: cal.name, writable: editable.includes(cal) }, name, hidden, redraw),
      )
    const last = Math.min(...account.calendars.map((c) => c.synced))
    const cached = last ? 'Last sync ' + when(last) : 'Sync incomplete'
    const status = el('div', 'sync-status secondary', task ? 'Syncing…' : cached)
    if (!task && !authorized()) status.append(el('div', '', 'Sign in to refresh'))
    if (pending && !task) status.append(el('div', '', 'Personal sync pending'))
    if (personalError) status.append(el('div', 'error', personalError))
    if (warning) status.append(el('div', 'error', warning))
    const refresh = button(authorized() ? 'Sync now' : 'Reconnect ' + name, 'link', () => {
      if (authorized()) void refreshSaved()
      else signIn()
    })
    refresh.disabled = !!task
    const manage = button('Manage', 'link', settings)
    const buttons = el('div', 'connection-actions')
    buttons.append(refresh, manage)
    if (conflicts.length && !task && authorized()) {
      buttons.append(button('Review conflicts (' + conflicts.length + ')', 'link', review))
    }
    panel.append(status, buttons)
  }

  function review() {
    drawer.close()
    show('Review sync conflicts')
    modal.append(
      el('p', 'secondary', 'Both calendars changed. Choose the version to keep on both calendars.'),
    )
    for (const conflict of conflicts) {
      const row = el('div', 'sync-row')
      for (const use of ['local', 'remote'] as const) {
        const event = conflict[use]
        const label = use === 'local' ? 'Personal' : 'Google'
        row.append(el('strong', '', label + ' · ' + (event?.title ?? 'Deleted')))
        if (event) {
          const span = event.allDay
            ? event.start.slice(0, 10) + ' – ' + add(event.end, -1)
            : event.start.replace('T', ' ') + ' – ' + event.end.replace('T', ' ')
          row.append(el('div', 'secondary', span))
          if (event.repeat)
            row.append(
              el(
                'div',
                '',
                repeatOptions(event.start)[event.repeat.pattern] +
                  (event.repeat.until ? ' through ' + event.repeat.until : ''),
              ),
            )
          for (const [d, change] of Object.entries(event.repeat?.exceptions ?? {})) {
            row.append(
              el('div', 'secondary', d + ' · ' + (change ? Object.values(change).join(' · ') : 'Skipped')),
            )
          }
          if (event.location) row.append(el('div', '', event.location))
          if (event.notes) row.append(el('p', '', event.notes))
        }
        row.append(
          button(
            event ? 'Keep ' + label + ' version' : 'Delete from both calendars',
            event ? 'link' : 'danger',
            () => {
              if (!event && !confirm('Delete the remaining version of this event?')) return
              modal.close()
              pending = true
              retryPersonal = 0
              void reconcile({ ...conflict, use })
            },
          ),
        )
      }
      modal.append(row)
    }
  }

  async function reload() {
    const current = await readConnection(db, id)
    if (current?.revision === account?.revision) return
    task?.abort()
    task = undefined
    if (
      current?.subject !== account?.subject ||
      current?.clientId !== account?.clientId ||
      current?.googleWrite !== account?.googleWrite
    ) {
      clearSession()
      hidden.clear()
    }
    account = current
    pending = false
    conflicts = []
    if (id === 'google') await reloadPersonal()
    personalError = ''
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
      conflicts = []
      pending = false
      personalError = ''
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
    if (id === 'google') {
      const dest = target()
      if (dest)
        modal.append(
          el(
            'p',
            '',
            'Personal syncs both ways with ' + dest.name + '. Change or stop sync under Choose calendars.',
          ),
        )
      if (session && !task)
        modal.append(
          button(session.googleWrite ? 'Reconnect Google' : 'Enable editing and Personal sync', 'link', () =>
            signIn(true),
          ),
        )
    }
    modal.append(
      choose,
      button('Disconnect ' + name, 'danger', () => void disconnect()),
      el('p', 'secondary', 'Disconnect clears the display cache. Personal events stay on this device.'),
      link(
        id === 'outlook' ? 'Personal Microsoft account permissions' : name + ' account permissions',
        provider.revokeUrl,
      ),
    )
    if (id === 'outlook')
      modal.append(el('br'), link('Work or school permissions', 'https://myapplications.microsoft.com/'))
  }

  function signIn(write = !!account?.googleWrite) {
    drawer.close()
    show('Connect ' + title)
    modal.append(
      el(
        'p',
        '',
        'Choose calendars to display alongside Personal.' +
          (id === 'outlook' ? ' Outlook events are read only.' : ''),
      ),
      el(
        'p',
        'secondary',
        'This browser keeps a display cache from 30 days ago through 90 days ahead. It stays visible after sign-out until you disconnect.',
      ),
    )
    const allowWrite = el('input')
    allowWrite.type = 'checkbox'
    allowWrite.checked = write
    if (id === 'google') {
      const option = el('label', 'all-check', 'Allow Google event editing and Personal sync')
      option.prepend(allowWrite)
      modal.append(
        option,
        el(
          'p',
          'secondary',
          'Enable this to edit Google events. If you also choose a calendar for two-way sync, Personal will include editable events from all dates.',
        ),
      )
    }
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
    const connect = button(caption, 'btn primary', () => {})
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
        const login = await provider.prepare(
          clientId,
          useServer.checked ? server : undefined,
          allowWrite.checked,
        )
        if (current !== attempt || !connect.isConnected) return
        connect.textContent = caption
        connect.disabled = false
        connect.onclick = async () => {
          error.textContent = ''
          connect.disabled = true
          input.disabled = true
          useServer.disabled = true
          allowWrite.disabled = true
          try {
            const active = await login()
            if (modal.open && connect.isConnected) await picker(active, clientId)
            else active.dispose?.()
          } catch (e) {
            error.textContent = message(e)
            connect.disabled = false
            useServer.disabled = false
            allowWrite.disabled = false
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
    allowWrite.onchange = prepare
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
        'Select calendars to display. Deselecting one clears its display cache and leaves Personal events in place.'
      if (!available.length) throw Error('This account has no readable calendars.')
      const selected = new Set(account?.calendars.map((c) => c.id))
      const list = el('div', id + '-picker connection-picker')
      const destination = el('select')
      destination.add(new Option('Off · Keep Personal on this device', ''))
      const boxes = new Map<string, HTMLInputElement>()
      for (const cal of available) {
        if (cal.writable)
          destination.add(new Option(cal.name, cal.id, false, account?.personal?.calendarId === cal.id))
      }
      if (active !== session)
        modal.addEventListener(
          'close',
          () => {
            if (active !== session) active.dispose?.()
          },
          { once: true },
        )
      const apply = button('Sync selected', 'btn primary', () => {
        const chosen = available.filter((c) => selected.has(c.id))
        if (!chosen.length) return
        if (account?.revision !== before || task) {
          progress.textContent = 'Calendar selection changed in another tab. Close this dialog and try again.'
          return
        }
        if (Date.now() < nextAttempt) {
          progress.textContent = 'Try again after ' + when(nextAttempt) + '.'
          return
        }
        if (
          destination.value &&
          destination.value !== account?.personal?.calendarId &&
          !confirm(
            'Sync Personal both ways with “' +
              destination.selectedOptions[0].text +
              '” (' +
              destination.value +
              ')? This includes existing and future events and notes. People with calendar access may see them. Edits and deletions in either calendar will apply to both.',
          )
        )
          return
        modal.close()
        if (session !== active) clearSession()
        session = active
        void sync(clientId, subject, chosen, false, destination.value)
      })
      const update = () => {
        apply.disabled = !available.some((c) => selected.has(c.id))
      }
      for (const cal of available) {
        const label = el(
          'label',
          'all-check',
          cal.name + (active.googleWrite && !cal.writable ? ' · Read only' : ''),
        )
        const box = el('input')
        box.type = 'checkbox'
        box.checked = selected.has(cal.id)
        boxes.set(cal.id, box)
        box.onchange = () => {
          if (box.checked) selected.add(cal.id)
          else {
            selected.delete(cal.id)
            if (destination.value === cal.id) destination.value = ''
          }
          update()
        }
        label.prepend(box)
        list.append(label)
      }
      update()
      modal.append(list)
      if (active.googleWrite) {
        const field = el('label', 'field', 'Sync Personal with Google')
        destination.onchange = () => {
          const box = boxes.get(destination.value)
          if (box && !box.checked) box.click()
        }
        destination.disabled = destination.options.length === 1
        field.append(destination)
        modal.append(
          field,
          el(
            'p',
            'secondary',
            destination.disabled
              ? 'No writable Google calendars are available.'
              : 'Two-way sync includes events and notes from both calendars. Invitations and complex schedules stay in Google. Turning sync off leaves events in both calendars.',
          ),
        )
      }
      modal.append(apply)
    } catch (e) {
      if (active !== session) active.dispose?.()
      else if (!signal.aborted && e instanceof SyncError && e.status === 401) {
        clearSession()
        paint()
      }
      if (!signal.aborted && progress.isConnected) {
        progress.className = 'error'
        progress.textContent = message(e)
        modal.append(button('Try again', 'link', () => signIn()))
      }
    } finally {
      controller.abort()
    }
  }

  function applyLimits(e: unknown) {
    if (e instanceof SyncError) {
      if (e.status === 401) clearSession()
      nextAttempt = Math.max(nextAttempt, e.retryAt)
    }
  }

  function noteFailure(e: unknown) {
    applyLimits(e)
    warning = message(e)
  }

  async function sync(
    clientId: string,
    subject: string,
    chosen: Calendar[],
    checkAccess: boolean,
    destination?: string,
  ) {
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
          calendars.push({ ...cached, writable: cal.writable, error: message(e) })
        }
      }
      signal.throwIfAborted()
      const next: Connection | undefined = calendars.length
        ? { clientId, subject, calendars, revision: crypto.randomUUID() }
        : undefined
      if (next && id === 'google' && active.googleWrite) {
        next.googleWrite = true
        if (destination && chosen.some((cal) => cal.writable && cal.id === destination))
          next.personal = {
            calendarId: destination,
            owner: previous?.personal?.owner ?? (await personalOwner(db)),
            state: previous?.personal?.calendarId === destination ? previous.personal.state : undefined,
          }
        else if (destination)
          warning = 'Personal sync stopped because the Google calendar is no longer writable.'
      }
      if (next && previous?.sessionKey) next.sessionKey = previous.sessionKey
      const saveSession =
        next && (!checkAccess || active.googleGrant) && authorized()
          ? await sessionCache?.prepare(next, active)
          : undefined
      signal.throwIfAborted()
      await replaceConnection(db, id, previous, next)
      if (signal.aborted) return
      account = next
      if (!next?.personal || next.personal.calendarId !== previous?.personal?.calendarId) conflicts = []
      pending = !!account?.personal
      personalError = ''
      retryPersonal = 0
      if (!account) clearSession()
      else if (saveSession && active === authorized()) saveSession()
      channel?.postMessage('changed')
    } catch (e) {
      if (signal.aborted) return
      if (!checkAccess) clearSession()
      noteFailure(e)
      await reload()
    } finally {
      if (task === controller) {
        task = undefined
        paint()
        redraw()
        void reconcile()
      }
    }
  }

  async function refreshSaved() {
    if (account)
      await sync(account.clientId, account.subject, account.calendars, true, account.personal?.calendarId)
  }

  // Personal changes commit locally first. Coalesce edits during network
  // activity and reconcile from IndexedDB again on reload or reconnect.
  function personalChanged() {
    if (!account?.personal) return
    pending = true
    retryPersonal = 0
    paint()
    void reconcile()
  }

  async function reconcile(resolution?: Resolution) {
    const active = authorized()
    const current = account
    if (
      !pending ||
      task ||
      !current?.personal ||
      !active ||
      !navigator.onLine ||
      Date.now() < Math.max(nextAttempt, retryPersonal)
    )
      return
    pending = false
    const controller = new AbortController()
    const { signal } = controller
    task = controller
    personalError = ''
    paint()
    try {
      const run = async () => {
        const saved = await readConnection(db, 'google')
        signal.throwIfAborted()
        if (saved?.revision !== current.revision) return reload()
        const items = await readAll(db)
        const result = await syncPersonal(current, active, signal, items, resolution)
        if (!result || !current.personal) return
        const next: Connection = {
          ...current,
          revision: crypto.randomUUID(),
          personal: { ...current.personal, state: result.state },
        }
        // Retire stale expanded rows when a local deletion reached Google
        // before the next refresh of the display snapshot.
        next.calendars = current.calendars.map((c) =>
          c.id !== current.personal?.calendarId
            ? c
            : { ...c, events: c.events.filter((item) => !isPersonalCopy(next, item)) },
        )
        if (!(await commitPersonalSync(db, current, next, items, result.items, signal))) {
          signal.throwIfAborted()
          pending = true
          return reload()
        }
        if (signal.aborted) return
        account = next
        conflicts = result.conflicts
        await reloadPersonal()
        channel?.postMessage('changed')
        if (result.issue) throw result.issue
      }
      if (navigator.locks) await navigator.locks.request('calendar-personal-google', { signal }, run)
      else await run()
    } catch (e) {
      if (signal.aborted) return
      pending = true
      retryPersonal = Date.now() + refreshPeriod
      applyLimits(e)
      personalError = 'Personal sync incomplete. ' + message(e)
    } finally {
      if (task === controller) {
        task = undefined
        paint()
        redraw()
        if (pending && !personalError) void reconcile()
      }
    }
  }

  async function save(
    calendarId: string,
    event: EventFields & { repeat?: Repeat },
    remove: boolean,
    before?: ImportedItem,
  ) {
    const active = authorized()
    const current = account
    if (id !== 'google' || !current || !active) throw new SyncError('Reconnect Google to save changes.')
    if (task) throw new SyncError('Google is syncing. Wait for sync to finish and try again.')
    if (Date.now() < nextAttempt) throw new SyncError('Try again after ' + when(nextAttempt) + '.')
    const controller = new AbortController()
    task = controller
    paint()
    try {
      if ((await readConnection(db, id))?.revision !== current.revision)
        throw new SyncError('Calendar selection changed. Reopen this event.')
      await saveGoogle(current, active, controller.signal, calendarId, event, before, remove)
      hidden.delete(calendarId)
    } catch (e) {
      if (controller.signal.aborted) throw new SyncError('Calendar selection changed. Reopen this event.')
      applyLimits(e)
      warning =
        e instanceof TypeError || e instanceof DOMException
          ? 'Could not confirm the Google change. Check your connection and sync again.'
          : message(e)
      throw new SyncError(warning)
    } finally {
      if (task === controller) {
        task = undefined
        paint()
        if (warning) redraw()
      }
    }
    await refreshSaved()
  }

  function tick() {
    if (!account || document.hidden || task) return
    const hadWriteAccess = session?.googleWrite
    if (!authorized()) {
      paint()
      if (hadWriteAccess) redraw()
      return
    }
    if (
      navigator.onLine &&
      Date.now() >= nextAttempt &&
      Date.now() - lastCheck >= refreshPeriod &&
      !modal.open
    )
      void refreshSaved()
    else if (pending) void reconcile()
  }

  if (channel) channel.onmessage = () => void reload()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void reload().then(tick)
  })
  window.addEventListener('online', () => {
    retryPersonal = 0
    tick()
  })
  setInterval(tick, 60000)
  paint()
  if (session) tick()

  function events(key: string, view: View) {
    const shown = account?.calendars.filter((cal) => !hidden.has(cal.id)) ?? []
    const outside = shown.some((cal) => outsideWindow(cal.window, key, view))
    const incomplete = shown.some((cal) => cal.error)
    notice.textContent =
      personalError ||
      warning ||
      (conflicts.length ? 'Personal and Google both changed. Review conflicts in Calendars.' : '') ||
      (incomplete
        ? name + ' refresh incomplete. Check Manage for details.'
        : outside
          ? 'Some dates are outside the ' + name + ' sync range.'
          : '')
    notice.hidden = !notice.textContent
    const current = account
    const allowed = writable()
    return shown.flatMap((cal) =>
      cal.events
        .filter((item) => !current?.personal || !isPersonalCopy(current, item))
        .map((item) => {
          const visible = displayTime(item)
          return visible.google?.editable && !allowed.includes(cal)
            ? { ...visible, google: { ...visible.google, editable: false } }
            : visible
        }),
    )
  }

  function options(item?: Item) {
    const detached =
      item?.source === 'personal' &&
      item.id.startsWith('personal-google-') &&
      !account?.personal?.state?.base.has(item.id)
    return { calendars: writable(), target: detached ? undefined : target()?.name }
  }

  return { events, personalChanged, save, options }
}
