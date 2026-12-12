import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cn } from '../alignui/utils/cn'

/**
 * One line of text cut with "…". When its row is pointed at or picked with the arrow keys
 * (hover, aria-selected, data-highlighted), a long text slides left to show its end, then back.
 * The slide distance is measured here; the motion is CSS (.slide-text in index.css).
 */
export function SlideText({ children, className }: { children: ReactNode; className?: string }) {
  const outer = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const o = outer.current
    if (!o) return
    const measure = () => {
      const over = Math.ceil(o.scrollWidth - o.clientWidth)
      o.style.setProperty('--slide', over > 2 ? `-${over + 4}px` : '0px')
      o.style.setProperty('--slide-time', `${Math.min(8, Math.max(2.5, over / 40 + 2))}s`)
      o.toggleAttribute('data-long', over > 2)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(o)
    return () => ro.disconnect()
  }, [children])

  return (
    <span ref={outer} className={cn('slide-text', className)}>
      <span className="slide-text-in">{children}</span>
    </span>
  )
}
