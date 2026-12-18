/**
 * Hanger Watch preview, laid out like a control-room screen for the plant owner. Read top to bottom:
 *  1. one status bar: is the line running, which shift is on, and the four figures that matter;
 *  2. the plating line itself, live: the loading bay and each tank with the row in it, its hangers and its clock;
 *  3. the shifts and one list of alerts (what needs a word or a check today);
 *  4. the workers and the loading time over the last 24 hours.
 * Behind it (later): cameras over the loading bay and the tanks, and a server that counts the hangers on each row,
 * times the loading and times each dip. The shifts and the rules come from the Shifts page. All numbers are sample data.
 */
import {
  RiAlarmWarningLine, RiArrowRightSLine, RiCameraLensLine, RiErrorWarningLine, RiSettings3Line, RiTimeLine, RiTimerLine,
  RiUserLine,
} from '@remixicon/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Button, cn } from '../../../components/ui'
import type { App } from '../apps'
import { HangerShifts } from './HangerShifts'
import {
  clock, duration, intoShift, lengthOf, loadSetup, mmss, saveSetup, span, tintOf, type HangerSetup, type LineRules, type Shift,
} from './hangerSetup'
import { Panel, useTicker } from './kit'

const ROWS = 8
/** The tanks in line order, each with the colour of what is in it (r g b). */
const TANKS = [
  { name: 'Degreasing', short: 'DEGREASE', liquid: '150 132 84' },
  { name: 'Rinse', short: 'RINSE', liquid: '96 140 150' },
  { name: 'Plating', short: 'ZINC PLATE', liquid: '112 128 150' },
  { name: 'Final rinse', short: 'FINAL RINSE', liquid: '96 140 150' },
]
/** Hook positions (0 = left) left empty on each row this round: the gap shows where it is on the flight bar. */
const GAPS: number[][] = [[], [], [3], [], [], [1, 4], [], []]
/** The gaps that fit on a row of `perRow` hooks. */
const gapsOf = (row: number, perRow: number) => GAPS[row]!.filter((k) => k < perRow)
const STAY_OFF = [0, 2, -4, -52, 1, 55, -1, 3] // seconds over (+) or under (-) the dip time, each row this round
const LOAD_TIME = [78, 92, 84, 131, 88, 102, 76, 95] // seconds to load each row this round

/** How each shift tends to run, in order: share of rows fully loaded, on time, seconds to load a row, rows an hour. */
const PROFILES = [
  { full: 97, onTime: 94, load: 82, rate: 11.5 },
  { full: 92, onTime: 89, load: 86, rate: 11 },
  { full: 84, onTime: 78, load: 118, rate: 9 },
  { full: 95, onTime: 92, load: 88, rate: 11.2 },
  { full: 90, onTime: 86, load: 101, rate: 10.4 },
  { full: 94, onTime: 90, load: 92, rate: 10.8 },
]
/** Workers; `slot` puts them on a shift (slot mod the number of shifts). */
const PEOPLE = [
  { name: 'Anil Kumar', slot: 0, rows: 47, full: 98, onTime: 96, load: 76 },
  { name: 'Deepak Yadav', slot: 0, rows: 45, full: 96, onTime: 92, load: 84 },
  { name: 'Arjun Mehta', slot: 1, rows: 46, full: 96, onTime: 95, load: 80 },
  { name: 'Vikas Sharma', slot: 1, rows: 44, full: 95, onTime: 91, load: 86 },
  { name: 'Manoj Singh', slot: 1, rows: 44, full: 89, onTime: 87, load: 95 },
  { name: 'Prakash Rao', slot: 0, rows: 40, full: 97, onTime: 94, load: 128 },
  { name: 'Rakesh Verma', slot: 2, rows: 36, full: 94, onTime: 80, load: 100 },
  { name: 'Sanjay Gupta', slot: 2, rows: 35, full: 82, onTime: 76, load: 112 },
]
const BY_ROW = [2, 2, 10, 2, 1, 15, 1, 4] // mistakes today on each row
const BY_TANK = [{ early: 1, late: 3 }, { early: 9, late: 2 }, { early: 2, late: 8 }, { early: 3, late: 1 }]

/** Share of rows loaded within the target time, from the average time a row takes. */
const paceOf = (load: number, target: number) => Math.max(40, Math.min(99, Math.round(100 - (Math.max(0, load - target * 0.8) / target) * 70)))
/** The score out of 100 is the average of the three things the camera checks. */
const scoreOf = (full: number, onTime: number, pace: number) => Math.round((full + onTime + pace) / 3)
type Tone = 'good' | 'warn' | 'bad'
const grade = (s: number): { word: string; tone: Tone } => (s >= 90 ? { word: 'Good', tone: 'good' } : s >= 80 ? { word: 'Average', tone: 'warn' } : { word: 'Poor', tone: 'bad' })
const times = (n: number) => `${n} time${n === 1 ? '' : 's'}`
const first = (name: string) => name.split(' ')[0]

function shiftRuns(shifts: Shift[], rules: LineRules, now: number) {
  return shifts.map((s, i) => {
    const p = PROFILES[i % PROFILES.length]!
    const len = lengthOf(s)
    const into = intoShift(s, now)
    const running = into !== null && shifts.length > 1
    const rows = Math.round((len / 60) * p.rate * (running ? into / len : 1))
    const pace = paceOf(p.load, rules.loadTargetSec)
    return {
      shift: s, i, running, left: running ? len - into : 0, rows, load: p.load, full: p.full, onTime: p.onTime, pace,
      score: scoreOf(p.full, p.onTime, pace),
      half: Math.round((rows * (100 - p.full)) / 100),
      wrongTime: Math.round((rows * (100 - p.onTime)) / 100),
      slow: Math.round((rows * (100 - pace)) / 100),
    }
  })
}
type ShiftRun = ReturnType<typeof shiftRuns>[number]

function workers(shifts: Shift[], rules: LineRules) {
  return PEOPLE.map((p) => {
    const pace = paceOf(p.load, rules.loadTargetSec)
    const score = scoreOf(p.full, p.onTime, pace)
    const half = Math.round((p.rows * (100 - p.full)) / 100)
    const wrong = Math.round((p.rows * (100 - p.onTime)) / 100)
    const slow = Math.round((p.rows * (100 - pace)) / 100)
    let note: string
    if (score >= 90) note = p.load <= rules.loadTargetSec * 0.9 ? `Quick to load: ${mmss(p.load)} a row` : p.full >= 97 ? 'Every row full, right time' : 'Steady all shift'
    else if (slow >= half && slow >= wrong) note = `Slow to load: ${mmss(p.load)} a row, target ${mmss(rules.loadTargetSec)}`
    else if (half >= wrong) note = `Loaded fewer than ${rules.perRow} hangers, ${times(half)}`
    else note = `Wrong time in a tank, ${times(wrong)}`
    return { ...p, shift: shifts[p.slot % shifts.length]!, pace, score, note }
  })
}

export function HangerPreview({ page = 0, go }: { app: App; page?: number; go?: (page: number) => void }) {
  const [setup, setSetup] = useState<HangerSetup>(loadSetup)
  if (page === 1) {
    return <HangerShifts setup={setup} onSave={(s) => { saveSetup(s); setSetup(s) }} onBack={() => go?.(0)} />
  }
  return <Today setup={setup} onSetShifts={() => go?.(1)} />
}

function Today({ setup, onSetShifts }: { setup: HangerSetup; onSetShifts: () => void }) {
  useTicker(1000) // the clock and the running shift move on
  const { shifts, rules } = setup
  const d = new Date()
  const now = d.getHours() * 60 + d.getMinutes()
  const runs = shiftRuns(shifts, rules, now)
  const people = workers(shifts, rules)
  const on = runs.find((r) => r.running) ?? (shifts.length === 1 ? runs[0] : undefined)

  const total = runs.reduce((a, r) => a + r.rows, 0) || 1
  const avg = (k: 'full' | 'onTime' | 'load') => runs.reduce((a, r) => a + r[k] * r.rows, 0) / total
  const alerts = buildAlerts(runs, people, rules)
  const bad = alerts.filter((a) => a.tone === 'bad').length
  const loader = people.find((p) => on && p.shift.id === on.shift.id) ?? people[0]!

  return (
    <div className="space-y-4">
      {/* 1. Status bar */}
      <section className="pv-rise flex flex-wrap items-stretch gap-x-6 gap-y-3 rounded-2xl bg-bg-white-0 px-5 py-4 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
        <div className="flex min-w-[220px] flex-1 items-center gap-3">
          <span className={cn('hw-lamp', bad ? 'is-warn' : 'is-ok')} aria-hidden />
          <div className="min-w-0">
            <div className="text-label-md text-text-strong-950">
              Line running{alerts.length ? <span className="text-text-sub-600"> · {alerts.length} to look at</span> : ' · all fine'}
            </div>
            <div className="truncate text-paragraph-xs text-text-sub-600">
              {on ? <>{on.shift.name} · {span(on.shift)}{on.left > 0 && <> · {duration(on.left)} left</>}{on.shift.lead && <> · {on.shift.lead}</>}</> : 'No shift on now'}
            </div>
          </div>
        </div>
        <Readout label="Rows today" value={String(total)} />
        <Readout label="Fully loaded" value={`${Math.round(avg('full'))}%`} warn={avg('full') < 95} />
        <Readout label="On time in tanks" value={`${Math.round(avg('onTime'))}%`} warn={avg('onTime') < 92} />
        <Readout label="Load a row" value={mmss(avg('load'))} sub={`target ${mmss(rules.loadTargetSec)}`} warn={avg('load') > rules.loadTargetSec} />
        <div className="flex items-center">
          <Button size="xsmall" icon={RiSettings3Line} onClick={onSetShifts}>Shifts and rules</Button>
        </div>
      </section>

      {/* 2. The line, live */}
      <LineView rules={rules} loader={loader.name} shiftName={on?.shift.name} />

      {/* 3. Shifts and alerts */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel title="Shifts, last 24 hours" icon={RiTimeLine} bodyClassName="p-0">
          <ShiftTable runs={runs} rules={rules} />
        </Panel>
        <Panel title="Look at today" icon={RiAlarmWarningLine} bodyClassName="p-0"
          action={<span className="text-paragraph-xs text-text-sub-600">{alerts.length}</span>}>
          <AlertList alerts={alerts} />
        </Panel>
      </div>

      {/* 4. Workers and loading time */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel title="Workers today" icon={RiUserLine} bodyClassName="p-0">
          <WorkerTable people={people} shifts={shifts} rules={rules} />
        </Panel>
        <Panel title="Time to load a row" icon={RiTimerLine}
          action={<span className="text-paragraph-xs text-text-sub-600">last 24 h</span>}>
          <LoadChart shifts={shifts} rules={rules} now={now} />
        </Panel>
      </div>
    </div>
  )
}

function Readout({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="hw-readout min-w-[92px] border-l border-stroke-soft-200 pl-5">
      <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-text-soft-400">{label}</div>
      <div className={cn('hw-mono text-title-h5', warn ? 'text-warning-base' : 'text-text-strong-950')}>{value}</div>
      {sub && <div className="text-paragraph-xs text-text-sub-600">{sub}</div>}
    </div>
  )
}

/* ---------- The line ---------- */

type Station = {
  key: string; name: string; row: number; liquid?: string
  /** hangers: on the row when full; placed: hooks the loader has reached so far; gaps: hooks left empty. */
  hangers: number; placed: number; gaps: number[]; elapsed: number; limit: number; of: string
  /** The lot is up on the hoist, on its way to the next tank. */
  empty?: boolean
  state: { word: string; tone: 'ok' | 'warn' | 'bad' | 'run' }
}

/** The rods on a flight bar, with a divider down the middle where the hoist holds it (3 | 3 for six). */
function rods(n: number, rod: (k: number) => ReactNode): ReactNode[] {
  const out: ReactNode[] = []
  for (let k = 0; k < n; k++) {
    if (k === Math.ceil(n / 2) && n > 1) out.push(<span key="divide" className="hw-divide" />)
    out.push(rod(k))
  }
  return out
}

/** On screen, in seconds: loading a lot, one hoist move, one dip, unloading, and the empty bar going back. */
const LOAD_S = 8, MOVE_S = 4, DIP_S = 12, UNLOAD_S = 3, RETURN_S = 5
const LOT_S = LOAD_S + 4 * MOVE_S + 4 * DIP_S + UNLOAD_S + RETURN_S
const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))

type Phase = { kind: 'load' } | { kind: 'move'; from: number } | { kind: 'dip'; at: number } | { kind: 'unload' } | { kind: 'return' }
/** One lot's round, in order: the line has one flight bar, so it is in one place at a time. */
const ROUND: { phase: Phase; dur: number }[] = [
  { phase: { kind: 'load' }, dur: LOAD_S },
  ...[1, 2, 3, 4].flatMap((k) => [{ phase: { kind: 'move', from: k - 1 } as Phase, dur: MOVE_S }, { phase: { kind: 'dip', at: k } as Phase, dur: DIP_S }]),
  { phase: { kind: 'unload' }, dur: UNLOAD_S },
  { phase: { kind: 'return' }, dur: RETURN_S },
]

type Hoist = {
  pos: number; lift: number
  /** What hangs from the hoist: the lot (hangers fading as they are unloaded), or the bare bar going back to loading. */
  carrying: { row: number; gaps: number[]; bare: boolean; hangers: number } | null
}

/** Where the line is `t` seconds into the preview: what is in each station, and what the hoist is doing. */
function lineAt(t: number, rules: LineRules): { list: Station[]; hoist: Hoist } {
  // The line has one flight bar. A lot is loaded on it, the hoist dips it in each tank in turn, it is unloaded, and the
  // bare bar goes back to loading for the next lot. So while the lot is in one tank every other station is empty, and
  // the lot keeps its hangers, and its empty hooks, all the way: loaded 5 of 6, it is 5 of 6 in every tank.
  const per = rules.perRow
  const dip = rules.dipMin * 60
  const row = Math.floor(t / LOT_S) % ROWS
  let into = t % LOT_S
  let i = 0
  while (into >= ROUND[i]!.dur) into -= ROUND[i++]!.dur
  const { phase, dur } = ROUND[i]!
  const f = into / dur
  const gaps = gapsOf(row, per)
  const hangers = per - gaps.length

  const stations = [{ name: 'LOADING', key: 'bay' }, ...TANKS.map((tk) => ({ name: tk.short, key: tk.name, liquid: tk.liquid }))]
  const list = stations.map((st, k): Station => ({
    key: st.key, name: st.name, row, liquid: 'liquid' in st ? st.liquid : undefined, hangers: 0, placed: 0, gaps: [], elapsed: 0,
    limit: k === 0 ? rules.loadTargetSec : dip, of: mmss(k === 0 ? rules.loadTargetSec : dip), empty: true, state: { word: 'EMPTY', tone: 'run' },
  }))
  let hoist: Hoist = { pos: 0, lift: 0, carrying: null }
  const lot = { row, gaps, bare: false, hangers: 1 }

  if (phase.kind === 'load') {
    const need = LOAD_TIME[row]!
    const g = Math.min(1, f / 0.8) // loading takes the first 80 %, then it waits a moment for the hoist
    const elapsed = g * need
    const done = g >= 1
    list[0] = {
      ...list[0]!, empty: false, hangers, gaps, placed: Math.floor(g * per), elapsed,
      state: !done ? (elapsed > rules.loadTargetSec ? { word: 'SLOW', tone: 'warn' } : { word: 'LOADING', tone: 'run' })
        : hangers < per ? { word: `${per - hangers} SHORT`, tone: 'warn' }
        : need > rules.loadTargetSec ? { word: `DONE ${mmss(need)}`, tone: 'warn' } : { word: `DONE ${mmss(need)}`, tone: 'ok' },
    }
  } else if (phase.kind === 'dip') {
    const k = phase.at
    // One tank a round is timed badly (rows 4 and 6 in the sample), so the warnings show up now and then.
    const stay = k - 1 === row % 4 ? dip + STAY_OFF[row]! * (dip / 300) : dip
    const el = f * stay
    const over = el > dip + rules.graceSec
    const early = stay < dip - rules.graceSec && f > 0.85
    list[k] = {
      ...list[k]!, empty: false, hangers, gaps, placed: per, elapsed: el,
      state: over ? { word: 'TOO LONG', tone: 'bad' } : early ? { word: 'OUT EARLY', tone: 'bad' }
        : hangers < per ? { word: `${per - hangers} SHORT`, tone: 'warn' } : { word: 'OK', tone: 'ok' },
    }
    hoist = { pos: k, lift: 0, carrying: null }
  } else if (phase.kind === 'move') {
    // Lift it out, carry it along the rail, lower it into the next tank.
    const a = phase.from, b = a + 1
    const pos = f < 0.25 ? a : f < 0.75 ? a + (b - a) * ease((f - 0.25) / 0.5) : b
    const lift = f < 0.25 ? f / 0.25 : f < 0.75 ? 1 : 1 - (f - 0.75) / 0.25
    hoist = { pos, lift, carrying: lot }
  } else if (phase.kind === 'unload') {
    // Up out of the final rinse; the parts come off the hooks.
    hoist = { pos: 4, lift: Math.min(1, f / 0.35), carrying: { ...lot, hangers: f < 0.35 ? 1 : Math.max(0, 1 - (f - 0.35) / 0.5) } }
  } else {
    // The bare bar goes back along the rail and is lowered into the loading bay.
    const pos = f < 0.8 ? 4 - 4 * ease(f / 0.8) : 0
    hoist = { pos, lift: f < 0.8 ? 1 : 1 - (f - 0.8) / 0.2, carrying: { ...lot, bare: true, hangers: 0 } }
  }
  return { list, hoist }
}

function LineView({ rules, loader, shiftName }: { rules: LineRules; loader: string; shiftName?: string }) {
  // 5 frames a second. A lot's round takes LOT_S seconds on screen: the dips are sped up, the hoist's moves are not.
  const frame = useTicker(200)
  const { list, hoist } = lineAt(frame * 0.2, rules)
  const d = new Date()
  const hhmmss = d.toLocaleTimeString('en-GB', { hour12: false })
  return (
    <section className="hw-scada pv-rise" aria-label="The plating line, live">
      <header className="hw-scada-head">
        <span className="hw-scada-title"><RiCameraLensLine className="size-4" /> LINE 1 · ZINC PLATING</span>
        <span className="hw-scada-meta">{shiftName ? shiftName.toUpperCase() : 'NO SHIFT'} · {first(loader).toUpperCase()} LOADING</span>
        <span className="hw-scada-live"><i />LIVE <span className="hw-mono">{hhmmss}</span></span>
      </header>
      <div className="hw-scroll">
        <div className="hw-line">
          <div className="hw-rail" aria-hidden>
            <span className="hw-hoist" style={{ '--pos': hoist.pos } as CSSProperties} />
            <span className="hw-cable" style={{ '--pos': hoist.pos, '--lift': hoist.lift } as CSSProperties} />
            {/* The lot on the hoist, full size: it rises out of the tank, travels, and is lowered into the next one. */}
            {hoist.carrying && (
              <span className="hw-carry" style={{ '--pos': hoist.pos, '--lift': hoist.lift } as CSSProperties}>
                <span className="hw-carry-tag">
                  {hoist.carrying.bare ? 'EMPTY BAR' : <>R{hoist.carrying.row + 1} · <b className={cn('hw-count', hoist.carrying.gaps.length > 0 && 'is-short')}>{rules.perRow - hoist.carrying.gaps.length}/{rules.perRow}</b></>}
                </span>
                <span className="hw-flight" />
                {!hoist.carrying.bare && <span className="hw-hangers" style={{ opacity: hoist.carrying.hangers }}>
                  {rods(rules.perRow, (k) => hoist.carrying!.gaps.includes(k)
                    ? <span key={k} className="hw-gap is-missing" />
                    : <span key={k} className="hw-hang is-on" />)}
                </span>}
              </span>
            )}
          </div>
          {list.map((s, i) => (
            <div key={s.key} className="contents">
              {i > 0 && <span className="hw-flow" aria-hidden><RiArrowRightSLine className="size-4" /></span>}
              <StationView s={s} perRow={rules.perRow} />
            </div>
          ))}
        </div>
      </div>
      <footer className="hw-scada-foot">
        <span><b>{rules.perRow}</b> hangers a row</span>
        <span><b>{duration(rules.dipMin)}</b> in each tank, ±{rules.graceSec} s</span>
        <span>load a row in <b>{mmss(rules.loadTargetSec)}</b></span>
      </footer>
    </section>
  )
}

function StationView({ s, perRow }: { s: Station; perRow: number }) {
  const pct = Math.min(100, (s.elapsed / s.limit) * 100)
  // A hook the loader has passed without hanging anything is a gap; ahead of the loader it is just not loaded yet.
  const slot = (k: number) => (k >= s.placed ? 'is-empty' : s.gaps.includes(k) ? 'is-missing' : 'is-on')
  const seenGaps = s.gaps.filter((k) => k < s.placed).length
  const count = Math.min(s.placed, perRow) - seenGaps
  const short = seenGaps > 0
  const label = s.liquid
    ? `${s.name}: row ${s.row + 1}, ${s.hangers} of ${perRow} hangers, ${mmss(s.elapsed)} of ${s.of}, ${s.state.word.toLowerCase()}`
    : `Loading bay: row ${s.row + 1}, ${count} of ${perRow} hangers on, ${mmss(s.elapsed)}, ${s.state.word.toLowerCase()}`
  return (
    <div className={cn('hw-st', `is-${s.state.tone}`)} role="group" aria-label={label}>
      <div className="hw-st-head">
        <span>{s.name}</span>
        <span className="hw-st-row">{s.empty ? '—' : <>R{s.row + 1} · <b className={cn('hw-count', short && 'is-short')}>{count}/{perRow}</b></>}</span>
      </div>
      <div className={cn('hw-tank', !s.liquid && 'is-bay')} style={s.liquid ? ({ '--liq': s.liquid } as CSSProperties) : undefined}>
        {!s.empty && <span className="hw-flight" />}
        {!s.empty && <div key={`h${s.row}`} className="hw-hangers">
          {rods(perRow, (k) => <span key={k} className={cn('hw-hang', slot(k))} />)}
        </div>}
        {s.liquid && <span className="hw-liquid" />}
        {/* The gaps are drawn again above the liquid so an empty hook stays visible in every tank. */}
        {short && (
          <div key={`g${s.row}`} className="hw-hangers hw-gaps" aria-hidden>
            {rods(perRow, (k) => <span key={k} className={cn('hw-gap', slot(k) === 'is-missing' && 'is-missing')} />)}
          </div>
        )}
      </div>
      <div className="hw-st-time">
        <span className="hw-mono hw-big">{mmss(s.elapsed)}</span>
        <span className="hw-mono hw-of">/ {s.of}</span>
      </div>
      <div className="hw-prog"><i style={{ width: `${pct}%` }} /></div>
      <div className="hw-st-state">{s.state.word}</div>
    </div>
  )
}

/* ---------- Shifts ---------- */

function ShiftTable({ runs, rules }: { runs: ShiftRun[]; rules: LineRules }) {
  return (
    <div className="overflow-x-auto">
      <table className="hw-table">
        <thead>
          <tr><th>Shift</th><th className="r">Score</th><th className="r">Rows</th><th className="r">Full</th><th className="r">On time</th><th className="r">Load a row</th></tr>
        </thead>
        <tbody>
          {runs.map((r) => {
            const g = grade(r.score)
            return (
              <tr key={r.shift.id} className={r.running ? 'is-on' : undefined}>
                <td>
                  <div className="flex items-center gap-2">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: `rgb(${tintOf(r.i)})` }} aria-hidden />
                    <span className="text-label-sm text-text-strong-950">{r.shift.name}</span>
                    {r.running && <span className="hw-tag">On now</span>}
                  </div>
                  <div className="truncate pl-4 text-paragraph-xs text-text-sub-600">{span(r.shift)}{r.shift.lead && <> · {r.shift.lead}</>}</div>
                </td>
                <td className="r">
                  <div className="flex items-center justify-end gap-2">
                    <span className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-bg-weak-50 sm:block">
                      <span className={cn('block h-full rounded-full', `hw-fill-${g.tone}`)} style={{ width: `${r.score}%` }} />
                    </span>
                    <span className={cn('hw-mono text-label-md', `hw-text-${g.tone}`)}>{r.score}</span>
                  </div>
                </td>
                <td className="r hw-mono">{r.rows}{r.running && <span className="text-text-soft-400">*</span>}</td>
                <td className={cn('r hw-mono', r.full < 95 && 'text-warning-base')}>{r.full}%</td>
                <td className={cn('r hw-mono', r.onTime < 90 && 'text-warning-base')}>{r.onTime}%</td>
                <td className={cn('r hw-mono', r.load > rules.loadTargetSec && 'text-warning-base')}>{mmss(r.load)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="px-4 py-2.5 text-paragraph-xs text-text-soft-400">
        Score: the average of rows fully loaded, rows on time in every tank, and rows loaded within {mmss(rules.loadTargetSec)}.
        {runs.some((r) => r.running) && ' * so far.'}
      </p>
    </div>
  )
}

/* ---------- Alerts ---------- */

type Alert = { tone: 'bad' | 'warn' | 'info'; what: ReactNode; detail: string; when?: string }

function buildAlerts(runs: ShiftRun[], people: ReturnType<typeof workers>, rules: LineRules): Alert[] {
  const out: Alert[] = []
  const worst = runs.reduce((w, r) => (r.score < w.score ? r : w))
  if (worst.score < 80) out.push({ tone: 'bad', what: <>{worst.shift.name} is behind</>, detail: `Score ${worst.score}: ${worst.half} rows short, ${times(worst.wrongTime)} wrong time` })
  const slowest = runs.reduce((w, r) => (r.load > w.load ? r : w))
  if (slowest.load > rules.loadTargetSec) out.push({ tone: 'warn', what: <>{slowest.shift.name} loads slowly</>, detail: `${mmss(slowest.load)} a row against ${mmss(rules.loadTargetSec)}` })
  const row = BY_ROW.indexOf(Math.max(...BY_ROW))
  out.push({ tone: 'bad', what: <>Check the hooks on row {row + 1}</>, detail: `${BY_ROW[row]} mistakes today, often short of hangers` })
  TANKS.forEach((t, i) => {
    const b = BY_TANK[i]!
    if (b.early >= 8) out.push({ tone: 'warn', what: <>{t.name}: rows taken out early</>, detail: `${times(b.early)} today` })
    if (b.late >= 8) out.push({ tone: 'warn', what: <>{t.name}: rows left in too long</>, detail: `${times(b.late)} today` })
  })
  const talk = people.filter((p) => p.score < 90).sort((a, b) => a.score - b.score)
  if (talk.length === 1) out.push({ tone: 'info', what: <>Have a word with {talk[0]!.name}</>, detail: talk[0]!.note })
  else if (talk.length) out.push({ tone: 'info', what: <>{talk.length} workers need a word</>, detail: talk.map((p) => first(p.name)).join(', ') + ': see Workers below' })
  return out
}

function AlertList({ alerts }: { alerts: Alert[] }) {
  if (!alerts.length) return <p className="p-4 text-paragraph-sm text-text-sub-600">Nothing to look at today.</p>
  return (
    <ul className="m-0 list-none divide-y divide-stroke-soft-200 p-0">
      {alerts.map((a, i) => (
        <li key={i} className="flex items-start gap-3 px-4 py-2.5">
          <span className={cn('hw-sev mt-1.5', `is-${a.tone}`)} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-label-sm text-text-strong-950">{a.what}</span>
            <span className="block truncate text-paragraph-xs text-text-sub-600">{a.detail}</span>
          </span>
          {a.tone !== 'info' && <RiErrorWarningLine className={cn('mt-0.5 size-4 shrink-0', a.tone === 'bad' ? 'text-error-base' : 'text-warning-base')} aria-label={a.tone === 'bad' ? 'Serious' : 'Watch'} />}
        </li>
      ))}
    </ul>
  )
}

/* ---------- Workers ---------- */

function WorkerTable({ people, shifts, rules }: { people: ReturnType<typeof workers>; shifts: Shift[]; rules: LineRules }) {
  const sorted = [...people].sort((a, b) => b.score - a.score)
  return (
    <div className="overflow-x-auto">
      <table className="hw-table">
        <thead>
          <tr><th>Worker</th><th className="r">Rows</th><th className="r">Full</th><th className="r">On time</th><th className="r">Load a row</th><th className="r">Score</th></tr>
        </thead>
        <tbody>
          {sorted.map((p) => {
            const g = grade(p.score)
            const si = shifts.findIndex((s) => s.id === p.shift.id)
            return (
              <tr key={p.name} className={p.score < 90 ? 'is-flag' : undefined}>
                <td>
                  <div className="truncate text-label-sm text-text-strong-950">{p.name}</div>
                  <div className="flex min-w-0 items-center gap-1.5 text-paragraph-xs text-text-sub-600">
                    <span className="size-1.5 shrink-0 rounded-full" style={{ background: `rgb(${tintOf(si)})` }} aria-hidden />
                    <span className="truncate">{p.shift.name} · {p.note}</span>
                  </div>
                </td>
                <td className="r hw-mono">{p.rows}</td>
                <td className={cn('r hw-mono', p.full < 95 && 'text-warning-base')}>{p.full}%</td>
                <td className={cn('r hw-mono', p.onTime < 90 && 'text-warning-base')}>{p.onTime}%</td>
                <td className={cn('r hw-mono', p.load > rules.loadTargetSec && 'text-warning-base')}>{mmss(p.load)}</td>
                <td className={cn('r hw-mono text-label-md', `hw-text-${g.tone}`)}>{p.score}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/* ---------- Loading time ---------- */

function LoadChart({ shifts, rules, now }: { shifts: Shift[]; rules: LineRules; now: number }) {
  const target = rules.loadTargetSec
  const hourNow = Math.floor(now / 60)
  const bars = Array.from({ length: 24 }, (_, k) => {
    const hour = (hourNow - 23 + k + 24) % 24
    const mid = hour * 60 + 30
    // Where two shifts overlap, the hour counts for the one that started last.
    const o = shifts.map((s, i) => ({ i, into: intoShift(s, mid), len: lengthOf(s) })).filter((x) => x.into !== null)
      .sort((a, b) => a.into! - b.into!)[0]
    if (!o) return { hour, load: null as number | null, i: -1 }
    const p = PROFILES[o.i % PROFILES.length]!
    // Loading slows down as the shift wears on; a little noise so no two hours look the same.
    return { hour, load: Math.round(p.load - 8 + (o.into! / o.len) * 18 + Math.sin(hour * 1.7 + o.i) * 6), i: o.i }
  })
  const top = Math.max(target * 1.5, ...bars.map((b) => b.load ?? 0))
  const over = bars.filter((b) => b.load !== null && b.load > target).length
  return (
    <div>
      <div className="relative flex h-36 items-end gap-[3px]" role="img"
        aria-label={`Time to load a row, each hour of the last 24. ${over} hours over the ${mmss(target)} target.`}>
        <span className="hw-target absolute inset-x-0" style={{ bottom: `${(target / top) * 100}%` }} aria-hidden>
          <span className="hw-mono absolute -top-[17px] right-0 text-[11px] text-text-sub-600">{mmss(target)}</span>
        </span>
        {bars.map((b, k) => (
          <span key={k} className="flex h-full min-w-0 flex-1 items-end"
            title={b.load === null ? `${clock(b.hour * 60)}: no shift` : `${clock(b.hour * 60)}, ${shifts[b.i]?.name}: ${mmss(b.load)} a row`}>
            {b.load === null ? <span className="h-0.5 w-full bg-stroke-soft-200" /> : (
              <span className={cn('pv-bar w-full rounded-t-[2px]', b.load > target ? 'hw-bar-over' : 'hw-bar-ok')}
                style={{ height: `${(b.load / top) * 100}%`, '--delay': `${k * 12}ms` } as CSSProperties} />
            )}
          </span>
        ))}
      </div>
      <div className="hw-mono mt-1 flex justify-between text-[11px] text-text-soft-400" aria-hidden>
        {bars.filter((_, k) => k % 6 === 0).map((b) => <span key={b.hour}>{String(b.hour).padStart(2, '0')}:00</span>)}
        <span>now</span>
      </div>
      <p className="mt-3 text-paragraph-sm text-text-strong-950">
        {over === 0 ? <>Every hour within {mmss(target)} a row.</> : <><b className="font-medium">{over} of 24 hours</b> over the target. Loading slows in the last hours of each shift.</>}
      </p>
    </div>
  )
}
