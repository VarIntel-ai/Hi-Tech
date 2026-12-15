/**
 * E-way bill visuals: the "generating" panel shown while the portal works (it can take a while in production),
 * the route strip and the time bars on the e-way bill page. CSS lives in index.css under "E-way bill motion";
 * every animation stops for users who ask for reduced motion.
 */
import { RiCheckLine, RiCloseCircleLine, RiLoader4Line, RiRoadsterLine, RiTruckLine, type RemixiconComponentType } from '@remixicon/react'
import { useEffect, useState, type ReactNode } from 'react'
import { cn } from '../alignui/utils/cn'
import { dateTime, fromNow } from '../format'

/** Seconds since `active` became true; 0 while false. */
export function useElapsed(active: boolean) {
  const [s, setS] = useState(0)
  useEffect(() => {
    if (!active) { setS(0); return }
    const start = Date.now()
    const t = setInterval(() => setS(Math.floor((Date.now() - start) / 1000)), 500)
    return () => clearInterval(t)
  }, [active])
  return s
}

/** Where the real work is: saving our details, the request out at the portal, the portal's answer back. */
export type GenPhase = 'saving' | 'sending' | 'answered'

/** Each step stays on screen at least this long. A step moves on only when its real request has finished,
 *  so a slow portal keeps its step spinning as long as it takes; a fast one still shows each step for 0.3 s. */
export const GEN_STEP_MS = 300
/** So the result shows no sooner than this after the click, however fast the portal answers. */
export const GEN_MIN_MS = 3 * GEN_STEP_MS

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Runs one step's real request and resolves (or throws) no sooner than GEN_STEP_MS after it started. */
export async function atLeastAStep<T>(work: Promise<T> | (() => Promise<T>)): Promise<T> {
  const started = Date.now()
  try {
    return await (typeof work === 'function' ? work() : work)
  } finally {
    const rest = GEN_STEP_MS - (Date.now() - started)
    if (rest > 0) await sleep(rest)
  }
}

/** The last step, the portal's answer, also stays up GEN_STEP_MS before the result replaces the panel. */
export const showAnswer = () => sleep(GEN_STEP_MS)

/** Milliseconds since mount, ticking fast enough to move the steps on time. */
function useElapsedMs() {
  const [ms, setMs] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const t = setInterval(() => setMs(Date.now() - start), 50)
    return () => clearInterval(t)
  }, [])
  return ms
}

const EWB_TEXT = { title: 'Generating e-way bill…', steps: ['Transport details saved', 'At the e-way bill portal', 'Portal answered'] }
export const IRN_TEXT = { title: 'Generating IRN…', steps: ['Bill checked', 'At the IRP (e-invoice portal)', 'IRP answered'] }

/** Shown in place of the status bar while an e-way bill (or, with IRN_TEXT, an IRN) is being made. */
export function EwbGenerating({ phase, from, to, text = EWB_TEXT, icon: Icon = RiTruckLine }: {
  phase: GenPhase; from?: string; to?: string; text?: { title: string; steps: string[] }; icon?: RemixiconComponentType
}) {
  const ms = useElapsedMs()
  const elapsed = Math.floor(ms / 1000)
  // The steps follow the real requests (the caller moves `phase` on when each one returns): our save, the
  // request out at the portal (the portal gives no progress while it works, so the clock counts), its answer.
  const at = phase === 'saving' ? 0 : phase === 'sending' ? 1 : 2
  const steps: { key: string; label: string; state: 'done' | 'now' | 'next' }[] = [
    { key: 'save', label: text.steps[0], state: at > 0 ? 'done' : 'now' },
    { key: 'send', label: text.steps[1], state: at > 1 ? 'done' : at === 1 ? 'now' : 'next' },
    { key: 'wait', label: text.steps[2], state: at > 1 ? 'done' : 'next' },
  ]
  return (
    <div className="ewb-gen border-b border-stroke-soft-200 bg-primary-alpha-10 px-5 py-4" role="status" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-label-md text-primary-base">{text.title}</div>
        <div className="font-mono text-paragraph-xs tabular-nums text-text-sub-600">{elapsed}s</div>
      </div>
      {/* The truck drives along the road between the two places. */}
      <div className="mt-3 flex items-center gap-3 text-paragraph-xs text-text-sub-600">
        <span className="max-w-[30%] truncate">{from}</span>
        <div className="ewb-road relative h-7 flex-1 overflow-hidden">
          <div className="ewb-road-line absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2" />
          <Icon className="ewb-truck absolute top-0.5 size-6 text-primary-base" />
        </div>
        <span className="max-w-[30%] truncate text-right">{to}</span>
      </div>
      <ol className="mt-3 grid gap-2 sm:grid-cols-3">
        {steps.map((s) => (
          <li key={s.key} className={cn('flex items-center gap-2 text-paragraph-sm transition-colors',
            s.state === 'next' ? 'text-text-soft-400' : 'text-text-strong-950')}>
            <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full',
              s.state === 'done' ? 'ewb-pop bg-success-base text-static-white' : s.state === 'now' ? 'text-primary-base' : 'ring-1 ring-inset ring-stroke-soft-200')}>
              {s.state === 'done' ? <RiCheckLine className="size-3.5" /> : s.state === 'now' ? <RiLoader4Line className="size-4 animate-spin" /> : null}
            </span>
            {s.label}
          </li>
        ))}
      </ol>
      {elapsed >= 12 && (
        <p className="ewb-fade mt-3 text-paragraph-xs text-text-sub-600">
          The portal is slow right now. Keep this page open: the number appears here as soon as it is issued.
        </p>
      )}
    </div>
  )
}

/** A check mark that draws itself, for the moment the e-way bill is made. */
export function DrawnCheck({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn('ewb-check', className)} aria-hidden>
      <circle cx="12" cy="12" r="11" className="ewb-check-circle" />
      <path d="M7 12.5l3.2 3.2L17 9" className="ewb-check-tick" fill="none" />
    </svg>
  )
}

/** From → To with the road between them, distance on the road. */
export function EwbRoute({ from, to, middle }: { from: ReactNode; to: ReactNode; middle: ReactNode }) {
  return (
    <div className="grid items-center gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(140px,1.2fr)_minmax(0,1fr)]">
      <div className="min-w-0">{from}</div>
      <div className="flex flex-col items-center gap-1">
        <div className="relative h-6 w-full">
          <div className="absolute inset-x-2 top-1/2 h-0.5 -translate-y-1/2 bg-[repeating-linear-gradient(90deg,var(--stroke-sub-300)_0_8px,transparent_8px_14px)]" />
          <span className="absolute left-0 top-1/2 size-3 -translate-y-1/2 rounded-full bg-primary-base ring-4 ring-primary-alpha-10" />
          <span className="absolute right-0 top-1/2 size-3 -translate-y-1/2 rounded-full bg-success-base ring-4 ring-success-lighter" />
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-bg-white-0 p-1 ring-1 ring-stroke-soft-200">
            <RiTruckLine className="size-4 text-primary-base" />
          </span>
        </div>
        <div className="text-paragraph-xs text-text-sub-600">{middle}</div>
      </div>
      <div className="min-w-0 sm:text-right">{to}</div>
    </div>
  )
}

/** How much of a time window is used: a bar from start to end with the time left. */
export function TimeBar({ label, start, end, closed }: { label: string; start?: string | null; end?: string | null; closed: string }) {
  const s = start ? new Date(start).getTime() : NaN
  const e = end ? new Date(end).getTime() : NaN
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null
  const used = Math.min(100, Math.max(0, ((now - s) / (e - s)) * 100))
  const open = now < e
  const left = 100 - used
  const tone = !open ? 'bg-text-soft-400' : left < 15 ? 'bg-error-base' : left < 35 ? 'bg-warning-base' : 'bg-success-base'
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-paragraph-xs">
        <span className="text-label-xs text-text-strong-950">{label}</span>
        <span className={open ? 'text-text-sub-600' : 'text-text-soft-400'}>{open ? <>until {dateTime(end)} · <b className="font-medium text-text-strong-950">{fromNow(end)}</b></> : closed}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-bg-soft-200">
        <div className={cn('ewb-bar h-full rounded-full', tone)} style={{ width: `${open ? left : 0}%` }} />
      </div>
    </div>
  )
}

/** A button that carries its own deadline: the time left as a tag and a thin line that shrinks; greyed out once over.
 *  Without an end (e.g. no validity yet) it is a plain button. */
export function TimedButton({ label, icon: Icon, start, end, danger, overText, onClick }: {
  label: string; icon: RemixiconComponentType; start?: string | null; end?: number | null; danger?: boolean; overText: string; onClick: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  const s = start ? new Date(start).getTime() : NaN
  const timed = end != null && Number.isFinite(end)
  const left = timed ? end - now : 1
  const open = left > 0
  const share = timed && Number.isFinite(s) && end > s ? Math.min(100, Math.max(0, (left / (end - s)) * 100)) : 100
  const h = Math.floor(left / 3600_000)
  const m = Math.floor((left % 3600_000) / 60_000)
  const tone = danger
    ? { on: 'bg-bg-white-0 text-error-base ring-error-base hover:bg-error-lighter', tag: 'bg-error-lighter text-error-base', line: 'bg-error-base', track: 'bg-error-lighter' }
    : { on: 'bg-bg-white-0 text-text-sub-600 ring-stroke-soft-200 hover:bg-bg-weak-50 hover:text-text-strong-950', tag: 'bg-success-lighter text-success-base', line: 'bg-success-base', track: 'bg-success-lighter' }
  const until = timed ? dateTime(new Date(end).toISOString()) : ''
  return (
    <button type="button" disabled={!open} onClick={onClick} aria-label={label}
      title={!timed ? undefined : open ? `${label}: until ${until}` : `Closed at ${until}`}
      className={cn('relative inline-flex h-9 items-center gap-2 overflow-hidden rounded-lg px-3 text-label-sm shadow-regular-xs ring-1 ring-inset transition',
        open ? tone.on : 'cursor-not-allowed bg-bg-weak-50 text-text-disabled-300 shadow-none ring-stroke-soft-200')}>
      <Icon className="size-5 shrink-0" />
      {label}
      {timed && (
        <span className={cn('whitespace-nowrap rounded-md px-1.5 py-0.5 text-label-xs tabular-nums', open ? tone.tag : 'bg-bg-soft-200 text-text-disabled-300')}>
          {open ? `${h ? `${h} h ` : ''}${m} min left` : overText}
        </span>
      )}
      {timed && open && <span className={cn('absolute inset-x-0 bottom-0 h-0.5', tone.track)}><span className={cn('block h-full', tone.line)} style={{ width: `${share}%` }} /></span>}
    </button>
  )
}

/** Cancel: 24 hours from when it was made. */
export function CancelEwbButton({ made, onClick }: { made?: string | null; onClick: () => void }) {
  if (!made) return null
  return <TimedButton label="Cancel e-way bill" icon={RiCloseCircleLine} danger start={made} end={new Date(made).getTime() + 24 * 3600_000} overText="24 h over" onClick={onClick} />
}

/** Change vehicle: until the validity ends; with no validity yet (vehicle to come) it has no deadline. */
export function ChangeVehicleButton({ made, validUntil, onClick }: { made?: string | null; validUntil?: string | null; onClick: () => void }) {
  return <TimedButton label="Change vehicle" icon={RiRoadsterLine} start={made} end={validUntil ? new Date(validUntil).getTime() : null} overText="Expired" onClick={onClick} />
}
