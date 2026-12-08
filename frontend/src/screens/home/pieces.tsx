/**
 * Building blocks of the home screen: the rolling hero number and the small pictures inside the tiles.
 * Plain SVG and CSS, themed by the --dash-* variables in index.css; no chart or animation library.
 *
 * Every picture follows the same rules. One blue for the marks; red and amber only on a mark that is in trouble,
 * and always beside words. One tab stop per picture, read with the arrow keys; a tooltip on hover, focus and tap;
 * a hidden table for screen readers. Entrances run once, on the compositor, when the picture first comes into view.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { cn } from '../../components/ui'
import { useMounted, useReducedMotion } from '../../components/motion'
import { shortDate, tipDate } from './story'
import type { FlaggedCustomer } from './types'

const vars = (v: Record<string, string | number>) => v as CSSProperties

/* -------------------------------------------------------------------- hooks */

export function useWidth<T extends HTMLElement>(initial = 320) {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(initial)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth || initial)
    const ro = new ResizeObserver(([e]) => e && setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [initial])
  return { ref, width }
}

/** True from the moment the element first shows on screen; never goes back, so an entrance plays once. */
export function useSeen(ref: RefObject<Element | null>) {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true)
      return
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true)
        io.disconnect()
      }
    }, { threshold: 0.15 })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, seen])
  return seen
}

/** Which mark of a picture is being read, moved by the pointer or the arrow keys. */
function useActive(count: number) {
  const [active, setActive] = useState<number | null>(null)
  const onKeyDown = (e: KeyboardEvent) => {
    if (!count) return
    let next: number | null = null
    if (e.key === 'ArrowLeft') next = Math.max((active ?? count) - 1, 0)
    else if (e.key === 'ArrowRight') next = active === null ? count - 1 : Math.min(active + 1, count - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = count - 1
    else if (e.key === 'Escape') return setActive(null)
    if (next !== null) {
      e.preventDefault()
      setActive(next)
    }
  }
  return { active, setActive, onKeyDown }
}

function Tip({ x, y, edge = 'center', children }: { x: number; y: number; edge?: 'left' | 'center' | 'right'; children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute z-10 -translate-y-full whitespace-nowrap rounded-lg bg-bg-strong-950 px-2.5 py-1.5 text-paragraph-sm text-text-white-0 shadow-regular-md',
        edge === 'center' && '-translate-x-1/2',
        edge === 'right' && '-translate-x-full',
      )}
      style={{ left: x, top: y }}
    >
      {children}
    </div>
  )
}

const edgeOf = (i: number, n: number) => (i < n * 0.2 ? 'left' : i > n * 0.8 ? 'right' : 'center')

/* ------------------------------------------------------------ rolling number */

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']

/**
 * The one number on the page that rolls into place: each digit is a strip of 0-9 sliding to its value.
 * On a refresh only the digits that changed move. Screen readers get the plain text.
 */
export function RollingNumber({ text, className }: { text: string; className?: string }) {
  // With reduced motion the digits are in place from the first paint; otherwise they roll up from zero once.
  const reduced = useReducedMotion()
  const mounted = useMounted() || reduced
  const chars = [...text]
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="dash-odo">
        {chars.map((ch, i) => {
          const place = chars.length - i // keyed from the right, so a digit keeps its strip when the number grows
          if (ch < '0' || ch > '9') return <span key={place} className={ch === '₹' ? 'dash-odo-sign' : undefined}>{ch}</span>
          return (
            <span key={place} className="dash-odo-col">
              <span style={vars({ '--d': mounted ? Number(ch) : 0, '--i': i })}>
                {DIGITS.map((d) => <span key={d}>{d}</span>)}
              </span>
            </span>
          )
        })}
      </span>
    </span>
  )
}

/* -------------------------------------------------------------- balance line */

export interface LinePoint {
  date: string
  value: number
}

/**
 * A single line of closing balances with a soft fade under it. It has no axis on purpose: the sentence beside it
 * gives the change in rupees, and the line only shows the shape. Straight segments, so no value is invented.
 */
export function BalanceLine({ points, format, caption, height = 88, className }: { points: LinePoint[]; format: (n: number) => string; caption: string; height?: number; className?: string }) {
  const { ref, width } = useWidth<HTMLDivElement>(320)
  const seen = useSeen(ref)
  const { active, setActive, onKeyDown } = useActive(points.length)
  const n = points.length
  const padX = 6
  const top = 12
  const bottom = 10
  const values = points.map((p) => p.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  // The scale never spans less than a tenth of the balance, so a change of one percent draws as a ripple and not as
  // a cliff. Room is left under the lowest point, so an ordinary dip never looks like the money ran out.
  const span = Math.max(max - min, Math.max(Math.abs(max), Math.abs(min)) * 0.1, 1)
  const lo = min - span * 0.6
  const hi = max + span * 0.1
  const x = (i: number) => padX + (n > 1 ? (i * (width - padX * 2)) / (n - 1) : 0)
  const y = (v: number) => top + ((hi - v) / (hi - lo)) * (height - top - bottom)
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')
  const area = n > 1 ? `${line} L${x(n - 1).toFixed(1)},${height} L${x(0).toFixed(1)},${height} Z` : ''
  const gradient = `bal-${caption.length}-${n}`
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setActive(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - padX) / Math.max(r.width - padX * 2, 1)) * (n - 1)))))
  }
  if (n < 2) return null
  const at = active !== null ? points[active] : undefined
  return (
    <div className={className}>
      <div
        ref={ref} tabIndex={0} role="group" aria-label={`${caption}. Use the arrow keys to read each day.`}
        className={cn('dash-focus relative w-full rounded-lg', seen && 'is-seen')}
        onKeyDown={onKeyDown} onPointerMove={pick} onPointerDown={pick} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive(null) }} onBlur={() => setActive(null)}
      >
        <svg width={width} height={height} className="block overflow-visible" aria-hidden="true">
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--dash-mark)" stopOpacity="0.3" />
              <stop offset="0.85" stopColor="var(--dash-mark)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={area} fill={`url(#${gradient})`} className="dash-wipe" />
          <path d={line} pathLength={1} fill="none" stroke="var(--dash-mark)" strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" className="dash-draw" />
          {at && active !== null && <line x1={x(active)} x2={x(active)} y1={4} y2={height} stroke="var(--dash-mark)" strokeOpacity="0.45" strokeWidth="1" />}
          <circle cx={x(active ?? n - 1)} cy={y((at ?? points[n - 1]!).value)} r="4.5" fill="var(--dash-mark)" stroke="var(--dash-ink-b)" strokeWidth="2"
            className="dash-appear" style={vars({ '--delay': '950ms' })} />
        </svg>
        {at && active !== null && <Tip x={x(active)} y={y(at.value) - 12} edge={edgeOf(active, n)}><span className="font-medium">{tipDate(at.date)}</span> · <span className="tabular-nums">{format(at.value)}</span></Tip>}
        <span className="sr-only" aria-live="polite">{at ? `${tipDate(at.date)}: ${format(at.value)}` : ''}</span>
      </div>
      <div className="mt-1 flex justify-between text-paragraph-sm text-text-sub-600" aria-hidden="true">
        <span>{shortDate(points[0]!.date)}</span>
        <span>Today</span>
      </div>
      {/* A table ignores a fixed height, so the hidden copy sits in a box that can clip it. */}
      <div className="sr-only">
        <table>
          <caption>{caption}</caption>
          <tbody>{points.map((p) => <tr key={p.date}><th scope="row">{tipDate(p.date)}</th><td>{format(p.value)}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ day bars */

export interface BarDay {
  date: string
  value: number
  /** A few words after the value in the tooltip, e.g. "3 bills". */
  note?: string
}

/**
 * One slim bar per day, ending today. Days before `splitIso` (the first of this month) are drawn in the soft step,
 * this month's in the main step and today in the strong one, so the heading "this month" matches the picture.
 */
export function DayBars({ days, todayIso, splitIso, format, caption, height = 84, className, hoverTarget }: {
  days: BarDay[]; todayIso: string; splitIso?: string; format: (n: number) => string; caption: string; height?: number; className?: string; hoverTarget?: boolean
}) {
  const { ref, width } = useWidth<HTMLDivElement>(260)
  const seen = useSeen(ref)
  const { active, setActive, onKeyDown } = useActive(days.length)
  const n = days.length
  const slot = width / Math.max(n, 1)
  const barW = Math.max(Math.min(slot * 0.64, 16), 2)
  const max = Math.max(...days.map((d) => d.value), 0)
  const tall = (v: number) => (max > 0 && v > 0 ? Math.max((v / max) * (height - 2), 3) : 0)
  const split = splitIso ? days.findIndex((d) => d.date >= splitIso) : -1
  const bar = (i: number, h: number) => {
    const left = i * slot + (slot - barW) / 2
    const r = Math.min(3, barW / 2, h)
    return `M${left},${height} V${height - h + r} Q${left},${height - h} ${left + r},${height - h} H${left + barW - r} Q${left + barW},${height - h} ${left + barW},${height - h + r} V${height} Z`
  }
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setActive(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / Math.max(r.width, 1)) * n))))
  }
  const at = active !== null ? days[active] : undefined
  const splitX = split > 0 ? split * slot : -1
  // The dotted line marks the first of this month whenever the picture reaches back into last month. Its date sits
  // to the right of the line when "Today" leaves room, else to the left, else it is left out and the line stays.
  const showSplit = splitX > 0
  const splitSide = !showSplit ? null : splitX < width - 96 ? 'right' : splitX >= 96 && splitX <= width - 44 ? 'left' : null
  const showFirst = n > 0 && (splitSide !== 'right' || splitX > 72)
  const last = days[n - 1]
  if (!n) return null
  return (
    <div className={className}>
      <div
        ref={ref} tabIndex={0} role="group" aria-label={`${caption}. Use the arrow keys to read each day.`} data-chart-hover={hoverTarget ? '' : undefined}
        className={cn('dash-focus relative w-full rounded-lg', seen && 'is-seen')}
        onKeyDown={onKeyDown} onPointerMove={pick} onPointerDown={pick} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive(null) }} onBlur={() => setActive(null)}
      >
        <svg width={width} height={height} className="block overflow-visible" aria-hidden="true">
          {/* the picked day stands on a soft column; the other bars keep their full colour */}
          {active !== null && <rect x={active * slot} y={0} width={slot} height={height} rx={2} fill="var(--dash-track)" />}
          {showSplit && <line x1={splitX} x2={splitX} y1={0} y2={height} stroke="var(--dash-zone)" strokeWidth="1" strokeDasharray="2 3" />}
          {days.map((d, i) => {
            const h = tall(d.value)
            const fill = d.date === todayIso ? 'var(--dash-mark-strong)' : split > 0 && i < split ? 'var(--dash-mark-soft)' : 'var(--dash-mark)'
            return (
              <g key={d.date}>
                {h > 0
                  ? <path d={bar(i, h)} fill={fill} className="dash-bar" style={vars({ '--i': i })} />
                  : <rect x={i * slot + (slot - barW) / 2} y={height - 2} width={barW} height={2} rx={1} fill="var(--dash-track)" />}
              </g>
            )
          })}
        </svg>
        {at && active !== null && (
          <Tip x={active * slot + slot / 2} y={height - tall(at.value) - 8} edge={edgeOf(active, n)}>
            <span className="font-medium">{tipDate(at.date)}</span> · <span className="tabular-nums">{format(at.value)}</span>{at.note ? ` · ${at.note}` : ''}
          </Tip>
        )}
        <span className="sr-only" aria-live="polite">{at ? `${tipDate(at.date)}: ${format(at.value)}${at.note ? `, ${at.note}` : ''}` : ''}</span>
      </div>
      <div className="relative mt-1.5 h-5 text-paragraph-sm text-text-sub-600" aria-hidden="true">
        {showFirst && <span className="absolute left-0">{shortDate(days[0]!.date)}</span>}
        {splitSide === 'right' && <span className="absolute whitespace-nowrap" style={{ left: splitX + 4 }}>{shortDate(days[split]!.date)}</span>}
        {splitSide === 'left' && <span className="absolute whitespace-nowrap" style={{ right: width - splitX + 4 }}>{shortDate(days[split]!.date)}</span>}
        <span className="absolute right-0">{last && last.date === todayIso ? 'Today' : last ? shortDate(last.date) : ''}</span>
      </div>
      <div className="sr-only">
        <table>
          <caption>{caption}</caption>
          <tbody>{days.map((d) => <tr key={d.date}><th scope="row">{tipDate(d.date)}</th><td>{format(d.value)}{d.note ? `, ${d.note}` : ''}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ day line */

/**
 * The day line: how long customers' parts have been here, against the day limit. Calm challans are one soft bar;
 * only a customer whose oldest challan is close to the limit, or past it, gets a dot of its own. The zone before the
 * limit and the stretch after it stay neutral: colour is on the dots, so red shows only when something is really over.
 */
export function DayLine({ calm, calmText, calmShort, flagged, limit, warn, describe, caption }: {
  calm: { newest_days: number; oldest_days: number } | null
  calmText: string | null
  /** A shorter label for the calm bar, used when the full one would run into a day count. */
  calmShort?: string | null
  flagged: FlaggedCustomer[]
  limit: number
  warn: number
  describe: (f: FlaggedCustomer) => string
  caption: string
}) {
  const { ref, width } = useWidth<HTMLDivElement>(640)
  const seen = useSeen(ref)
  const dots = [...flagged].sort((a, b) => a.days - b.days)
  const { active, setActive, onKeyDown } = useActive(dots.length)
  const end = Math.round(limit * 1.18)
  const pos = (d: number) => (Math.min(Math.max(d, 0), end - 2) / end) * 100
  const px = (d: number) => (pos(d) / 100) * width
  // Day counts above the dots, as many as fit without touching each other. They matter most, so on a narrow
  // screen the calm label gives way: first to its short form, then altogether.
  // The oldest challan matters most, so labels are handed out from the right end.
  let nextLeft = Infinity
  const labels: ({ left: number; text: string } | null)[] = dots.map(() => null)
  for (let i = dots.length - 1; i >= 0; i--) {
    const text = `${dots[i]!.days} days`
    const w = text.length * 7.6 + 4
    const left = Math.max(Math.min(px(dots[i]!.days) - w / 2, width - w), 0)
    if (left + w > nextLeft - 8) continue
    nextLeft = left
    labels[i] = { left, text }
  }
  const firstLabel = labels.find((l) => l !== null)
  const room = (firstLabel ? firstLabel.left : width) - (calm ? px(calm.newest_days) : 0) - 12
  const calmShown = [calmText, calmShort].find((t) => t && t.length * 7.4 <= room) ?? null
  const at = active !== null ? dots[active] : undefined
  return (
    <div
      ref={ref} tabIndex={dots.length ? 0 : -1} role="group" aria-label={dots.length ? `${caption}. Use the arrow keys to read each customer.` : caption}
      className={cn('dash-focus relative w-full rounded-lg', seen && 'is-seen')}
      onKeyDown={onKeyDown} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive(null) }} onBlur={() => setActive(null)}
    >
      {/* while a dot is picked its tooltip says the days, so the labels step aside instead of showing through */}
      <div className="relative h-6 text-paragraph-sm text-text-sub-600" aria-hidden="true" style={{ visibility: at ? 'hidden' : undefined }}>
        {calm && calmShown && <span className="absolute whitespace-nowrap" style={{ left: `${pos(calm.newest_days)}%` }}>{calmShown}</span>}
        {dots.map((f, i) => labels[i] && (
          <span key={f.party} className="absolute whitespace-nowrap font-medium tabular-nums text-text-strong-950" style={{ left: labels[i].left }}>{labels[i].text}</span>
        ))}
      </div>
      <div className="relative mt-1 h-6" aria-hidden="true">
        <div className="absolute inset-x-0 top-1.5 h-3 rounded-full" style={{ background: 'var(--dash-track)' }} />
        {/* from the warning day to the limit: time to send the parts back */}
        <div className="absolute top-1.5 h-3" style={{ left: `${pos(warn)}%`, width: `${pos(limit) - pos(warn)}%`, background: 'var(--dash-zone)' }} />
        {/* past the limit: hatched, still neutral */}
        <div className="absolute right-0 top-1.5 h-3 rounded-r-full" style={{ left: `${pos(limit)}%`, background: 'repeating-linear-gradient(135deg, var(--dash-zone) 0 2px, transparent 2px 6px)' }} />
        {calm && (
          <div className="absolute top-1.5 h-3" style={{ left: `${pos(calm.newest_days)}%`, width: `max(${pos(calm.oldest_days) - pos(calm.newest_days)}%, 18px)` }}>
            <div className="dash-fill size-full rounded-full" style={{ background: 'var(--dash-mark)' }} />
          </div>
        )}
        <div className="absolute top-0 h-6 w-0.5 -translate-x-1/2 rounded-full bg-text-strong-950" style={{ left: `${pos(limit)}%` }} />
        {dots.map((f, i) => (
          <span key={f.party} className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${pos(f.days)}%` }}
            onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
            {/* `scale`, not `transform`: the reduced-motion rule clears transforms, and the picked dot must still stand out. */}
            <span className="dash-appear block size-[18px] rounded-full transition-[scale] duration-150"
              style={vars({ background: f.over ? 'var(--dash-over)' : 'var(--dash-warn)', boxShadow: '0 0 0 3px var(--dash-ring, var(--dash-paper))', scale: active === i ? '1.25' : '1', '--delay': `${700 + i * 120}ms` })} />
          </span>
        ))}
        {at && active !== null && (
          <Tip x={px(at.days)} y={-6} edge={pos(at.days) > 70 ? 'right' : pos(at.days) < 30 ? 'left' : 'center'}>
            <span className="font-medium">{at.name}</span> · {describe(at)}
          </Tip>
        )}
      </div>
      <div className="relative mt-1 h-5 text-paragraph-sm text-text-sub-600" aria-hidden="true">
        <span className="absolute left-0">Day 0</span>
        {width >= 520 && <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${pos(warn)}%` }}>Day {warn}</span>}
        <span className="absolute -translate-x-1/2 whitespace-nowrap font-medium text-text-strong-950" style={{ left: `${pos(limit)}%` }}>Day {limit}</span>
      </div>
      <span className="sr-only" aria-live="polite">{at ? `${at.name}: ${describe(at)}` : ''}</span>
      <p className="sr-only">{calmText ? `${calmText}. ` : ''}Warning from day {warn}. The limit is day {limit}.</p>
    </div>
  )
}

/* ---------------------------------------------------------------- small bars */

/** The month's target: one bar for what has been sent, and a tick for what was due by today. */
export function TargetBar({ donePct, duePct, dueLabel, label }: { donePct: number; duePct: number | null; dueLabel: string; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useSeen(ref)
  const done = Math.max(0, Math.min(donePct, 100))
  const due = duePct === null ? null : Math.max(0, Math.min(duePct, 100))
  return (
    <div ref={ref} role="img" aria-label={label} className={cn('relative', seen && 'is-seen')}>
      <div className="relative h-3 rounded-full" style={{ background: 'var(--dash-track)' }}>
        <div className="h-full" style={{ width: `${done}%` }}>
          <div className="dash-fill size-full rounded-full" style={{ background: 'var(--dash-mark)' }} />
        </div>
        {due !== null && (
          <div className="absolute -top-1.5 h-6 w-0.5 -translate-x-1/2" style={{ left: `${due}%` }}>
            <div className="dash-appear size-full rounded-full bg-text-strong-950" style={vars({ '--delay': '700ms' })} />
          </div>
        )}
      </div>
      <div className="relative mt-2 h-5 text-paragraph-sm text-text-sub-600">
        {due !== null && (
          <span className={cn('absolute whitespace-nowrap', due > 70 ? '-translate-x-full' : due >= 30 && '-translate-x-1/2')} style={{ left: `${due}%` }}>
            <span className="dash-appear block font-medium text-text-strong-950" style={vars({ '--delay': '700ms' })}>{dueLabel}</span>
          </span>
        )}
      </div>
    </div>
  )
}

/** A stock level against its minimum: the bar is what is left, the tick at the end is the minimum to keep. */
export function LevelBar({ pct }: { pct: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useSeen(ref)
  return (
    <div ref={ref} aria-hidden="true" className={cn('relative h-2 rounded-full', seen && 'is-seen')} style={{ background: 'var(--dash-track)' }}>
      {/* A sliver stays visible for a nearly empty drum, but nothing is drawn when nothing is left. */}
      <div className="h-full" style={{ width: pct <= 0 ? 0 : `${Math.max(2, Math.min(pct, 100))}%` }}>
        <div className="dash-fill size-full rounded-full" style={{ background: 'var(--dash-warn)' }} />
      </div>
      <div className="absolute -top-1 right-0 h-4 w-0.5 rounded-full bg-text-strong-950" />
    </div>
  )
}

/** One amount against the larger of the two (customers owe us, we owe suppliers), with the late part in amber at its end. */
export function OweBar({ value, late, max, delay = 0 }: { value: number; late: number; max: number; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useSeen(ref)
  const share = max > 0 ? Math.max(Math.min(value / max, 1), 0) : 0
  const lateShare = value > 0 ? Math.max(Math.min(late / value, 1), 0) : 0
  return (
    <div ref={ref} aria-hidden="true" className={cn('h-2 rounded-full', seen && 'is-seen')}>
      <div className="h-full" style={{ width: `${Math.max(share * 100, value > 0 ? 2 : 0)}%` }}>
        <div className="dash-fill flex size-full gap-0.5 overflow-hidden rounded-full" style={vars({ '--delay': `${delay}ms` })}>
          <div className="h-full min-w-0" style={{ flex: `${1 - lateShare} 1 0`, background: 'var(--dash-mark)' }} />
          {lateShare > 0 && <div className="h-full" style={{ flex: `${lateShare} 0 4px`, background: 'var(--dash-late)' }} />}
        </div>
      </div>
    </div>
  )
}
