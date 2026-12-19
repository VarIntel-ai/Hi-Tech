/**
 * Home on a phone (below 768px; tablets and computers keep the landing page). Built for a thumb and a
 * small screen, top to bottom:
 *   greeting and one line on how the day stands · search · New bill / New order ·
 *   key figures as cards you swipe sideways · Needs attention · modules as big tiles.
 * A module tile opens a sheet from the bottom with all its screens, so nobody has to hunt through the
 * slide-in menu on a small phone.
 *
 * Same data as the figures dashboard (GET /home/, shared cache) and the same wording rules (story.ts):
 * plain words, nothing under 14px, red only for what is already wrong, amber for soon.
 */
import { RiAddLine, RiArrowRightSLine, RiCheckboxCircleFill, RiDashboard3Line, RiShoppingCart2Line } from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { Skeleton } from '../../components/motion'
import { Sheet } from '../../components/Sheet'
import { useModules } from '../../components/Shell'
import { ButtonLink, cn, ErrorBanner } from '../../components/ui'
import { today as localToday } from '../../format'
import { isNativeApp } from '../../platform/server'
import { AttentionRow, TONE_ICON } from './Dashboard'
import { productionIdle, salesIdle } from './quiet'
import { useMayOpen, useShowAll } from './shared'
import {
  attentionTally, greeting, headline, longDate, monthName, num, plural, rupees, salesChange, salesTarget, shortRupees, TARGET_WORDS, targetPct, unitWord, whole,
} from './story'
import type { AttentionItem, HomeData } from './types'

type Module = ReturnType<typeof useModules>[number]

export function PhoneHome() {
  const { user, can } = useSession()
  const home = useQuery({
    queryKey: ['/home', ''],
    queryFn: () => api<HomeData>('/home/'),
    refetchInterval: 60_000,
  })
  const d = home.data
  const login = user?.username?.trim() ?? ''
  const name = user?.first_name?.trim() || (login ? login.charAt(0).toUpperCase() + login.slice(1) : '')
  const live = d?.attention.filter((i) => i.count > 0) ?? []

  return (
    <div className="ph-home" data-home-ready={d ? '' : undefined}>
      <header>
        <p className="text-paragraph-sm text-text-sub-600">{longDate(d?.today ?? localToday())}</p>
        <h1 className="ph-title">{greeting(new Date().getHours())}{name ? `, ${name}` : ''}</h1>
        {d && <DayLine d={d} />}
      </header>

      {isNativeApp() && <DashboardCard d={d} />}

      {/* Search is in the header (and "Search" in the bottom bar), as on every screen. */}
      {(can('sales.add_salesinvoice') || can('sales.add_customerorder')) && (
        <div className="ph-actions mt-4">
          {can('sales.add_salesinvoice') && <ButtonLink tone="primary" size="medium" to="/sales/invoices/new" icon={RiAddLine}>New bill</ButtonLink>}
          {can('sales.add_customerorder') && <ButtonLink size="medium" to="/sales/orders/new" icon={RiShoppingCart2Line}>New order</ButtonLink>}
        </div>
      )}

      {!d && home.error ? <div className="mt-6"><ErrorBanner error={home.error} /></div> : null}
      {!d && !home.error && (
        <div className="mt-6 flex flex-col gap-3" aria-busy="true" aria-label="Loading the home screen">
          <Skeleton className="h-[112px] rounded-2xl" />
          <Skeleton className="h-[180px] rounded-2xl" />
        </div>
      )}

      {d && <Figures d={d} />}

      {live.length > 0 && <Attention items={live} />}

      <Modules />
    </div>
  )
}

/** In the app: opens the welcome dashboard again, with this month's sales on the card as a taste of it. */
function DashboardCard({ d }: { d?: HomeData }) {
  const month = d?.sales ? num(d.sales.month.value) : 0
  return (
    <Link to="/welcome" className="ph-dash-card mt-4">
      <span className="ph-dash-icon" aria-hidden="true"><RiDashboard3Line className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-label-md">Dashboard</span>
        <span className="block text-paragraph-sm opacity-75">
          {month > 0 ? `Sales this month: ${shortRupees(month)}` : 'Sales, money, plant and what needs attention'}
        </span>
      </span>
      <RiArrowRightSLine className="size-5 shrink-0 opacity-75" aria-hidden="true" />
    </Link>
  )
}

/** What to do now, most pressing first: the first five rows, and a button for the rest. */
function Attention({ items }: { items: AttentionItem[] }) {
  const list = useShowAll(items, 5)
  return (
    <section className="mt-7" aria-labelledby="ph-attention">
      <h2 id="ph-attention" className="ph-h2">Needs attention <span className="ph-count">{whole(items.length)}</span></h2>
      <div className="ph-card">
        <ul id={list.id} className="ph-attention">
          {list.shown.map((item) => <AttentionRow key={item.key} item={item} />)}
        </ul>
        {list.toggle && <div className="ph-toggle">{list.toggle}</div>}
      </div>
    </section>
  )
}

/** How the day stands, in one short line (same sentence as the dashboard's headline). */
function DayLine({ d }: { d: HomeData }) {
  const live = d.attention.filter((i) => i.count > 0)
  const first = attentionTally(d.attention)[0]
  const Icon = first ? TONE_ICON[first.tone].icon : RiCheckboxCircleFill
  if (!live.length) return null
  return (
    <p className="mt-1 flex items-start gap-2 text-paragraph-md text-text-strong-950">
      <Icon className="mt-0.5 size-5 shrink-0" style={{ color: first ? TONE_ICON[first.tone].color : 'var(--success-base)' }} aria-hidden="true" />
      <span>{headline(d.attention)}</span>
    </p>
  )
}

interface Figure {
  key: string
  label: string
  value: string
  /** Full amount, read out and shown on long press. */
  full?: string
  note?: string
  tone?: 'good' | 'warn' | 'over'
  to?: string
}

/** The day's key numbers, one card each, in a row you swipe sideways. Only those the user may see and that have something to say. */
function Figures({ d }: { d: HomeData }) {
  const may = useMayOpen()
  const cards: Figure[] = []
  // A section with nothing to say gets no card (no rows of zeros), as on the dashboard.
  const s = d.sales && !salesIdle(d.sales) ? d.sales : undefined
  if (s) {
    const month = num(s.month.value)
    const change = salesChange(s)
    cards.push({ key: 'month', label: 'Sales this month', value: shortRupees(month), full: rupees(month), note: change?.text ?? plural(s.month.count, 'bill', 'bills'), to: '/reports/sales-register' })
    const target = salesTarget(s)
    if (target) {
      cards.push({
        key: 'target', label: `${monthName(Number(d.today.slice(5, 7)))} target`, value: targetPct(target),
        note: `${TARGET_WORDS[target.state]} · of ${shortRupees(target.target)}`, tone: target.state === 'behind' ? 'warn' : 'good',
      })
    }
    const today = num(s.today.value)
    if (today > 0 || s.today.count > 0) cards.push({ key: 'today', label: "Today's sales", value: shortRupees(today), full: rupees(today), note: plural(s.today.count, 'bill', 'bills'), to: '/sales/invoices' })
  }
  const late = d.finance?.due?.late
  if (late && num(late.total) > 0) {
    cards.push({ key: 'late', label: 'Overdue from customers', value: shortRupees(num(late.total)), full: rupees(num(late.total)), note: plural(late.parties, 'customer', 'customers'), tone: 'over', to: '/reports/outstanding' })
  }
  const p = d.production && !productionIdle(d.production) ? d.production : undefined
  if (p) {
    const made = num(p.today.made)
    const unit = unitWord(p.unit, made)
    cards.push({ key: 'made', label: 'Processed today', value: `${whole(made)}${unit ? ` ${unit}` : ''}`, note: num(p.today.rejected) > 0 ? `Rejected: ${whole(num(p.today.rejected))}` : 'No rejection today', to: '/production/register' })
  }
  if (!cards.length) return null

  return (
    <section className="mt-7" aria-labelledby="ph-figures">
      <h2 id="ph-figures" className="ph-h2">Key figures</h2>
      <ul className="ph-figures" aria-label="Key figures, swipe for more">
        {cards.map((c) => {
          const body = (
            <>
              <span className="block text-paragraph-sm text-text-sub-600">{c.label}</span>
              <span className="ph-figure" title={c.full}>{c.value}</span>
              {c.note && (
                <span className={cn('block text-paragraph-sm', c.tone === 'over' ? 'text-error-base' : c.tone === 'warn' ? 'text-warning-base' : 'text-text-sub-600')}>{c.note}</span>
              )}
            </>
          )
          return (
            <li key={c.key} className="ph-figure-cell">
              {c.to && may(c.to) ? <Link to={c.to} className="ph-card ph-figure-card">{body}</Link> : <div className="ph-card ph-figure-card">{body}</div>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Every module the user may open, as big tiles. A tile opens a sheet with that module's screens. */
function Modules() {
  const modules = useModules()
  const [open, setOpen] = useState<Module | null>(null)
  if (!modules.length) return null
  return (
    <section className="mt-7" aria-labelledby="ph-modules">
      <h2 id="ph-modules" className="ph-h2">Modules</h2>
      <ul className="ph-modules">
        {modules.map((m) => {
          const count = m.sections.reduce((n, s) => n + s.items.length, 0)
          return (
            <li key={m.label}>
              <button type="button" className="ph-card ph-module" onClick={() => setOpen(m)}>
                <span className="ph-module-icon" aria-hidden="true"><m.icon className="size-5" /></span>
                <span className="block text-label-md text-text-strong-950">{m.label}</span>
                <span className="block text-paragraph-sm text-text-sub-600">{plural(count, 'screen', 'screens')}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <ModuleSheet module={open} onClose={() => setOpen(null)} />
    </section>
  )
}

/** One module's screens, grouped as in the menu, in a sheet from the bottom. */
function ModuleSheet({ module, onClose }: { module: Module | null; onClose: () => void }) {
  return (
    <Sheet open={Boolean(module)} onClose={onClose} title={module?.label} icon={module?.icon}>
      {module?.sections.map((s) => (
        <div key={s.label} className="mb-4">
          <h3 className="ph-sheet-section">{s.label}</h3>
          <ul className="ph-card overflow-hidden p-0">
            {s.items.map((i) => (
              <li key={i.code}>
                <Link to={i.path} onClick={onClose} className="ph-sheet-link">
                  <i.icon className="size-5 shrink-0 text-text-soft-400" aria-hidden="true" />
                  <span className="min-w-0 flex-1">{i.label}</span>
                  <RiArrowRightSLine className="size-5 shrink-0 text-text-soft-400" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </Sheet>
  )
}
