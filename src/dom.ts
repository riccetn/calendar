export function el<K extends keyof HTMLElementTagNameMap>(tag: K, classes='', text='') {
  const element = document.createElement(tag)
  element.className = classes
  element.textContent = text
  return element
}

export function button(text: string, classes: string, fn: () => void) {
  const b = el('button', classes, text)
  b.type = 'button'
  b.onclick = fn
  return b
}

export const paths = {
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  new: 'M12 4v16M4 12h16',
  close: 'M6 6l12 12M6 18L18 6',
  drawer: 'M3 5h18M3 12h18M3 19h18',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3',
  time: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  calendar: 'M3 5h18v16H3z M7 3v4m10-4v4M3 10h18',
  check: 'M5 12l5 5L20 6'
}

export function icon(name: keyof typeof paths) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns,'svg')
  const path = document.createElementNS(ns,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  path.setAttribute('d',paths[name])
  svg.append(path)
  return svg
}
export function iconButton(name: keyof typeof paths, label: string, fn:()=>void) {
  const b = button('','icon',fn)
  b.setAttribute('aria-label',label)
  b.append(icon(name))
  return b
}
export function get<T extends HTMLElement=HTMLElement>(id: string) {
  return document.getElementById(id) as T
}
