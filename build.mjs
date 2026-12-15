import { cp, copyFile, readFile, writeFile } from 'node:fs/promises'

await cp('public', 'dist', { recursive: true })
await copyFile('docs/theme.css', 'dist/theme.css')

// A browser OAuth client ID is public. Never embed credentials or tokens.
const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
if (clientId) {
  const { validClientId } = await import('./dist/google.js')
  if (!validClientId(clientId)) throw Error('Expected a Google Web application client ID')
  const html = await readFile('dist/index.html','utf8')
  await writeFile('dist/index.html',html.replace('name="google-client-id" content=""',
    'name="google-client-id" content="'+clientId+'"'))
}
