const TOKEN_KEY = 'erp.token'
const COMPANY_KEY = 'erp.company'

export const storage = {
  get token() {
    return localStorage.getItem(TOKEN_KEY)
  },
  set token(value: string | null) {
    if (value) localStorage.setItem(TOKEN_KEY, value)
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
        if (key !== 'detail') this.fields[key] = ([] as unknown[]).concat(value).map(flatten)
      }
    }
  }

  static describe(body: unknown): string {
    if (!body) return ''
    if (typeof body === 'string') return body
    if (Array.isArray(body)) return body.map(flatten).join(' ')
    const obj = body as Record<string, unknown>
    if (typeof obj.detail === 'string') return obj.detail
    return Object.entries(obj)
      .map(([k, v]) => (k === 'non_field_errors' || k === 'detail' ? '' : `${k}: `) + ([] as unknown[]).concat(v).map(flatten).join(' '))
      .join(' · ')
  }
}

function flatten(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(flatten).join(' ')
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${flatten(v)}`)
      .join(' ')
  }
  return String(value)
}

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (storage.token) headers.set('Authorization', `Token ${storage.token}`)
  if (storage.company) headers.set('X-Company', String(storage.company))
  let body = init.body
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(init.json)
  }
  const res = await fetch(`/api${path}`, { ...init, headers, body })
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

/** Open a PDF (or other file) that needs the auth headers. */
export async function openFile(path: string) {
  const headers = new Headers()
  if (storage.token) headers.set('Authorization', `Token ${storage.token}`)
  if (storage.company) headers.set('X-Company', String(storage.company))
  const res = await fetch(`/api${path}`, { headers })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  const url = URL.createObjectURL(await res.blob())
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Fetch a file with the session headers and save it under `filename`. */
export async function downloadFile(path: string, filename: string) {
  const headers = new Headers()
  if (storage.token) headers.set('Authorization', `Token ${storage.token}`)
  if (storage.company) headers.set('X-Company', String(storage.company))
  const res = await fetch(`/api${path}`, { headers })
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
