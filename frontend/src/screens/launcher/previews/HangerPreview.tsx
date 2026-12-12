/**
 * Hanger Watch preview, written for the plant owner, not for engineers. It answers two questions first: how did each
 * shift do today, and which workers are doing well or need a word. Then the line as it runs now and where the mistakes
 * happen. Behind it (later): cameras over the tanks and a server that counts the hangers on each row and times each dip.
 * The rule on the line: every row carries 6 hangers and stays 5 minutes in each tank. All numbers here are sample data.
 */
import {
  RiCheckboxCircleLine, RiErrorWarningLine, RiGroupLine, RiMapPinLine, RiThumbDownLine, RiThumbUpLine, RiTimeLine, RiWebcamLine,
} from '@remixicon/react'
import { type CSSProperties } from 'react'
import { cn } from '../../../components/ui'
import { Avatar, Panel, Pill, useTicker } from './kit'

const PER_ROW = 6
const DIP = 300 // 5 minutes in each tank
const LATE = 15 // seconds over or under before it counts as a mistake
const ROWS = 8

const TANKS = ['Degreasing', 'Rinse', 'Plating', 'Final rinse']
const LOAD = [6, 6, 5, 6, 6, 4, 6, 6] // hangers on each row this round
const STAY = [300, 302, 296, 248, 301, 355, 299, 303] // how long each row stays in a tank this round

/** A score out of 100: how often the row was fully loaded and the time in the tank was right. */
const score = (full: number, onTime: number) => Math.round((full * onTime) / 100)
type Grade = { word: string; tone: 'good' | 'warn' | 'bad' }
const grade = (s: number): Grade => (s >= 85 ? { word: 'Good', tone: 'good' } : s >= 75 ? { word: 'Average', tone: 'warn' } : { word: 'Poor', tone: 'bad' })
const toneText = { good: 'text-success-base', warn: 'text-warning-base', bad: 'text-error-base' }

const SHIFTS = [
  { name: 'Morning shift', short: 'A', hours: '6 am – 2 pm', lead: 'Ramesh K.', rows: 92, half: 3, time: 5, full: 97, onTime: 94 },
  { name: 'Evening shift', short: 'B', hours: '2 pm – 10 pm', lead: 'Suresh P.', rows: 88, half: 7, time: 9, full: 92, onTime: 89 },
  { name: 'Night shift', short: 'C', hours: '10 pm – 6 am', lead: 'Imran S.', rows: 71, half: 11, time: 16, full: 84, onTime: 78 },
]
const PEOPLE = [
  { name: 'Anil Kumar', shift: 'Morning', rows: 47, full: 98, onTime: 96, note: 'Every row full, right time' },
  { name: 'Deepak Yadav', shift: 'Morning', rows: 45, full: 96, onTime: 92, note: 'Steady all shift' },
  { name: 'Vikas Sharma', shift: 'Evening', rows: 44, full: 95, onTime: 91, note: 'Steady all shift' },
  { name: 'Manoj Singh', shift: 'Evening', rows: 44, full: 89, onTime: 87, note: 'Loaded 5 hangers in place of 6, 5 times' },
  { name: 'Rakesh Verma', shift: 'Night', rows: 36, full: 86, onTime: 80, note: 'Took rows out of the rinse tank too early, 7 times' },
  { name: 'Sanjay Gupta', shift: 'Night', rows: 35, full: 82, onTime: 76, note: 'Loaded 4 or 5 hangers in place of 6, 6 times' },
]
const BY_ROW = [2, 2, 10, 2, 1, 15, 1, 4] // mistakes today on each row
const BY_TANK = [
  { early: 1, late: 3 },
  { early: 9, late: 2 },
  { early: 2, late: 8 },
  { early: 3, late: 1 },
]
const RECENT = [
  { time: '11:42', who: 'Sanjay Gupta', what: 'Row 6 went into Plating with only 4 hangers' },
  { time: '11:31', who: 'Rakesh Verma', what: 'Row 3 taken out of Rinse after 4 minutes' },
  { time: '11:05', who: 'Rakesh Verma', what: 'Row 6 left in Plating for 6 minutes' },
  { time: '10:47', who: 'Sanjay Gupta', what: 'Row 3 went into Degreasing with only 5 hangers' },
]

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function HangerPreview() {
  const tick = useTicker(1000)
  const people = PEOPLE.map((p) => ({ ...p, score: score(p.full, p.onTime) }))
  const well = people.filter((p) => p.score >= 85)
  const help = people.filter((p) => p.score < 85)
  const worstShift = SHIFTS.reduce((w, s) => (score(s.full, s.onTime) < score(w.full, w.onTime) ? s : w))
  const worstRow = BY_ROW.indexOf(Math.max(...BY_ROW))
  const maxRow = Math.max(...BY_ROW)

  return (
    <div className="space-y-4">
      {/* The answer in one line */}
      <div className="pv-rise flex items-start gap-3 rounded-2xl bg-warning-lighter/60 px-4 py-3 ring-1 ring-inset ring-warning-base/30">
        <RiErrorWarningLine className="mt-0.5 size-5 shrink-0 text-warning-base" />
        <p className="text-paragraph-md text-text-strong-950">
          <b className="font-medium">Today: the line is mostly fine.</b> The {worstShift.name.toLowerCase()} is falling behind,
          and {help.length} workers need a word: {help.map((p) => p.name.split(' ')[0]).join(', ')}.
        </p>
      </div>

      {/* 1. Shifts */}
      <Panel title="How each shift did today" icon={RiTimeLine}>
        <div className="grid gap-3 md:grid-cols-3">
          {SHIFTS.map((s, i) => {
            const sc = score(s.full, s.onTime)
            const g = grade(sc)
            return (
              <div key={s.name} className="pv-rise rounded-xl p-4 ring-1 ring-inset ring-stroke-soft-200" style={{ '--delay': `${i * 60}ms` } as CSSProperties}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-label-md text-text-strong-950">{s.name}</div>
                    <div className="text-paragraph-xs text-text-sub-600">{s.hours} · in charge: {s.lead}</div>
                  </div>
                  <Pill tone={g.tone}>{g.word}</Pill>
                </div>
                <div className="mt-3 flex items-baseline gap-1.5">
                  <span className={cn('text-title-h4 tabular-nums', toneText[g.tone])}>{sc}</span>
                  <span className="text-paragraph-sm text-text-sub-600">out of 100</span>
                </div>
                <div className="mt-2 h-2 rounded-full bg-bg-weak-50">
                  <div className={cn('pv-hbar h-2 rounded-full', g.tone !== 'good' && 'pv-hbar-warn')} style={{ width: `${sc}%`, '--delay': `${i * 80}ms` } as CSSProperties} />
                </div>
                <ul className="m-0 mt-3 list-none space-y-1 p-0 text-paragraph-sm text-text-sub-600">
                  <li>{s.rows} rows done</li>
                  <li className={s.half > 5 ? 'text-warning-base' : undefined}>{s.half} rows not fully loaded</li>
                  <li className={s.time > 8 ? 'text-warning-base' : undefined}>{s.time} times wrong time in a tank</li>
                </ul>
              </div>
            )
          })}
        </div>
        <p className="mt-3 text-paragraph-xs text-text-sub-600">
          The score goes down each time a row goes in with fewer than {PER_ROW} hangers, or stays in a tank more or less than 5 minutes.
        </p>
      </Panel>

      {/* 2. People */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={`Working well (${well.length})`} icon={RiThumbUpLine} bodyClassName="p-2">
          <PeopleList rows={well} />
        </Panel>
        <Panel title={`Need a word (${help.length})`} icon={RiThumbDownLine} bodyClassName="p-2">
          <PeopleList rows={help} />
        </Panel>
      </div>

      {/* 3. The line now */}
      <Panel title="On the line right now" icon={RiWebcamLine} action={<span className="pv-live">Live</span>}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {TANKS.map((tank, t) => {
            const clock = tick * 12 + t * 90
            const row = ((Math.floor(clock / DIP) + t * 2) % ROWS + ROWS) % ROWS
            const stay = STAY[row]!
            const elapsed = ((clock % DIP) / DIP) * stay
            const hangers = LOAD[row]!
            const short = hangers < PER_ROW
            const over = elapsed > DIP + LATE
            const early = stay < DIP - LATE && elapsed >= stay - 12
            const ok = !short && !over && !early
            return (
              <div key={tank} className={cn('rounded-xl p-3 ring-1 ring-inset', ok ? 'ring-stroke-soft-200' : 'pv-hanger-low')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-label-sm text-text-strong-950">{tank} tank</span>
                  <span className="text-paragraph-xs text-text-sub-600">Row {row + 1}</span>
                </div>
                <div className="pv-tank relative mt-2 flex h-16 items-start justify-center gap-1.5 overflow-hidden rounded-lg pt-1.5 ring-1 ring-inset ring-stroke-soft-200"
                  aria-label={`${hangers} of ${PER_ROW} hangers`}>
                  <span className="pv-water absolute inset-x-0 bottom-0 h-[55%] opacity-60" aria-hidden />
                  {Array.from({ length: PER_ROW }, (_, k) => (
                    <span key={k} className="relative flex flex-col items-center">
                      <span className="pv-hook !h-1.5 !w-2.5 !border-[1.5px]" />
                      <span className={cn('h-8 w-2.5 rounded-sm', k < hangers ? (short ? 'pv-slot-low' : 'pv-slot-on') : 'pv-slot-off')} />
                    </span>
                  ))}
                </div>
                <div className="mt-2 flex items-center justify-between text-paragraph-xs">
                  <span className={short ? 'text-warning-base' : 'text-text-sub-600'}>{hangers} of {PER_ROW} hangers</span>
                  <span className={cn('tabular-nums', over || early ? 'text-error-base' : 'text-text-strong-950')}>{mmss(elapsed)} of 5 min</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-weak-50">
                  <div className={cn('h-1.5 rounded-full transition-[width] duration-1000 ease-linear', over || early ? 'bg-error-base' : 'pv-hbar')}
                    style={{ width: `${Math.min(100, (elapsed / DIP) * 100)}%`, animation: 'none' }} />
                </div>
                <div className="mt-2">
                  {ok && <Pill tone="good"><RiCheckboxCircleLine className="size-3" />All fine</Pill>}
                  {short && <Pill tone="warn">{PER_ROW - hangers} hanger{PER_ROW - hangers > 1 ? 's' : ''} missing</Pill>}{' '}
                  {over && <Pill tone="bad">Left in too long</Pill>}
                  {early && <Pill tone="bad">Taken out too early</Pill>}
                </div>
              </div>
            )
          })}
        </div>
      </Panel>

      {/* 4. Where it goes wrong */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Which row has the most mistakes" icon={RiMapPinLine}>
          <div className="flex h-36 items-end gap-3">
            {BY_ROW.map((n, i) => (
              <div key={i} className="flex h-full flex-1 flex-col items-center justify-end gap-1" title={`Row ${i + 1}: ${n} mistakes today`}>
                <span className="text-label-xs tabular-nums text-text-strong-950">{n}</span>
                <span className="pv-bar w-full max-w-9 rounded-t-md"
                  style={{ height: `${(n / maxRow) * 100}%`, '--delay': `${i * 50}ms`, ...(i === worstRow ? { background: 'var(--error-base)' } : {}) } as CSSProperties} />
                <span className={cn('text-label-xs', i === worstRow ? 'text-error-base' : 'text-text-sub-600')}>Row {i + 1}</span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-paragraph-sm text-text-strong-950">
            <b className="font-medium">Row {worstRow + 1}</b> often goes in with 4 or 5 hangers. Its hooks may be bent: worth a check.
          </p>
        </Panel>
        <Panel title="Which tank gets the timing wrong" icon={RiTimeLine}>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {TANKS.map((tank, i) => {
              const b = BY_TANK[i]!
              const total = b.early + b.late
              return (
                <li key={tank} className="flex items-center gap-3">
                  <span className="w-28 shrink-0 text-label-sm text-text-strong-950">{tank}</span>
                  <span className="flex-1 text-paragraph-sm text-text-sub-600">
                    {total === 0 ? 'Always on time' : [b.early && `taken out early ${b.early}×`, b.late && `left in too long ${b.late}×`].filter(Boolean).join(', ')}
                  </span>
                  {total >= 8 ? <Pill tone="warn">Check</Pill> : <Pill tone="good">Fine</Pill>}
                </li>
              )
            })}
          </ul>
        </Panel>
      </div>

      {/* 5. Latest mistakes */}
      <Panel title="Latest mistakes caught by the camera" icon={RiGroupLine} bodyClassName="p-2"
        action={<span className="text-paragraph-xs text-text-sub-600">The shift in-charge gets a photo of each one</span>}>
        <ul className="m-0 grid list-none gap-1 p-0 md:grid-cols-2">
          {RECENT.map((e) => (
            <li key={e.time} className="flex items-center gap-3 rounded-xl px-2 py-2">
              <span className="w-10 text-label-xs tabular-nums text-text-sub-600">{e.time}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-label-sm text-text-strong-950">{e.what}</span>
                <span className="block text-paragraph-xs text-text-sub-600">{e.who}</span>
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  )
}

function PeopleList({ rows }: { rows: { name: string; shift: string; rows: number; score: number; note: string }[] }) {
  return (
    <ul className="m-0 list-none p-0">
      {rows.map((p) => {
        const g = grade(p.score)
        return (
          <li key={p.name} className="flex items-center gap-3 rounded-xl px-2 py-2.5">
            <Avatar name={p.name} size={32} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-label-sm text-text-strong-950">{p.name} <span className="font-normal text-text-sub-600">· {p.shift} shift</span></span>
              <span className="block truncate text-paragraph-xs text-text-sub-600">{p.note}</span>
            </span>
            <span className="text-right">
              <span className={cn('block text-label-md tabular-nums', toneText[g.tone])}>{p.score}</span>
              <span className="block text-paragraph-xs text-text-soft-400">{p.rows} rows</span>
            </span>
          </li>
        )
      })}
    </ul>
  )
}
