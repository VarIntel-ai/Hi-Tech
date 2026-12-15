import { useEffect, useMemo } from 'react'
import type { NumberSeries } from './api/types'
import { Select, TextInput } from './components/ui'
import { today } from './format'

/** Name ("2026-27") of the financial year (April to March) a date falls in. */
export function fyName(d: string) {
  // A date-time (gate entries keep a UTC timestamp) counts by its local date, as the screen shows it.
  const at = d.length > 10 ? new Date(d) : null
  const [y, m] = at && !Number.isNaN(at.getTime()) ? [at.getFullYear(), at.getMonth() + 1] : d.slice(0, 10).split('-').map(Number)
  const start = m >= 4 ? y : y - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

/** The series of the financial year a date falls in; all of them when that year has none. */
export function seriesForDate(all: NumberSeries[], d: string) {
  const year = all.filter((s) => s.financial_year_name === fyName(d))
  return year.length ? year : all
}

/** The series a new document dated `d` gets: the default one of its year, else the first of its year. */
export function defaultSeriesId(all: NumberSeries[] | undefined, d: string | null | undefined) {
  const list = seriesForDate(all ?? [], d || today())
  return (list.find((s) => s.is_default) ?? list[0])?.id
}

/**
 * As in CMC, the series is not something the user picks: each screen has its own series and the
 * financial year comes from the document date. A new document gets the default series of its date's
 * year, and moves with the date when that crosses into another year. Returns the series to offer:
 * only the date's year for a new document, all of them for a saved one (to show what it was saved under).
 */
export function useDocSeries(
  all: NumberSeries[] | undefined,
  d: string | null | undefined,
  current: number | null | undefined,
  isNew: boolean,
  choose: (id: number) => void,
) {
  const date = d || today()
  const list = useMemo(() => (isNew ? seriesForDate(all ?? [], date) : all ?? []), [all, date, isNew])
  useEffect(() => {
    if (!isNew || !all?.length || list.some((s) => s.id === current)) return
    const id = defaultSeriesId(all, date)
    if (id !== undefined && id !== current) choose(id)
    // `choose` is a fresh closure each render; the inputs above decide when to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, all, list, current, date])
  return list
}

const label = (s: NumberSeries, next: boolean) => `${s.code} · ${s.name} · ${s.financial_year_name}${next ? ` — next ${s.preview}` : ''}`

/** The series field: filled in and read-only when there is nothing to choose, a dropdown only when there is. */
export function SeriesSelect({ list, value, onChange, disabled, next = true, className, 'aria-label': ariaLabel }: {
  list: NumberSeries[]; value: number | null | undefined; onChange: (id: number) => void
  disabled?: boolean; next?: boolean; className?: string; 'aria-label'?: string
}) {
  if (disabled || list.length <= 1) {
    const s = list.find((x) => x.id === value) ?? (disabled ? undefined : list[0])
    return <TextInput readOnly className={className} aria-label={ariaLabel} value={s ? label(s, next && !disabled) : '—'} />
  }
  return <Select className={className} aria-label={ariaLabel} value={value ?? ''} onChange={(v) => onChange(Number(v))}
    options={list.map((s) => ({ value: s.id, label: label(s, next) }))} />
}
