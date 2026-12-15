/**
 * Hanger Watch: set the shifts and the rules on the line. Any number of shifts from 1 to 6, each with its own start
 * and end; a strip of the day shows at once which hours no shift covers and where two shifts overlap. The rules
 * (hangers on a row, minutes in each tank, time to load a row) are what the camera checks each row against.
 */
import {
  RiAddLine, RiArrowLeftLine, RiCheckLine, RiDeleteBinLine, RiErrorWarningLine, RiRulerLine, RiTimeLine,
} from '@remixicon/react'
import { useState, type CSSProperties } from 'react'
import { Button, Field, TextInput, cn } from '../../../components/ui'
import { Panel } from './kit'
import {
  DAY, DEFAULT_SETUP, MAX_SHIFTS, RULE_LIMITS, clock, coverage, coverageNotes, duration, lengthOf, mmss, newId, shiftErrors,
  splitDay, tintOf, toHHMM, toMin, type HangerSetup, type LineRules, type Shift,
} from './hangerSetup'

type RuleDraft = Record<keyof LineRules, string>
const toDraft = (r: LineRules): RuleDraft => ({
  perRow: String(r.perRow), dipMin: String(r.dipMin), graceSec: String(r.graceSec), loadTargetSec: String(r.loadTargetSec),
})

const RULES: { key: keyof LineRules; label: string; suffix: string; hint: (v: number) => string }[] = [
  { key: 'perRow', label: 'Hangers on every row', suffix: 'hangers', hint: (v) => `A row with fewer than ${v} counts as not fully loaded.` },
  { key: 'dipMin', label: 'Time in each tank', suffix: 'min', hint: (v) => `Every row should stay ${duration(v)} in each tank.` },
  { key: 'graceSec', label: 'Allowed early or late', suffix: 'sec', hint: (v) => (v ? `Up to ${v} seconds either way is still on time.` : 'Any difference counts as a mistake.') },
  { key: 'loadTargetSec', label: 'Time to load a row', suffix: 'sec', hint: (v) => `A row should be loaded in ${mmss(v)} or less.` },
]

function ruleError(key: keyof LineRules, raw: string) {
  const v = Number(raw)
  const [lo, hi] = RULE_LIMITS[key]
  if (raw.trim() === '' || !Number.isFinite(v)) return 'Enter a number.'
  if (key !== 'dipMin' && !Number.isInteger(v)) return 'Enter a whole number.'
  if (v < lo || v > hi) return `Between ${lo} and ${hi}.`
  return undefined
}

export function HangerShifts({ setup, onSave, onBack }: { setup: HangerSetup; onSave: (s: HangerSetup) => void; onBack: () => void }) {
  const [shifts, setShifts] = useState<Shift[]>(setup.shifts)
  const [rules, setRules] = useState<RuleDraft>(toDraft(setup.rules))
  const [splitFrom, setSplitFrom] = useState(setup.shifts[0]?.start ?? '06:00')
  const [saved, setSaved] = useState(false)

  const errors = shiftErrors(shifts)
  const ruleErrors = Object.fromEntries(RULES.map((r) => [r.key, ruleError(r.key, rules[r.key])])) as Record<keyof LineRules, string | undefined>
  const invalid = Object.keys(errors).length > 0 || Object.values(ruleErrors).some(Boolean)
  const dirty = JSON.stringify(shifts) !== JSON.stringify(setup.shifts) || JSON.stringify(rules) !== JSON.stringify(toDraft(setup.rules))
  const { gaps, overlaps } = coverageNotes(shifts)

  const edit = (id: string, patch: Partial<Shift>) => { setSaved(false); setShifts((all) => all.map((s) => (s.id === id ? { ...s, ...patch } : s))) }
  const remove = (id: string) => { setSaved(false); setShifts((all) => all.filter((s) => s.id !== id)) }
  const add = () => {
    setSaved(false)
    setShifts((all) => {
      // The new shift starts where the last one ends and runs until the first one starts (or 8 hours).
      const last = all[all.length - 1]
      const start = last ? last.end : '06:00'
      const gap = all[0] ? (toMin(all[0].start) - toMin(start) + DAY) % DAY : 0
      const end = toHHMM(toMin(start) + (gap > 0 ? Math.min(gap, 480) : 480))
      return [...all, { id: newId(), name: `Shift ${String.fromCharCode(65 + all.length)}`, start, end, lead: '' }]
    })
  }
  const split = (n: number) => { setSaved(false); setShifts((all) => splitDay(n, splitFrom, all)) }
  const save = () => {
    if (invalid) return
    const r = Object.fromEntries(RULES.map((x) => [x.key, Number(rules[x.key])])) as unknown as LineRules
    onSave({ shifts: shifts.map((s) => ({ ...s, name: s.name.trim(), lead: s.lead.trim() })), rules: r })
    setSaved(true)
  }
  const reset = () => { setSaved(false); setShifts(DEFAULT_SETUP.shifts); setRules(toDraft(DEFAULT_SETUP.rules)) }

  return (
    <div className="space-y-4">
      <div className="pv-rise flex flex-wrap items-center gap-3">
        <Button icon={RiArrowLeftLine} onClick={onBack}>Back to today</Button>
        <div className="min-w-0 flex-1">
          <h2 className="text-label-lg text-text-strong-950">Shifts and line rules</h2>
          <p className="text-paragraph-xs text-text-sub-600">Scores, the loading time and the daily report all follow what you set here.</p>
        </div>
      </div>

      <Panel title="Shifts" icon={RiTimeLine}
        action={<span className="text-paragraph-xs text-text-sub-600">{shifts.length} of {MAX_SHIFTS}</span>}>
        {/* Quick start: cut the day into equal shifts */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-bg-weak-50 p-3 ring-1 ring-inset ring-stroke-soft-200">
          <span className="text-label-sm text-text-strong-950">Quick start:</span>
          <span className="text-paragraph-sm text-text-sub-600">split the day into</span>
          {[2, 3, 4].map((n) => (
            <Button key={n} size="xsmall" onClick={() => split(n)}>{n} shifts of {24 / n} h</Button>
          ))}
          <span className="text-paragraph-sm text-text-sub-600">from</span>
          <TextInput type="time" step={900} size="xsmall" value={splitFrom} onChange={setSplitFrom} aria-label="First shift starts at" className="w-32" />
        </div>

        <DayStrip shifts={shifts} className="mt-4" />
        <div className="mt-2 space-y-1" aria-live="polite">
          {gaps.length === 0 && overlaps.length === 0 && (
            <p className="flex items-center gap-1.5 text-paragraph-sm text-success-base"><RiCheckLine className="size-4" /> All 24 hours are covered, with no overlap.</p>
          )}
          {gaps.map((g) => (
            <p key={`g${g.from}`} className="flex items-start gap-1.5 text-paragraph-sm text-warning-base">
              <RiErrorWarningLine className="mt-0.5 size-4 shrink-0" />
              No shift from {clock(g.from)} to {clock(g.to)} ({duration(g.to - g.from)}). Rows loaded then will not count for anyone.
            </p>
          ))}
          {overlaps.map((o) => (
            <p key={`o${o.from}`} className="flex items-start gap-1.5 text-paragraph-sm text-text-sub-600">
              <RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-warning-base" />
              {o.owners.map((i) => shifts[i]?.name).join(' and ')} overlap from {clock(o.from)} to {clock(o.to)} ({duration(o.to - o.from)}).
              Rows in that time count for the shift that started last.
            </p>
          ))}
        </div>

        <ul className="m-0 mt-4 list-none space-y-2 p-0">
          <li className="hidden grid-cols-[12px_minmax(0,1.4fr)_120px_120px_80px_minmax(0,1fr)_36px] gap-3 px-3 text-label-xs text-text-sub-600 md:grid">
            <span /><span>Name</span><span>Starts</span><span>Ends</span><span>Length</span><span>In charge</span><span />
          </li>
          {shifts.map((s, i) => (
            <li key={s.id} className="pv-rise rounded-xl p-3 ring-1 ring-inset ring-stroke-soft-200" style={{ '--delay': `${i * 40}ms` } as CSSProperties}>
              <div className="grid grid-cols-2 items-center gap-3 md:grid-cols-[12px_minmax(0,1.4fr)_120px_120px_80px_minmax(0,1fr)_36px]">
                <span className="hidden size-3 rounded-full md:block" style={{ background: `rgb(${tintOf(i)})` }} aria-hidden />
                <label className="col-span-2 flex flex-col gap-1 md:col-span-1">
                  <span className="text-label-xs text-text-sub-600 md:sr-only">Name</span>
                  <TextInput value={s.name} onChange={(v) => edit(s.id, { name: v })} hasError={Boolean(errors[s.id])} maxLength={30} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-label-xs text-text-sub-600 md:sr-only">Starts</span>
                  <TextInput type="time" step={900} value={s.start} onChange={(v) => edit(s.id, { start: v })} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-label-xs text-text-sub-600 md:sr-only">Ends</span>
                  <TextInput type="time" step={900} value={s.end} onChange={(v) => edit(s.id, { end: v })} />
                </label>
                <span className="text-paragraph-sm tabular-nums text-text-strong-950">
                  <span className="text-text-sub-600 md:hidden">Length: </span>{duration(lengthOf(s))}
                </span>
                <label className="flex flex-col gap-1">
                  <span className="text-label-xs text-text-sub-600 md:sr-only">In charge</span>
                  <TextInput value={s.lead} onChange={(v) => edit(s.id, { lead: v })} placeholder="Name" maxLength={30} />
                </label>
                <button type="button" onClick={() => remove(s.id)} disabled={shifts.length === 1}
                  aria-label={`Remove ${s.name || 'this shift'}`} title={shifts.length === 1 ? 'The plant needs at least one shift' : 'Remove'}
                  className="col-span-2 flex h-9 items-center justify-center gap-1.5 rounded-lg text-label-sm text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-error-lighter hover:text-error-base disabled:cursor-not-allowed disabled:opacity-40 md:col-span-1 md:size-9 md:ring-0">
                  <RiDeleteBinLine className="size-4" /><span className="md:hidden">Remove</span>
                </button>
              </div>
              {errors[s.id] && <p className="mt-2 text-paragraph-xs text-error-base">{errors[s.id]}</p>}
            </li>
          ))}
        </ul>
        <Button icon={RiAddLine} className="mt-3" onClick={add} disabled={shifts.length >= MAX_SHIFTS}>
          {shifts.length >= MAX_SHIFTS ? `Up to ${MAX_SHIFTS} shifts` : 'Add a shift'}
        </Button>
      </Panel>

      <Panel title="Rules on the line" icon={RiRulerLine}>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {RULES.map((r) => {
            const v = Number(rules[r.key])
            const err = ruleErrors[r.key]
            return (
              <Field key={r.key} label={r.label} error={err} hint={err ? undefined : r.hint(v)}>
                <TextInput type="number" inputMode="decimal" align="right" suffix={r.suffix} value={rules[r.key]}
                  min={RULE_LIMITS[r.key][0]} max={RULE_LIMITS[r.key][1]} step={r.key === 'dipMin' ? 0.5 : 1}
                  onChange={(x) => { setSaved(false); setRules((all) => ({ ...all, [r.key]: x })) }} />
              </Field>
            )
          })}
        </div>
      </Panel>

      <div className="pv-rise sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-2xl bg-bg-white-0/95 px-4 py-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 backdrop-blur">
        <span className={cn('basis-full text-paragraph-sm sm:basis-auto sm:flex-1', saved ? 'text-success-base' : invalid ? 'text-error-base' : 'text-text-sub-600')}>
          {saved ? 'Saved. The dashboard now uses these shifts.'
            : invalid ? 'Fix the marked boxes to save.'
            : dirty ? 'You have changes that are not saved.'
            : 'In this preview, the setup is kept in this browser only.'}
        </span>
        <Button tone="neutral" onClick={reset} className="flex-1 sm:flex-none">Reset to default</Button>
        <Button tone="primary" icon={RiCheckLine} onClick={save} disabled={invalid || !dirty} className="flex-1 sm:flex-none">Save</Button>
      </div>
    </div>
  )
}

/** The day from midnight to midnight with each shift in its colour; gaps are hatched, overlaps striped. */
export function DayStrip({ shifts, now, className }: { shifts: Shift[]; now?: number; className?: string }) {
  const runs = coverage(shifts)
  return (
    <div className={className}>
      <div className="relative flex h-9 overflow-hidden rounded-lg ring-1 ring-inset ring-stroke-soft-200" role="img"
        aria-label={shifts.map((s) => `${s.name}: ${clock(toMin(s.start))} to ${clock(toMin(s.end))}`).join('; ')}>
        {runs.map((r) => {
          const w = ((r.to - r.from) / DAY) * 100
          const one = r.owners.length === 1 ? r.owners[0]! : -1
          const name = one >= 0 ? shifts[one]?.name : ''
          return (
            <span key={r.from} title={`${clock(r.from)} – ${clock(r.to)}: ${r.owners.length ? r.owners.map((i) => shifts[i]?.name).join(' + ') : 'no shift'}`}
              className={cn('hw-run flex items-center justify-center overflow-hidden text-label-xs', r.owners.length === 0 ? 'hw-gap' : r.owners.length > 1 ? 'hw-overlap' : 'text-white')}
              style={{ width: `${w}%`, ...(one >= 0 ? { background: `rgb(${tintOf(one)} / 0.85)` } : {}) }}>
              {w > 9 && <span className="truncate px-1">{name}</span>}
            </span>
          )
        })}
        {now !== undefined && (
          <span className="hw-now absolute inset-y-0" style={{ left: `${(now / DAY) * 100}%` }} aria-hidden />
        )}
      </div>
      <div className="mt-1 flex justify-between text-paragraph-xs tabular-nums text-text-soft-400" aria-hidden>
        {[0, 6, 12, 18, 24].map((h) => <span key={h}>{clock(h * 60)}</span>)}
      </div>
    </div>
  )
}
