import { add, clock, daysBetween, editable, format, layout, reschedule, stamp, timeLabel } from './model.js'
import type { DragMode, Item } from './model.js'
import { el } from './dom.js'

export type Surface = 'timed' | 'banner' | 'month' | 'agenda'

function describe(item: Item) {
  const short = (day: string) => format(day, { month: 'short', day: 'numeric' })
  const start = short(item.start)
  if (item.allDay) {
    const last = add(item.end, -1)
    return start + (item.start.slice(0, 10) === last ? ' · All day' : ' – ' + short(last))
  }
  if (!daysBetween(item.start, item.end)) return start + ' · ' + timeLabel(item)
  return start + ' ' + clock(item.start) + ' – ' + short(item.end) + ' ' + clock(item.end)
}

function preview(root: HTMLElement, item: Item, surface: Surface) {
  const selector = { timed: '.day-column', banner: '.day-head', month: '.month-cell', agenda: '.agenda-day' }[
    surface
  ]
  for (const cell of root.querySelectorAll<HTMLElement>(selector)) {
    const d = cell.dataset.day!
    if (item.start >= stamp(d, 1440) || item.end <= stamp(d)) continue
    if (surface !== 'timed') {
      cell.classList.add('drop-target')
      continue
    }
    const { start, end } = layout([item], d)[0]
    const ghost = el('div', 'drag-block', item.title)
    ghost.style.top = start / 14.4 + '%'
    ghost.style.height = (end - start) / 14.4 + '%'
    cell.append(ghost)
  }
}

function clearPreview(root: HTMLElement) {
  root.querySelectorAll('.drop-target').forEach((cell) => cell.classList.remove('drop-target'))
  root.querySelectorAll('.drag-block').forEach((block) => block.remove())
}

function dayAt(surface: Surface, x: number, y: number) {
  const hit = document.elementFromPoint(x, y)
  if (surface === 'banner') {
    if (!hit?.closest('.all-day, .date-strip')) return
    return Array.from(document.querySelectorAll<HTMLElement>('.day-head')).find((head) => {
      const r = head.getBoundingClientRect()
      return r.left <= x && x < r.right
    })?.dataset.day
  }
  return hit?.closest<HTMLElement>('.day-column, .month-cell, .agenda-day, .agenda .day-head')?.dataset.day
}

export function enableDrag(
  card: HTMLButtonElement,
  item: Item,
  surface: Surface,
  day: string,
  save: (value: Item, original: Item) => Promise<void>,
  lastDay = day,
) {
  if (!editable(item)) return
  const vertical = surface === 'timed' || (surface === 'agenda' && !item.allDay)
  card.classList.add('movable', vertical ? 'vertical' : 'horizontal')
  card.title += ' · Drag to move, drag an edge to resize'
  function handle(mode: DragMode) {
    const grip = el('span', 'grip ' + mode)
    grip.dataset.mode = mode
    grip.setAttribute('aria-hidden', 'true')
    grip.title = mode === 'move' ? 'Move event' : 'Change ' + mode
    card.append(grip)
  }
  if (item.start >= stamp(day)) handle('start')
  if (item.end <= stamp(lastDay, 1440)) handle('end')
  if (surface === 'agenda') handle('move')

  card.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || !down.isPrimary) return
    const handle = (down.target as HTMLElement).closest<HTMLElement>('.grip')
    // Keep the agenda scrollable by touch outside the dedicated grips.
    if (down.pointerType === 'touch' && surface === 'agenda' && !handle) return
    const mode = (handle?.dataset.mode ?? 'move') as DragMode
    const root = card.closest<HTMLElement>('#content')!
    const scroller = root.querySelector<HTMLElement>('.hours, .agenda-list')
    const grid = root.querySelector<HTMLElement>('.timeline')
    const initialTop = grid?.getBoundingClientRect().top ?? 0
    const anchor = surface === 'banner' ? (dayAt(surface, down.clientX, down.clientY) ?? day) : day
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const label = el('div', 'drag-label')
    let active = false
    let candidate: Item | undefined
    let frame = 0
    let x = down.clientX,
      y = down.clientY
    card.setPointerCapture(down.pointerId)

    function update() {
      const target = dayAt(surface, x, y)
      let next: Item | undefined
      if (target) {
        let delta = daysBetween(anchor, target) * 1440
        if (surface === 'timed' && grid) {
          const rect = grid.getBoundingClientRect()
          const dy = y - down.clientY - (rect.top - initialTop)
          delta += Math.round((dy / rect.height) * 96) * 15
        } else if (surface === 'agenda' && vertical && mode !== 'move') {
          delta = Math.round((y - down.clientY) / 15) * 15
        }
        next = reschedule(item, mode, delta)
        if (next === item) next = undefined
      }
      if (candidate?.start !== next?.start || candidate?.end !== next?.end) {
        clearPreview(root)
        if (next) preview(root, next, surface)
      }
      candidate = next
      label.textContent = next ? describe(next) : 'Release to cancel'
      label.style.left = Math.max(6, Math.min(x + 12, innerWidth - label.offsetWidth - 6)) + 'px'
      label.style.top = (y < 60 ? y + 24 : y - 50) + 'px'
    }

    // Scroll only while the pointer is inside the edge of a visible track.
    function autoScroll() {
      if (!card.isConnected) return finish(false)
      const speed = (v: number, lo: number, hi: number) =>
        v < lo || v > hi ? 0 : v - lo < 28 ? -6 : hi - v < 28 ? 6 : 0
      const box = root.getBoundingClientRect()
      const left = root.scrollLeft
      root.scrollLeft += speed(x, box.left, box.right)
      const track = scroller ?? root
      const top = track.scrollTop
      if (surface !== 'banner' && !(surface === 'agenda' && vertical && mode !== 'move')) {
        const rect = track.getBoundingClientRect()
        track.scrollTop += speed(y, rect.top, rect.bottom)
      }
      if (left !== root.scrollLeft || top !== track.scrollTop) update()
      frame = requestAnimationFrame(autoScroll)
    }

    function finish(commit: boolean) {
      controller.abort()
      cancelAnimationFrame(frame)
      card.classList.remove('dragging')
      label.remove()
      clearPreview(root)
      if (active || handle) {
        // Pointer capture sends a synthetic click to the card after pointerup.
        const suppress = (e: MouseEvent) => {
          if (e.detail) {
            e.preventDefault()
            e.stopImmediatePropagation()
          }
        }
        card.addEventListener('click', suppress, { once: true, capture: true })
        card.addEventListener('pointerdown', () => card.removeEventListener('click', suppress, true), {
          once: true,
        })
      }
      if (commit && active && candidate && (candidate.start !== item.start || candidate.end !== item.end))
        void save(candidate, item)
    }

    card.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId !== down.pointerId) return
        x = e.clientX
        y = e.clientY
        if (!active) {
          if (Math.hypot(x - down.clientX, y - down.clientY) < 5) return
          active = true
          card.classList.add('dragging')
          document.body.append(label)
          frame = requestAnimationFrame(autoScroll)
        }
        update()
      },
      options,
    )
    card.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== down.pointerId) return
        if (active) {
          x = e.clientX
          y = e.clientY
          update()
        }
        finish(true)
      },
      options,
    )
    card.addEventListener('lostpointercapture', () => finish(false), options)
    card.addEventListener('pointercancel', () => finish(false), options)
    window.addEventListener('blur', () => finish(false), options)
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') finish(false)
      },
      options,
    )
  })
}
