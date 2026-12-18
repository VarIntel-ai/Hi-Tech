import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// The console talks only to /api/platform/ on the backend. The backend serves it only at a platform address
// (PLATFORM_HOSTS), so the dev proxy sends that host name: PLATFORM_HOST, default platform.localhost.
const target = process.env.VITE_PROXY_TARGET ?? 'http://localhost:8000'
const host = process.env.PLATFORM_HOST ?? 'platform.localhost'

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host: true,
    port: 5174,
    proxy: { '/api': { target, changeOrigin: false, headers: { host } } },
  },
})
