/**
 * The few parts every section of the home screen is built from, so the whole page keeps one voice:
 * a Section (a real heading on the page, with one link to the full list), a Block inside a card (a small heading
 * and its content), a Stat (a name, a figure, one line under it), a Status (an icon beside words) and a list that
 * shows its first rows and opens on request.
 */
import { RiAlertFill, RiArrowDownSLine, RiArrowRightSLine, RiArrowUpSLine, RiCheckboxCircleFill, RiTimeFill } from '@remixicon/react'
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useSession } from '../../auth/session'
import { cn } from '../../components/ui'
import { MENU } from '../../menu'

const PERM_BY_PATH = new Map(MENU.flatMap((g) => g.items).flatMap((i) => (i.perm ? [[i.path, i.perm] as const] : [])))

/** Whether the user may open a screen, by the permission the menu asks for it. The home screen never links to a screen that would refuse them. */
export function useMayOpen() {
  const { can } = useSession()
  return (to: string) => {
    const perm = PERM_BY_PATH.get(to.split('?')[0] ?? to)
    return !perm || can(perm)
  }
}

/** Stands in for a link when the user may not open the screen behind it. */
export const PlainRow = ({ children, className, title }: { children: ReactNode; className?: string; title?: string; to?: string }) => (
  <div className={className} title={title}>{children}</div>
)

/** "All sales ›": the one quiet link of a section or a block. Left out when the user may not open the screen. */
export function MoreLink({ to, children }: { to: string; children: ReactNode }) {
  const may = useMayOpen()
  if (!may(to)) return null
  return (
    <Link to={to} className="dash-link dash-focus group">
      {children}
      <RiArrowRightSLine className="size-[18px] transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
    </Link>
  )
}

/** One part of the page: its name as a real heading on the page itself, then its card. */
export function Section({ title, note, to, link = 'View all', children, className }: {
  title: string; note?: ReactNode; to?: string; link?: string; children: ReactNode; className?: string
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className={cn('flex min-w-0 flex-col', className)}>
      <header className="dash-section-head">
        <h2 id={id} className="dash-h2">{title}{note !== undefined && <span className="dash-h2-note">{note}</span>}</h2>
        {to && <MoreLink to={to}>{link}</MoreLink>}
      </header>
      {children}
    </section>
  )
}

/** A group inside a card: a small heading, maybe its own link, and what belongs under it. */
export function Block({ title, to, link, children, className }: { title: string; to?: string; link?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h3 className="dash-h3">{title}</h3>
        {to && link && <MoreLink to={to}>{link}</MoreLink>}
      </div>
      <div className="mt-3">{children}</div>
    </div>
  )
}

/** A name, its figure and at most one quiet line under it. */
export function Stat({ label, value, title, children }: { label: string; value: string; title?: string; children?: ReactNode }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="text-paragraph-sm text-text-sub-600">{label}</dt>
      <dd className="m-0">
        <span className="dash-stat block truncate">{value}</span>
        {children && <span className="mt-0.5 block text-paragraph-sm text-text-sub-600">{children}</span>}
      </dd>
    </div>
  )
}

/** A status in words with its icon. The words stay in the text colour; only the icon carries the colour. */
export function Status({ kind, children, className }: { kind: 'over' | 'warn' | 'good'; children: ReactNode; className?: string }) {
  const Icon = kind === 'good' ? RiCheckboxCircleFill : kind === 'over' ? RiAlertFill : RiTimeFill
  const color = kind === 'good' ? 'var(--success-base)' : kind === 'over' ? 'var(--dash-over)' : 'var(--dash-warn)'
  return (
    <span className={cn('inline-flex items-start gap-1.5', className)}>
      <Icon className="mt-0.5 size-4 shrink-0" style={{ color }} aria-hidden="true" />
      <span>{children}</span>
    </span>
  )
}

export const Sub = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn('text-paragraph-sm text-text-sub-600', className)}>{children}</p>
)

/**
 * A list that shows its first rows; one button opens the rest and closes them again. `shown` are the rows to draw,
 * `id` goes on the list, and `toggle` (nothing when the list is short) goes under it.
 */
export function useShowAll<T>(rows: T[], limit: number) {
  const [all, setAll] = useState(false)
  const id = useId()
  const long = rows.length > limit
  const Arrow = all ? RiArrowUpSLine : RiArrowDownSLine
  const toggle = long ? (
    <button type="button" className="dash-toggle dash-focus" aria-expanded={all} aria-controls={id} onClick={() => setAll((v) => !v)}>
      {all ? 'Show fewer' : `Show all ${rows.length}`}
      <Arrow className="size-[18px]" aria-hidden="true" />
    </button>
  ) : null
  return { shown: all || !long ? rows : rows.slice(0, limit), id, toggle }
}
