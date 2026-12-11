import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const api = `http://127.0.0.1:${process.env.PORT ?? 3000}`

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./web/src', import.meta.url)) } },
  // One bundle for a small internal app; splitting would only add requests.
  build: { outDir: '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: api, ws: true },
      '/auth': { target: api },
      '/healthz': { target: api },
      '/mcp': { target: api },
      '/uploads': { target: api },
      '/.well-known': { target: api },
      // /oauth/consent is a page of this app; the rest of /oauth/ is the server's.
      '^/oauth/(authorize|token|register|revoke)': { target: api },
    },
  },
})
