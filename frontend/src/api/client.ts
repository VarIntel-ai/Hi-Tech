const TOKEN_KEY = 'erp.token'
const COMPANY_KEY = 'erp.company'
const UNITS_KEY = 'erp.units'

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
  /** The units ticked in the header (always including the working unit); empty = just the working unit. */
  get units(): number[] {
    try {
      const v = JSON.parse(localStorage.getItem(UNITS_KEY) ?? '[]')
      return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : []
    } catch {
      return []
    }
  },
  set units(value: number[]) {
    if (value.length > 1) localStorage.setItem(UNITS_KEY, JSON.stringify(value))
    else localStorage.removeItem(UNITS_KEY)
  },
}

/*
 * Several units ticked in the header:
 * - On a list, report or the home screen (an address without /new or a record number), reads carry the ticked units
 *   (X-Companies), so the server returns all of them together; each row comes back marked with its unit (_unit).
 * - On an entry screen, reads stay in the one unit the screen works in, so pickers and "pending" lists never offer
 *   another unit's records. Pickers (Lookup) always stay in one unit.
 * - A row remembers its unit: anything done to it (open, print, post) goes to that unit, and opening it as an entry
 *   screen makes its unit the working unit.
 */
const rowUnits = new Map<string, number>()
let onRowUnit: (unit: number) => void = () => {}
export function setRowUnitHandler(fn: (unit: number) => void) {
  onRowUnit = fn
}
const onEntryScreen = () => /\/(new|\d+)(\/|$)/.test(window.location.pathname)

/** The unit a request about a remembered row belongs to ("/sales/invoices/5/pdf/" -> the unit of invoice 5). */
function rowUnit(path: string): number | undefined {
  const clean = path.split('?')[0]!
  const m = clean.match(/^(.*?\/\d+\/)/)
  return m ? rowUnits.get(m[1]!) : undefined
}

function remember(path: string, data: unknown) {
  const base = path.split('?')[0]!
  const rows = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { results?: unknown }).results) ? (data as { results: unknown[] }).results : null
  if (!rows || !/\/$/.test(base)) return
  for (const r of rows) {
    if (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'number' && typeof (r as { _unit?: unknown })._unit === 'number') {
      rowUnits.set(`${base}${(r as { id: number }).id}/`, (r as { _unit: number })._unit)
    }
  }
}

export interface UnitOptions {
  /** Stay in the working unit: no other ticked units, no row's own unit (pickers, choices for an entry). */
  oneUnit?: boolean
  /** Send this request to this ticked unit (a row from another unit, e.g. a low-stock item to order). */
  unit?: number
}

function unitHeaders(headers: Headers, path: string, method = 'GET', opts: UnitOptions = {}) {
  if (storage.token) headers.set('Authorization', `Token ${storage.token}`)
  const units = storage.units
  let company = storage.company
  if (opts.unit && units.includes(opts.unit)) company = opts.unit
  else if (units.length > 1 && !opts.oneUnit) {
    const own = rowUnit(path)
    if (own && units.includes(own) && own !== company) {
      if (onEntryScreen()) onRowUnit(own) // the entry screen now works in the record's own unit
      company = own
    }
    if (method.toUpperCase() === 'GET' && !onEntryScreen() && !own) headers.set('X-Companies', units.join(','))
  }
  if (company) headers.set('X-Company', String(company))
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

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } & UnitOptions = {}): Promise<T> {
  const headers = new Headers(init.headers)
  unitHeaders(headers, path, init.method, init)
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
  if (headers.has('X-Companies')) remember(path, data)
  return data as T
}

/** Open a PDF (or other file) that needs the auth headers. */
/** Fetch a file with the session headers, as a blob. */
export async function fetchFile(path: string): Promise<Blob> {
  const headers = new Headers()
  unitHeaders(headers, path)
  const res = await fetch(`/api${path}`, { headers })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  return res.blob()
}

export async function openFile(path: string) {
  const headers = new Headers()
  unitHeaders(headers, path)
  const res = await fetch(`/api${path}`, { headers })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  const url = URL.createObjectURL(await res.blob())
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Fetch a file with the session headers and save it under `filename`. */
export async function downloadFile(path: string, filename: string) {
  const headers = new Headers()
  unitHeaders(headers, path)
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
