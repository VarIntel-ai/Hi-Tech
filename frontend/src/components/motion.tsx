/**
 * Small motion toolkit for the home screen: staggered reveals, a first-frame flag and the loading skeleton.
 * No dependencies; everything respects the user's reduced-motion setting (see the home screen block in index.css).
 */
import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { cn } from '../alignui/utils/cn'

/* --------------------------------------------------------------- reduced motion */

const REDUCED = '(prefers-reduced-motion: reduce)'

export function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia(REDUCED).matches)
  useEffect(() => {
    const mq = window.matchMedia(REDUCED)
    const onChange = () => setReduced(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return reduced
}

/* ----------------------------------------------------------------------- reveal */

interface RevealProps {
  children: ReactNode
  /** Stagger index; each step adds 60 ms. */
  index?: number
  className?: string
  as?: 'div' | 'section' | 'li' | 'article'
  style?: CSSProperties
}

/** Fades and rises content into place on mount, staggered by `index`. */
export function Reveal({ children, index = 0, className, as: As = 'div', style }: RevealProps) {
  return (
    <As className={cn('dash-rise', className)} style={{ ...style, ['--delay' as string]: `${Math.min(index, 14) * 60}ms` }}>
      {children}
    </As>
  )
}

/* ------------------------------------------------------------------ mounted flag */

/** False on the first paint, true one frame later. Lets widths/heights transition in from zero. */
export function useMounted() {
  const [mounted, setMounted] = useState(false)
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true))
    return () => cancelAnimationFrame(id)
  }, [])
  return mounted
}

/* --------------------------------------------------------------------- skeleton */

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('dash-shimmer rounded-lg bg-bg-soft-200', className)} />
}
