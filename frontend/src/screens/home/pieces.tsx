/**
 * Building blocks of the home screen: the small pictures inside the cards. Plain SVG and CSS, themed by the
 * --dash-* variables in index.css; no chart or animation library.
 *
 * Every picture follows the same rules. One quiet colour for marks; red and amber only on a mark that is in
 * trouble, and always beside words. A tooltip or a label tells the figure behind each mark, and a screen reader gets
 * the same in words. Entrances run once, when the picture first comes into view.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { cn } from '../../components/ui'
import { shortDate, tipDate } from './story'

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

/* --------------------------------------------------------------------- meters */

export interface MeterPart {
  value: number
  color: string
}

/**
 * The one bar of the home screen: a thin track with one or more parts filled, each in its own colour. A part with
 * nothing in it takes no room; a small one keeps a visible sliver. `tick` (0-100) marks a point on the track, e.g. the
 * share of the target that was due by today. The bar is a picture only: the words beside it say the same.
 */
export function Meter({ parts, total, tick, className }: { parts: MeterPart[]; total: number; tick?: number | null; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useSeen(ref)
  const shown = parts.filter((x) => x.value > 0)
  const at = tick === null || tick === undefined ? null : Math.max(0, Math.min(tick, 100))
  return (
    <div ref={ref} aria-hidden="true" className={cn('dash-meter', seen && 'is-seen', className)}>
      <div className="dash-meter-track">
        {total > 0 && shown.map((x, i) => (
          <span key={i} className="dash-fill" style={{ width: `${Math.max(1.5, Math.min((x.value / total) * 100, 100))}%`, background: x.color, ...vars({ '--delay': `${i * 80}ms` }) }} />
        ))}
      </div>
      {at !== null && <span className="dash-meter-tick" style={{ left: `${at}%` }} />}
    </div>
  )
}
