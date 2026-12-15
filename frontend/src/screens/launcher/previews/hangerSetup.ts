/**
 * Hanger Watch setup: the shifts the plant runs and the rules on the line. The plant decides how many shifts there
 * are (1 to 6) and when each starts and ends; the dashboard follows. In the preview it is kept in this browser only.
 */
export interface Shift { id: string; name: string; start: string; end: string; lead: string }
export interface LineRules {
  perRow: number // hangers on every row
  dipMin: number // minutes a row stays in each tank
  graceSec: number // seconds early or late before it counts as a mistake
  loadTargetSec: number // seconds to load a full row of hangers
}
export interface HangerSetup { shifts: Shift[]; rules: LineRules }

export const DAY = 1440
export const MAX_SHIFTS = 6
const KEY = 'hitech.hangers.setup'

export const DEFAULT_SETUP: HangerSetup = {
  shifts: [
    { id: 'a', name: 'Morning shift', start: '06:00', end: '14:00', lead: 'Ramesh K.' },
    { id: 'b', name: 'Evening shift', start: '14:00', end: '22:00', lead: 'Suresh P.' },
    { id: 'c', name: 'Night shift', start: '22:00', end: '06:00', lead: 'Imran S.' },
  ],
  rules: { perRow: 6, dipMin: 5, graceSec: 15, loadTargetSec: 90 },
}

export const RULE_LIMITS: Record<keyof LineRules, [number, number]> = {
  perRow: [1, 20], dipMin: [1, 60], graceSec: [0, 120], loadTargetSec: [10, 900],
}

/** One colour for each shift, in order, used wherever a shift is drawn: Hi-Tech green, then the metal finishes
 *  (steel, brass, zinc, teal, copper), muted so amber and red stay for problems. */
export const SHIFT_TINTS = ['36 102 79', '79 102 128', '150 120 62', '104 116 110', '46 112 122', '128 92 78']
export const tintOf = (i: number) => SHIFT_TINTS[i % SHIFT_TINTS.length]!

const pad = (n: number) => String(n).padStart(2, '0')
export const toMin = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  return (((h || 0) * 60 + (m || 0)) % DAY + DAY) % DAY
}
export const toHHMM = (m: number) => `${pad(Math.floor(((m % DAY) + DAY) % DAY / 60))}:${pad(((m % 60) + 60) % 60)}`

/** Minutes a shift lasts. A shift that starts and ends at the same time runs all day. */
export const lengthOf = (s: Pick<Shift, 'start' | 'end'>) => (toMin(s.end) - toMin(s.start) + DAY) % DAY || DAY
/** Minutes since the shift started, if it is running at this minute of the day. */
export const intoShift = (s: Shift, minute: number) => {
  const into = (minute - toMin(s.start) + DAY) % DAY
  return into < lengthOf(s) ? into : null
}

/** "6 am", "2:30 pm", "12 am" for midnight. */
export const clock = (m: number) => {
  const t = ((m % DAY) + DAY) % DAY
  const h = Math.floor(t / 60)
  const mm = t % 60
  return `${h % 12 || 12}${mm ? `:${pad(mm)}` : ''} ${h < 12 ? 'am' : 'pm'}`
}
export const span = (s: Pick<Shift, 'start' | 'end'>) => `${clock(toMin(s.start))} – ${clock(toMin(s.end))}`
/** "8 h", "7 h 30 min", "45 min". */
export const duration = (min: number) => {
  const h = Math.floor(min / 60)
  const m = Math.round(min % 60)
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`
}
export const mmss = (s: number) => `${Math.floor(s / 60)}:${pad(Math.floor(Math.abs(s) % 60))}`

const NAMES: Record<number, string[]> = {
  1: ['Day shift'],
  2: ['Day shift', 'Night shift'],
  3: ['Morning shift', 'Evening shift', 'Night shift'],
}
export const newId = () => Math.random().toString(36).slice(2, 9)

/** Equal shifts that fill the whole day from `start`. Names and people in charge are kept where they line up. */
export function splitDay(count: number, start: string, old: Shift[]): Shift[] {
  const from = toMin(start)
  const len = DAY / count
  return Array.from({ length: count }, (_, i) => ({
    id: old[i]?.id ?? newId(),
    name: NAMES[count]?.[i] ?? `Shift ${String.fromCharCode(65 + i)}`,
    start: toHHMM(Math.round(from + i * len)),
    end: toHHMM(Math.round(from + (i + 1) * len)),
    lead: old[i]?.lead ?? '',
  }))
}

export interface Run { from: number; to: number; owners: number[] }
/** The day from midnight to midnight cut into runs, each covered by the same shifts (none, one or several). */
export function coverage(shifts: Shift[]): Run[] {
  const owners: number[][] = Array.from({ length: DAY }, () => [])
  shifts.forEach((s, i) => {
    const st = toMin(s.start)
    const len = lengthOf(s)
    for (let k = 0; k < len; k++) owners[(st + k) % DAY]!.push(i)
  })
  const runs: Run[] = []
  owners.forEach((o, m) => {
    const last = runs[runs.length - 1]
    if (last && last.owners.join() === o.join()) last.to = m + 1
    else runs.push({ from: m, to: m + 1, owners: o })
  })
  return runs
}

/** Gaps and overlaps, with a run that crosses midnight told as one. */
export function coverageNotes(shifts: Shift[]) {
  const runs = coverage(shifts).map((r) => ({ ...r }))
  if (runs.length > 1 && runs[0]!.owners.join() === runs[runs.length - 1]!.owners.join()) {
    runs[runs.length - 1]!.to = runs[0]!.to + DAY
    runs.shift()
  }
  const gaps = runs.filter((r) => r.owners.length === 0)
  const overlaps = runs.filter((r) => r.owners.length > 1)
  return { gaps, overlaps }
}

/** What stops the shifts being saved, by shift id. */
export function shiftErrors(shifts: Shift[]): Record<string, string> {
  const errors: Record<string, string> = {}
  const seen = new Map<string, number>()
  shifts.forEach((s) => {
    const name = s.name.trim().toLowerCase()
    if (!name) errors[s.id] = 'Give this shift a name.'
    else if (seen.has(name)) errors[s.id] = 'Two shifts have this name.'
    else if (!/^\d\d:\d\d$/.test(s.start) || !/^\d\d:\d\d$/.test(s.end)) errors[s.id] = 'Pick a start and an end time.'
    else if (shifts.length > 1 && s.start === s.end) errors[s.id] = 'It starts and ends at the same time.'
    seen.set(name, 1)
  })
  return errors
}

const okShift = (s: unknown): s is Shift => {
  const x = s as Shift
  return Boolean(x) && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.start === 'string'
    && typeof x.end === 'string' && typeof x.lead === 'string'
}

export function loadSetup(): HangerSetup {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as HangerSetup | null
    if (!raw || !Array.isArray(raw.shifts) || !raw.shifts.length || !raw.shifts.every(okShift)) return DEFAULT_SETUP
    const rules = { ...DEFAULT_SETUP.rules }
    for (const k of Object.keys(RULE_LIMITS) as (keyof LineRules)[]) {
      const v = Number(raw.rules?.[k])
      const [lo, hi] = RULE_LIMITS[k]
      if (Number.isFinite(v) && v >= lo && v <= hi) rules[k] = v
    }
    return { shifts: raw.shifts.slice(0, MAX_SHIFTS), rules }
  } catch {
    return DEFAULT_SETUP
  }
}

export function saveSetup(setup: HangerSetup) {
  try {
    localStorage.setItem(KEY, JSON.stringify(setup))
  } catch {
    // Private mode or storage full: the setup still holds until the page is closed.
  }
}
