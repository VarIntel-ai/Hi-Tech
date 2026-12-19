/**
 * Which server the app talks to.
 *
 * In a browser the screens come from the ERP server itself, so every request goes to the same
 * address ("/api/..."), exactly as before. The Android app carries its screens inside the app
 * and loads them from https://localhost on the phone, so it must call the server by its full
 * address: https://hitech.varintel.ai/api/... That address is chosen once, on the app's first
 * screen, from a short company code (hitech → https://hitech.varintel.ai), and remembered.
 */

const SERVER_KEY = 'erp.server'

/** Where company codes live: <code>.varintel.ai */
export const SERVER_DOMAIN = 'varintel.ai'

interface CapacitorGlobal {
  isNativePlatform?: () => boolean
}

/** True inside the Android app, false in any browser. */
export function isNativeApp(): boolean {
  const cap = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor
  return Boolean(cap?.isNativePlatform?.())
}

/** Addresses on the developer's own computer or office network may use plain http (an emulator reaches the Mac at 10.0.2.2). */
function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '10.0.2.2' || /^127\./.test(host) || /^192\.168\./.test(host) || /^10\./.test(host)
}

/**
 * Turns what someone types on the first screen into a server address, or null when it cannot be one.
 * - a company code ("hitech", "HiTech ") → https://hitech.varintel.ai
 * - a full address ("https://erp.example.com", "erp.example.com/") → https://erp.example.com
 * Plain http is refused except for local test addresses, because passwords would travel unprotected.
 */
export function serverFromInput(input: string): string | null {
  const text = input.trim().toLowerCase()
  if (!text) return null
  if (/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(text)) return `https://${text}.${SERVER_DOMAIN}`
  let url: URL
  try {
    url = new URL(/^[a-z]+:\/\//.test(text) ? text : `https://${text}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHost(url.hostname))) return null
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null
  if (url.username || url.password || url.search || url.hash) return null
  return url.origin
}

/** The company code shown back to the person ("https://hitech.varintel.ai" → "hitech"), or the address itself. */
export function serverLabel(server: string): string {
  const m = server.match(new RegExp(`^https://([a-z0-9-]+)\\.${SERVER_DOMAIN.replace('.', '\\.')}$`))
  return m ? m[1]! : server.replace(/^https?:\/\//, '')
}

function read(): string {
  try {
    return localStorage.getItem(SERVER_KEY) ?? ''
  } catch {
    return ''
  }
}

/** The server's address without a trailing slash; empty in a browser (same address as the page). */
export function serverUrl(): string {
  return isNativeApp() ? read() : ''
}

/** Remember the server chosen on the app's first screen (empty forgets it). */
export function setServerUrl(server: string) {
  if (server) localStorage.setItem(SERVER_KEY, server)
  else localStorage.removeItem(SERVER_KEY)
}

/** True when the app still has to ask for the company code. Always false in a browser. */
export function needsServer(): boolean {
  return isNativeApp() && !read()
}

/** Full address of an API path: apiUrl('/auth/me/') → "/api/auth/me/" in a browser, "https://hitech.varintel.ai/api/auth/me/" in the app. */
export function apiUrl(path: string): string {
  return `${serverUrl()}/api${path}`
}
