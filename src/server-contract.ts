const googleIdentity = ['openid', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly']
export const googleScopes = [...googleIdentity, 'https://www.googleapis.com/auth/calendar.events.readonly']
export const googleWriteScopes = [...googleIdentity, 'https://www.googleapis.com/auth/calendar.events']

export const validClientId = (id: string) =>
  /^[0-9]+(?:-[a-zA-Z0-9_-]+)?\.apps\.googleusercontent\.com$/.test(id)

const publishers = new Set([
  'https://outlook.office.com',
  'https://outlook.office365.com',
  'https://outlook.live.com',
])

export const feedLimit = 10 * 1024 * 1024

// Check the actual stream too. A publisher can omit or understate its length.
export async function boundedText(message: Request | Response, limit: number) {
  const reader = message.body?.getReader()
  if (!reader) return ''
  if (Number(message.headers.get('Content-Length')) > limit) {
    void reader.cancel()
    return
  }
  const decoder = new TextDecoder()
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    limit -= value.length
    if (limit < 0) {
      void reader.cancel()
      return
    }
    text += decoder.decode(value, { stream: true })
  }
}

export function outlookFeed(url: URL) {
  return (
    publishers.has(url.origin) &&
    !url.username &&
    !url.password &&
    /^\/owa\/calendar\/.+\.ics$/i.test(url.pathname)
  )
}
