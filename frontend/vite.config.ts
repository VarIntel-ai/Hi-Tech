import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const target = process.env.VITE_PROXY_TARGET ?? 'http://localhost:8000'

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target, changeOrigin: true },
      // Django admin, except the app's own screens under /admin/
      '^/admin/(?!(company|series|years|audit|users|favourites|branding)/?$)': { target, changeOrigin: true },
      '/static': { target, changeOrigin: true },
    },
  },
})
