const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function money(value: string | number | null | undefined) {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? inr.format(n) : '—'
}

export function qty(value: string | number | null | undefined) {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'
}

export function date(value: string | null | undefined) {
  if (!value) return ''
  const [y, m, d] = value.slice(0, 10).split('-')
  return `${d}-${m}-${y}`
}

export function dateTime(value: string | null | undefined) {
  if (!value) return ''
  return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
}

export function today() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function firstOfMonth() {
  return `${today().slice(0, 8)}01`
}

/** A server date-time (UTC or with offset) as the value of a datetime-local input, in local time. */
export function localInput(value: string | null | undefined) {
  if (!value) return ''
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(value)) return value.slice(0, 16)
  const d = new Date(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** "in 5 h 20 min" / "2 h ago" from now to an ISO time. */
export function fromNow(iso: string | null | undefined) {
  if (!iso) return ''
  const mins = Math.round((new Date(iso).getTime() - Date.now()) / 60000)
  const abs = Math.abs(mins)
  const text = abs < 60 ? `${abs} min` : abs < 48 * 60 ? `${Math.floor(abs / 60)} h ${abs % 60} min` : `${Math.round(abs / 1440)} days`
  return mins >= 0 ? `in ${text}` : `${text} ago`
}

/** ISO time `hours` after `iso`, or null. */
export function plusHours(iso: string | null | undefined, hours: number) {
  return iso ? new Date(new Date(iso).getTime() + hours * 3600_000).toISOString() : null
}

/** True while `iso` is still ahead. */
export function stillOpen(iso: string | null | undefined) {
  return Boolean(iso) && new Date(iso as string).getTime() > Date.now()
}
