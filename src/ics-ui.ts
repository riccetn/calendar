import { button, el, get } from './dom.js'
import { modal, show } from './dialogs.js'
import { downloadFeed, FeedError, feedUrl } from './ics.js'
import type { Feed } from './ics.js'
import type { View } from './model.js'
import { readFeeds, saveFeed } from './store.js'
import { displayTime, outsideWindow, refreshPeriod, when } from './sync.js'
import { sourceRow } from './sync-ui.js'
import { getServer } from './server.js'

function message(error: unknown) {
  if (error instanceof FeedError) return error.message
  if (error instanceof DOMException && error.name === 'ConstraintError')
    return 'This link is already subscribed.'
  return 'Could not save this subscription. Check site storage and retry.'
}

export async function setupFeeds(db: IDBDatabase, redraw: () => void) {
  const panel = get('ics')
  const notice = get('ics-notice')
  const drawer = get<HTMLDialogElement>('drawer')
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('calendar-ics') : undefined
  const hidden = new Set<string>()
  const jobs = new Map<string, AbortController>()
  const failures = new Map<string, { text: string; at: number }>()
  let feeds = await readFeeds(db)

  function paint() {
    panel.replaceChildren()
    for (const feed of feeds) {
      const row = el('div', 'subscription')
      const status = el(
        'div',
        'sync-status secondary',
        jobs.has(feed.id) ? 'Syncing…' : 'Last sync ' + when(feed.synced),
      )
      if (failures.has(feed.id)) status.append(el('div', 'error', 'Refresh failed. Showing saved events.'))
      const actions = el('div', 'connection-actions')
      const refresh = button('Sync now', 'link', () => void sync(feed))
      refresh.disabled = jobs.has(feed.id)
      actions.append(
        refresh,
        button('Manage', 'link', () => edit(feed)),
      )
      row.append(sourceRow(feed, 'iCalendar', hidden, redraw), status, actions)
      panel.append(row)
    }
    panel.append(button('Add iCalendar link', 'link connect', () => edit()))
  }

  async function reload() {
    const next = await readFeeds(db)
    if (feeds.length === next.length && feeds.every((f, i) => f.revision === next[i].revision)) return
    for (const feed of feeds) {
      if (!next.some((f) => f.revision === feed.revision)) {
        jobs.get(feed.id)?.abort()
        failures.delete(feed.id)
      }
    }
    feeds = next
    paint()
    redraw()
  }

  async function save(id: string, previous?: Feed, next?: Feed) {
    await saveFeed(db, id, previous?.revision, next)
    channel?.postMessage('changed')
    await reload()
  }

  async function sync(feed: Feed) {
    if (jobs.has(feed.id)) return
    const job = new AbortController()
    jobs.set(feed.id, job)
    failures.delete(feed.id)
    paint()
    try {
      const copy = await downloadFeed(feed.id, feed.name, feed.url, job.signal)
      await save(feed.id, feed, copy)
    } catch (e) {
      if (!job.signal.aborted) {
        failures.set(feed.id, { text: message(e), at: Date.now() })
        await reload()
      }
    } finally {
      jobs.delete(feed.id)
      paint()
      redraw()
    }
  }

  function edit(feed?: Feed) {
    drawer.close()
    show(feed ? 'Manage iCalendar' : 'Add iCalendar link')
    const id = feed?.id ?? crypto.randomUUID()
    const task = new AbortController()
    const link = el('input')
    link.type = 'url'
    link.autocomplete = 'off'
    link.autocapitalize = 'off'
    link.spellcheck = false
    link.placeholder = feed ? 'Leave blank to keep the current link' : 'https://…/calendar.ics'
    const address = el('label', 'field', feed ? 'Replacement ICS link (optional)' : 'ICS link')
    address.append(link)
    const name = el('input')
    name.value = feed?.name ?? ''
    name.placeholder = 'Use the calendar’s name'
    name.maxLength = 100
    const label = el('label', 'field', 'Calendar name (optional)')
    label.append(name)
    const error = el('p', 'error', failures.get(id)?.text)
    error.setAttribute('role', 'alert')
    const help = el('a', '', 'Outlook links and browser access')
    help.href = 'https://github.com/riccetn/calendar#icalendar-links'
    help.target = '_blank'
    help.rel = 'noopener noreferrer'
    const actions = el('div', 'dialog-actions')
    const submit = button(feed ? 'Save changes' : 'Subscribe', 'solid primary', () => void apply(false))
    const remove = button('Unsubscribe', 'danger', () => {
      if (
        confirm(
          'Remove this link and its saved events from this browser? The original calendar will stay unchanged.',
        )
      )
        void apply(true)
    })
    if (feed) actions.append(remove)
    actions.append(submit)
    modal.append(
      el(
        'p',
        '',
        feed
          ? feed.events.length + ' events in the last sync. Changes must be made in the original calendar.'
          : 'Paste a published HTTPS or webcal link. In Outlook, copy the ICS link under Publish a calendar.',
      ),
      address,
      label,
      el(
        'p',
        'secondary',
        'This browser saves the private link and read-only events from 30 days ago through 90 days ahead. It checks for updates every 15 minutes while open and visible.',
      ),
      el(
        'p',
        'secondary',
        getServer()
          ? 'Published Outlook links go through your saved Calendar server.'
          : 'For Outlook links blocked by the browser, set up Calendar server in the sidebar.',
      ),
      help,
      error,
      actions,
    )
    modal.addEventListener(
      'close',
      () => {
        task.abort()
        link.value = ''
      },
      { once: true },
    )
    if (feed) name.focus()
    else link.focus()

    async function apply(deleting: boolean) {
      error.textContent = ''
      submit.disabled = remove.disabled = link.disabled = name.disabled = true
      const caption = submit.textContent
      submit.textContent = deleting ? 'Removing…' : 'Saving…'
      try {
        jobs.get(id)?.abort()
        let next: Feed | undefined
        if (!deleting) {
          const url = feedUrl(link.value.trim() || feed?.url || '')
          if (feeds.some((f) => f.id !== id && f.url === url))
            throw new FeedError('This link is already subscribed.')
          next = await downloadFeed(id, name.value.trim(), url, task.signal)
        }
        task.signal.throwIfAborted()
        await save(id, feed, next)
        if (!task.signal.aborted) modal.close()
      } catch (e) {
        if (task.signal.aborted) return
        error.textContent = message(e)
        submit.textContent = caption
        submit.disabled = remove.disabled = link.disabled = name.disabled = false
      }
    }
  }

  async function tick() {
    if (document.hidden || modal.open || !navigator.onLine) return
    // Process only one feed at a time during automatic refreshes.
    for (const feed of feeds) {
      if (document.hidden || modal.open) break
      if (
        Date.now() - (failures.get(feed.id)?.at ?? feed.synced) >= refreshPeriod &&
        feeds.some((f) => f.revision === feed.revision)
      )
        await sync(feed)
    }
  }
  if (channel) channel.onmessage = () => void reload()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void reload().then(tick)
  })
  window.addEventListener('online', tick)
  setInterval(tick, 60000)
  paint()
  void tick()

  return (key: string, view: View) => {
    const shown = feeds.filter((f) => !hidden.has(f.id))
    notice.textContent = shown.some((f) => failures.has(f.id))
      ? 'iCalendar refresh failed. Check Manage for details.'
      : shown.some((f) => outsideWindow(f.window, key, view))
        ? 'Some dates are outside the iCalendar sync range.'
        : ''
    notice.hidden = !notice.textContent
    return shown.flatMap((f) => f.events.map(displayTime))
  }
}
