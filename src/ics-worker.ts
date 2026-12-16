import { parseFeed } from './ics-parse.js'
import type { ParseRequest } from './ics-parse.js'

// Never send raw parser errors (which can include private feed data) to the UI.
self.onmessage = ({ data }: MessageEvent<ParseRequest>) => {
  try {
    self.postMessage(parseFeed(data))
  } catch {
    self.postMessage(null)
  }
}
