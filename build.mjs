import { cp, copyFile } from 'node:fs/promises'

await cp('public', 'dist', { recursive: true })
await copyFile('docs/theme.css', 'dist/theme.css')
