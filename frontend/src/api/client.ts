import { memoryToken } from '../platform/secureToken'
import { apiUrl, isNativeApp } from '../platform/server'

const TOKEN_KEY = 'erp.token'
const COMPANY_KEY = 'erp.company'

export const storage = {
  // Inside the Android app the token lives in the phone's secure storage (platform/secureToken.ts).
  get token() {
    return isNativeApp() ? memoryToken.get() : localStorage.getItem(TOKEN_KEY)
  },
  set token(value: string | null) {
    if (isNativeApp()) memoryToken.set(value)
    else if (value) localStorage.setItem(TOKEN_KEY, value)
    else localStorage.removeItem(TOKEN_KEY)
  },
  get company(): number | null {
    const raw = localStorage.getItem(COMPANY_KEY)
    return raw ? Number(raw) : null
  },
  set company(value: number | null) {
    if (value) localStorage.setItem(COMPANY_KEY, String(value))
    else localStorage.removeItem(COMPANY_KEY)
  },
}

/** Error from the API, with field errors when the server sent them. */
export class ApiError extends Error {
  status: number
  fields: Record<string, string[]>

  constructor(status: number, body: unknown) {
    super(ApiError.describe(body) || `Request failed (${status})`)
    this.status = status
    this.fields = {}
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
        if (key !== 'detail') this.fields[key] = messages(value)
      }
    }
  }

  static describe(body: unknown): string {
    if (!body) return ''
    // A server page (HTML) is no message for people.
    if (typeof body === 'string') return /^\s*</.test(body) ? '' : body
    if (Array.isArray(body)) return body.map(flatten).join(' ')
    const obj = body as Record<string, unknown>
    if (typeof obj.detail === 'string') return obj.detail
    return Object.entries(obj)
      .map(([k, v]) => (k === 'non_field_errors' || k === 'detail' ? '' : `${k}: `) + messages(v).join(' '))
      .join(' · ')
  }
}

/** Messages for one field. Errors for a list of rows (e.g. invoice lines) keep their row number:
 * the server sends one entry per row, empty for rows without a problem. */
function messages(value: unknown): string[] {
  const list = ([] as unknown[]).concat(value)
  if (list.some((v) => v && typeof v === 'object' && !Array.isArray(v))) {
    return list.map((v, i) => [i, flatten(v)] as const).filter(([, m]) => m).map(([i, m]) => `Line ${i + 1}: ${m}`)
  }
  return list.map(flatten)
}

const LABELS: Record<string, string> = { qty: 'quantity', discount_pct: 'discount', item: 'item', rate: 'rate', customer_item_code: 'part no.' }

function flatten(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(flatten).join(' ')
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => flatten(v))
      .map(([k, v]) => `${LABELS[k] ?? k.replaceAll('_', ' ')}: ${flatten(v)}`)
      .join(' ')
  }
  return String(value)
}

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

/** The sign-in token and chosen company, sent with every request. */
export function authHeaders(init?: HeadersInit): Headers {
  const headers = new Headers(init)
  if (storage.token) headers.set('Authorization', `Token ${storage.token}`)
  if (storage.company) headers.set('X-Company', String(storage.company))
  return headers
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = authHeaders(init.headers)
  let body = init.body
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(init.json)
  }
  const res = await fetch(apiUrl(path), { ...init, headers, body })
  if (res.status === 401) {
    onUnauthorized()
    throw new ApiError(401, { detail: 'Your session has ended. Please sign in again.' })
  }
  if (res.status === 204) return undefined as T
  const type = res.headers.get('Content-Type') ?? ''
  const data = type.includes('application/json') ? await res.json() : await res.text()
  if (!res.ok) throw new ApiError(res.status, data)
  return data as T
}

/** Fetch a file with the session headers, as a blob. */
export async function fetchFile(path: string): Promise<Blob> {
  const res = await fetch(apiUrl(path), { headers: authHeaders() })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  return res.blob()
}

export async function openFile(path: string) {
  const res = await fetch(apiUrl(path), { headers: authHeaders() })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  const url = URL.createObjectURL(await res.blob())
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Fetch a file with the session headers and save it under `filename`. */
export async function downloadFile(path: string, filename: string) {
  const res = await fetch(apiUrl(path), { headers: authHeaders() })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function downloadJson(filename: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export interface Page<T> {
  count: number
  next: string | null
  previous: string | null
  results: T[]
}

export function qs(params: Record<string, string | number | boolean | null | undefined>) {
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') search.set(k, String(v))
  }
  const s = search.toString()
  return s ? `?${s}` : ''
}
