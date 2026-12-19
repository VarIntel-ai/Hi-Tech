import type { CapacitorConfig } from '@capacitor/cli'

/**
 * The Android app. Its screens are the web app (frontend/), built and copied into www/,
 * and served inside the app from https://localhost. It talks to the ERP server chosen on
 * the first screen (company code → https://<code>.varintel.ai).
 *
 * CAP_DEV=1 (build.sh dev) lets the app reach a test server on the Mac over plain http
 * (http://10.0.2.2:8081 from the virtual phone): the app's own pages are then served from
 * http://localhost too, because a page loaded over https may not call a plain http address.
 * That server must list http://localhost in CORS_ALLOWED_ORIGINS. Never in a build for staff.
 */
const dev = process.env.CAP_DEV === '1'

const config: CapacitorConfig = {
  appId: 'ai.varintel.erp',
  appName: 'VarIntel',
  webDir: 'www',
  server: dev ? { cleartext: true, androidScheme: 'http' } : undefined,
  plugins: {
    // Edge to edge: the screens draw under the status bar and gesture bar and leave room for them
    // themselves (frontend/src/index.css, --safe-top / --safe-bottom), from values Capacitor passes in.
    SystemBars: { insetsHandling: 'css', initialViewportFitValueHint: 'cover' },
  },
}

export default config
