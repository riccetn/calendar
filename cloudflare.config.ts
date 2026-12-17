import { bindings, defineConfig } from 'cf/config'

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'calendar-server',
    entrypoint: 'server/worker.ts',
    compatibilityDate: '2026-10-01',
    workersDev: true,
    // MSAL requires the exact /outlook-redirect.html popup URL.
    assets: { htmlHandling: 'none' },
    env: {
      ASSETS: bindings.assets(),
      ALLOWED_ORIGINS: bindings.text(
        'https://riccetn.github.io, http://127.0.0.1:3000, http://localhost:3000',
      ),
      GOOGLE_CLIENT_ID: bindings.text(process.env.GOOGLE_CLIENT_ID?.trim() || ''),
      // Vite reads only declared secrets from .dev.vars. In production, set
      // secrets on the Worker separately so a first deploy needs neither.
      ...(mode === 'development' ? { SERVER_KEY: bindings.secret() } : {}),
      ...(mode === 'development' && process.env.GOOGLE_CLIENT_ID
        ? { GOOGLE_CLIENT_SECRET: bindings.secret() }
        : {}),
    },
  },
}))
