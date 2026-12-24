import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { stylesheet, themeHead, themeSwitch } from '@riccetn/shared-ui'

const read = (file) => readFileSync(new URL('../dist/' + file, import.meta.url), 'utf8')

test('Calendar ships the shared theme before its layout and uses local assets', () => {
  const page = read('index.html')
  const head = page.slice(0, page.indexOf('</head>'))
  assert.ok(head.includes(themeHead('calendar-theme')))
  assert.match(head, /href="\.\/theme\.css"[\s\S]*href="\.\/calendar\.css"/)
  assert.ok(page.slice(page.indexOf('<aside'), page.indexOf('</aside>')).includes(themeSwitch))
  assert.equal(read('theme.css'), stylesheet)
  assert.equal(
    read('shared-ui.js'),
    readFileSync(new URL(import.meta.resolve('@riccetn/shared-ui/theme')), 'utf8'),
  )
  for (const [, file] of stylesheet.matchAll(/url\('([^']+)'\)/g)) {
    assert.ok(readFileSync(new URL('../dist/' + file, import.meta.url)).length > 0, file)
  }
})
