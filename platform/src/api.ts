// The console's only server: /api/platform/ on the ERP backend, answered at platform addresses to platform admins.

const KEY = 'platform.token'

export class ApiError extends Error {
  status: number
  data: unknown
  constructor(status: number, data: unknown, message: string) {
    super(message)
    this.status = status
    this.data = data
  }
}

export const token = {
  get: () => sessionStorage.getItem(KEY),
  set: (t: string) => sessionStorage.setItem(KEY, t),
  clear: () => sessionStorage.removeItem(KEY),
}

/** The first readable message in a DRF error body: "detail", a list, or the first field's first message. */
export function messageOf(data: unknown): string {
  if (!data) return ''
  if (typeof data === 'string') return data
  if (Array.isArray(data)) return messageOf(data[0])
  if (typeof data === 'object') {
    const d = data as Record<string, unknown>
    if (d.detail) return messageOf(d.detail)
    const [k, v] = Object.entries(d)[0] ?? []
    if (k) return k === 'non_field_errors' ? messageOf(v) : `${k.replace(/_/g, ' ')}: ${messageOf(v)}`
  }
  return ''
}

export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || !error.data || typeof error.data !== 'object' || Array.isArray(error.data)) return {}
  return Object.fromEntries(Object.entries(error.data as Record<string, unknown>).map(([k, v]) => [k, messageOf(v)]))
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const t = token.get()
  if (t) headers.Authorization = `Token ${t}`
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`/api/platform/${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown = text
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      if (t && path !== 'auth/login/') {
        token.clear()
        window.dispatchEvent(new Event('platform:signed-out'))
      }
    }
    const fallback = res.status === 404 ? 'Not found here: open the console at the platform address.' : `Error ${res.status}`
    throw new ApiError(res.status, data, messageOf(data) || fallback)
  }
  return data as T
}

// ---------------------------------------------------------------- shapes

export type Plan = {
  max_companies: number
  max_plants: number
  max_users: number
  note: string
  valid_until: string | null
  grace_until: string | null
}

export type Stats =
  | { error: string }
  | { units: number; users: number; bills: number; last_bill: string | null; plan: Plan; licence: 'ok' | 'warning' | 'read_only' | string }

export type Action = {
  id: number
  kind: 'create' | 'move' | 'remove_old' | 'edit' | 'plan' | 'portal_login' | 'sign_in'
  kind_label: string
  target: number | null
  target_slug: string
  args: Record<string, unknown>
  status: 'queued' | 'running' | 'done' | 'failed'
  log: string
  by: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
}

export type OwnDatabase = { host: string; port: number; name: string; user: string; sslmode: string; hosted_by: string }

export type Org = {
  id: number
  slug: string
  name: string
  domains: string[]
  address: string
  storage: 'shared' | 'own'
  is_active: boolean
  created_at: string | null
  own_database: OwnDatabase | null
  left_in_shared: boolean
  is_first: boolean
  busy: Action | null
  stats: Stats
}

export type Me = { username: string; name: string; base_domain: string }
export type PortalLogin = { gstin: string; username: string; updated_at: string }
export type Admins = {
  superusers: { username: string; name: string; is_active: boolean; last_login: string | null; home: string | null; platform_admin: boolean }[]
  named: string[]
  missing: string[]
  platform_hosts: string[]
}

export const hasStats = (s: Stats): s is Exclude<Stats, { error: string }> => !('error' in s)
