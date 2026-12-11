/** Small pieces shared by the app previews. All numbers in the previews are sample data. */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { cn } from '../../../components/ui'
import type { IconType } from '../apps'

const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Counts from 0 up to the value when the preview opens. */
export function useCountUp(value: number, ms = 900) {
  const [n, setN] = useState(() => (reduced() ? value : 0))
  useEffect(() => {
    if (reduced()) return
    let raf = 0
    const start = performance.now()
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms)
      setN(value * (1 - Math.pow(1 - p, 3)))
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value, ms])
  return n
}

/** A counter that goes up every `ms`, to drive the live parts of a preview. Stops when motion is reduced. */
export function useTicker(ms: number) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (reduced()) return
    const t = window.setInterval(() => setTick((x) => x + 1), ms)
    return () => window.clearInterval(t)
  }, [ms])
  return tick
}

export function Panel({ title, icon: Icon, action, children, className, bodyClassName, style }: {
  title?: ReactNode; icon?: IconType; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; style?: CSSProperties
}) {
  return (
    <section style={style} className={cn('pv-rise min-w-0 rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200', className)}>
      {title && (
        <div className="flex items-center gap-2 border-b border-stroke-soft-200 px-4 py-3">
          {Icon && <Icon className="size-4 text-text-soft-400" />}
          <h3 className="flex-1 truncate text-label-sm text-text-strong-950">{title}</h3>
          {action}
        </div>
      )}
      <div className={cn('p-4', bodyClassName)}>{children}</div>
    </section>
  )
}

export function Stat({ label, value, suffix, prefix, sub, icon: Icon, tone, decimals = 0, delay = 0 }: {
  label: string; value: number; suffix?: string; prefix?: string; sub?: ReactNode; icon: IconType; tone?: 'good' | 'warn' | 'bad'; decimals?: number; delay?: number
}) {
  const n = useCountUp(value)
  return (
    <div className="pv-rise rounded-2xl bg-bg-white-0 p-4 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200" style={{ '--delay': `${delay}ms` } as CSSProperties}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-paragraph-sm text-text-sub-600">{label}</span>
        <span className="pv-tint-icon flex size-8 items-center justify-center rounded-lg"><Icon className="size-4" /></span>
      </div>
      <div className="mt-2 text-title-h5 tabular-nums text-text-strong-950">
        {prefix}{n.toLocaleString('en-IN', { maximumFractionDigits: decimals, minimumFractionDigits: decimals })}{suffix}
      </div>
      {sub && (
        <div className={cn('mt-1 text-paragraph-xs', tone === 'good' ? 'text-success-base' : tone === 'warn' ? 'text-warning-base' : tone === 'bad' ? 'text-error-base' : 'text-text-sub-600')}>
          {sub}
        </div>
      )}
    </div>
  )
}

const AVATAR_TINTS = ['37 71 208', '16 150 120', '220 110 30', '124 82 220', '14 140 170', '205 60 110']

export function Avatar({ name, size = 32, ring }: { name: string; size?: number; ring?: boolean }) {
  const initials = name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()
  const tint = AVATAR_TINTS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_TINTS.length]
  return (
    <span className={cn('pv-avatar inline-flex shrink-0 items-center justify-center rounded-full font-medium', ring && 'pv-avatar-ring')}
      style={{ width: size, height: size, fontSize: size * 0.36, '--av': tint } as CSSProperties}>
      {initials}
    </span>
  )
}

/** A small coloured state pill with its word, so colour is never the only signal. */
export function Pill({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'info' | 'muted'; children: ReactNode }) {
  const cls = {
    good: 'bg-success-lighter text-success-base', warn: 'bg-warning-lighter text-warning-base', bad: 'bg-error-lighter text-error-base',
    info: 'bg-information-lighter text-information-base', muted: 'bg-bg-weak-50 text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200',
  }[tone]
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-label-xs', cls)}>{children}</span>
}
