import { memoryToken } from '../platform/secureToken.ts'
import { apiUrl, isNativeApp } from '../platform/server.ts'

const TOKEN_KEY = 'erp.token'
const COMPANY_KEY = 'erp.company'
const UNITS_KEY = 'erp.units'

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
 * Several units ticked in the header. Everything stays in the one working unit unless it says otherwise:
 * - A list, report or dashboard query asks for all ticked units with `allUnits` (GET only); the server returns them
 *   together, each row marked with its unit (_unit). Pickers, dropdowns and settings never ask, so a form can only
 *   ever offer the working unit's choices.
 * - A row remembers its unit: anything done to it from the list (print, post, cancel) goes to that unit. On an
 *   entry screen (the record itself, or a new document made from it) the screen moves to that unit: a document made
 *   from a source record always belongs to the source's unit.
 * - An entry screen opened on a record (from a list, the search, the home screen or a report) looks the record up
 *   across the ticked units; if it belongs to another unit, that unit becomes the working unit and the screen redraws.
 */
const rowUnits = new Map<string, number>()
let onRowUnit: (unit: number) => void = () => {}
export function setRowUnitHandler(fn: (unit: number) => void) {
  onRowUnit = fn
}

/** Where the user is: a reply may only move the screen to another unit if nothing has changed since it was asked. */
const scene = () => `${window.location.pathname}|${storage.company}|${storage.units.join(',')}`
const onEntryScreen = () => /\/(new|\d+)(\/|$)/.test(window.location.pathname)

/** The record number of the entry screen on show ("/sales/invoices/5/transport" -> "5"), if any. */
function screenRecord(): string | undefined {
  return window.location.pathname.match(/\/(\d+)(\/|$)/)?.[1]
}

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
  /** A list, report or dashboard: read every unit ticked in the header (GET only). */
  allUnits?: boolean
  /** Stay in the working unit: no other ticked units, no row's own unit. */
  oneUnit?: boolean
  /** Send this request to this ticked unit (a row from another unit, e.g. a low-stock item to order). */
  unit?: number
  /** Send this request to this unit whether ticked or not (a voucher line paying for another unit; the server checks
   * the user may work there). */
  forUnit?: number
}

/**
 * A link that starts a new document from the record on show ("Make e-way bill"): the new document belongs to the
 * record's unit, which is the working unit on a record screen. The link says so, so no unit question is asked.
 */
export function fromThisUnit(to: string): string {
  if (storage.units.length < 2 || !storage.company) return to
  return `${to}${to.includes('?') ? '&' : '?'}unit=${storage.company}`
}

/** Sets the headers; says whether the answer may move the entry screen to its record's unit. */
function unitHeaders(headers: Headers, path: string, method = 'GET', opts: UnitOptions = {}): boolean {
  // (the switch below happens before the request leaves, so it can never act on an old reply)
  if (storage.token) headers.set('Authorization', `Token ${storage.token}`)
  const units = storage.units
  const get = method.toUpperCase() === 'GET'
  let company = storage.company
  let ownRecord = false
  if (opts.forUnit) company = opts.forUnit
  else if (opts.unit && units.includes(opts.unit)) company = opts.unit
  else if (units.length > 1 && !opts.oneUnit) {
    const own = rowUnit(path)
    const rec = screenRecord()
    const isScreenRecord = Boolean(rec && new RegExp(`/${rec}/$`).test(path.split('?')[0]!))
    if (own && units.includes(own)) {
      company = own
      if (onEntryScreen() && own !== storage.company) onRowUnit(own) // the entry works in the record's own unit
    } else if (get && opts.allUnits) headers.set('X-Companies', units.join(','))
    else if (get) {
      // The entry screen's own record ("/sales/invoices/5/" on /sales/invoices/5): find it in whichever ticked unit.
      if (isScreenRecord) {
        headers.set('X-Companies', units.join(','))
        ownRecord = true
      }
    }
  }
  if (company) headers.set('X-Company', String(company))
  return ownRecord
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

/** sessionStorage key: why the app signed the user out, shown once on the sign-in page. */
export const SIGNOUT_REASON = 'signout_reason'

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

/** The sign-in token and unit headers, for a request made with fetch() directly (an upload). */
export function authHeaders(init?: HeadersInit, path = '', method = 'GET'): Headers {
  const headers = new Headers(init)
  unitHeaders(headers, path, method)
  return headers
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } & UnitOptions = {}): Promise<T> {
  const headers = new Headers(init.headers)
  const ownRecord = unitHeaders(headers, path, init.method, init)
  const askedIn = scene()
  let body = init.body
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(init.json)
  }
  const res = await fetch(apiUrl(path), { ...init, headers, body })
  if (res.status === 401) {
    // Signed out because this address is outside the office network (SYS-10): the sign-in page says why.
    const body = (await res.json().catch(() => null)) as { code?: string; detail?: string } | null
    const reason = body?.code === 'network_refused' && body.detail ? body.detail : null
    if (reason) sessionStorage.setItem(SIGNOUT_REASON, reason)
    onUnauthorized()
    throw new ApiError(401, { detail: reason ?? 'Your session has ended. Please sign in again.' })
  }
  if (res.status === 204) return undefined as T
  const type = res.headers.get('Content-Type') ?? ''
  const data = type.includes('application/json') ? await res.json() : await res.text()
  if (!res.ok) throw new ApiError(res.status, data)
  if (headers.has('X-Companies')) {
    remember(path, data)
    const unit = data && typeof data === 'object' ? (data as { _unit?: unknown })._unit : undefined
    // The record lives in another ticked unit: work in that unit (the screen redraws and reads it again there).
    if (ownRecord && typeof unit === 'number') {
      rowUnits.set(path.split('?')[0]!, unit) // later requests about it (lines, PDF, post) go to its unit too
      // Only if the user is still on this record with the same units: a late reply must not move a newer screen.
      if (unit !== storage.company && scene() === askedIn) onRowUnit(unit)
    }
  }
  return data as T
}

/** Fetch a file with the session headers, as a blob. */
export async function fetchFile(path: string): Promise<Blob> {
  const headers = new Headers()
  unitHeaders(headers, path)
  const res = await fetch(apiUrl(path), { headers })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  return res.blob()
}

export async function openFile(path: string) {
  const headers = new Headers()
  unitHeaders(headers, path)
  const res = await fetch(apiUrl(path), { headers })
  if (!res.ok) throw new ApiError(res.status, await res.text())
  const url = URL.createObjectURL(await res.blob())
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Fetch a file with the session headers and save it under `filename`. */
export async function downloadFile(path: string, filename: string) {
  const headers = new Headers()
  unitHeaders(headers, path)
  const res = await fetch(apiUrl(path), { headers })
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
