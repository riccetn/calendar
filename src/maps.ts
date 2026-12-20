import { button, el } from './dom.js'

export function mapUrls(location: string, key: string) {
  const place = location.trim()
  if (!place || /(?:[a-z][\w+.-]*:\/\/|www\.|mailto:|tel:|sip:|@)/i.test(place)) return
  if (
    /\b(?:zoom|(?:microsoft |ms )?teams meeting|google meet|webex|online|virtual|remote|meet\.google\.com|teams\.microsoft\.com)\b/i.test(
      place,
    ) ||
    /^(?:(?:microsoft|ms) )?teams$/i.test(place)
  )
    return

  const query = encodeURIComponent(place)
  return {
    search: 'https://www.google.com/maps/search/?api=1&query=' + query,
    directions: 'https://www.google.com/maps/dir/?api=1&destination=' + query,
    embed: key
      ? 'https://www.google.com/maps/embed/v1/place?key=' + encodeURIComponent(key) + '&q=' + query
      : '',
  }
}

function link(label: string, url: string) {
  const a = el('a', 'link', label)
  a.href = url
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  return a
}

export function eventMap(location: string) {
  const container = el('div', 'event-map')
  const key = document.querySelector<HTMLMetaElement>('meta[name="maps-embed-key"]')?.content ?? ''
  const urls = mapUrls(location, key)
  if (!urls) return container

  if (urls.embed) {
    const toggle = button('Show map', 'link', () => {
      const current = container.querySelector('iframe')
      if (current) current.remove()
      else {
        const frame = el('iframe')
        frame.title = 'Google Maps · ' + location
        frame.referrerPolicy = 'strict-origin-when-cross-origin'
        frame.allowFullscreen = true
        frame.src = urls.embed
        container.append(frame)
      }
      toggle.textContent = current ? 'Show map' : 'Hide map'
      toggle.setAttribute('aria-expanded', String(!current))
    })
    toggle.setAttribute('aria-expanded', 'false')
    container.append(toggle)
  }
  container.append(link('Open in Google Maps', urls.search), link('Directions', urls.directions))
  return container
}
