/**
 * Home screen. One request (GET /home/) brings every section the user may see.
 *
 * A flat board of cards, read top to bottom in order of importance: a row of key figures (each with its small
 * picture); the month's sales by day beside "Needs attention"; Finance; customers' stock with us beside challan age
 * and today in the plant; then what to keep an eye on (low stock, rejection, customers who stopped ordering). Pictures carry the figures and words stay short: an amount is written the short way (₹46.1 lakh)
 * with the full figure in its tooltip.
 *
 * Rules for this screen: one idea per card; plain words (story.ts writes every sentence); nothing smaller than 14px;
 * each card has its own colour for its marks, and red and amber are kept for trouble and always beside words; no
 * tabs, switches or filters. Entrances play once when a card first shows and never again on the minute's refresh.
 */
import {
  RiAddLine, RiAlertFill, RiArrowDownLine, RiArrowRightSLine, RiArrowUpLine, RiBox3Line, RiCheckboxCircleFill, RiFocus2Line, RiHammerLine,
  RiInformationLine, RiLineChartLine, RiRecordCircleLine, RiRefreshLine, RiShoppingCart2Line, RiTimeFill,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState, type ComponentType, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError } from '../../api/client'
import type { Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { Reveal, Skeleton } from '../../components/motion'
import { Lookup } from '../../components/Lookup'
import { Button, ButtonLink, cn, ErrorBanner, Field, Modal, Notice, TextInput } from '../../components/ui'
import { today as localToday } from '../../format'
import { MENU } from '../../menu'
import { DayBars, HBar, LevelBar, Ring } from './pieces'
import { GlobalSearch } from './search'
import {
  amountOf, attentionSentence, attentionTally, customerStockAge, customerStockQty, greeting, lastOrder, longDate, monthName, num, onDay, partsCount, plural,
  quietLine, rupees, salesChange, shortDate, tipDate, salesCompare, salesTarget, salesToday, shortName, shortRupees, stockLine, stockQty, stop, TARGET_WORDS, targetBasis,
  targetPace, targetPct, toneWord, unitWord, whole,
} from './story'
import type { AttentionItem, CustomersSection, CustomerStock, FinanceSection, HomeData, JobWorkSection, LowStockRow, ProductionSection, SalesSection, StockSection, Tone } from './types'

/* ---------------------------------------------------------------------- screen */

/** Lets the card under the mouse light up where the pointer is (the glow itself is CSS). */
function followPointer(e: ReactPointerEvent) {
  const card = (e.target as HTMLElement).closest?.('.dash-card') as HTMLElement | null
  if (!card) return
  const r = card.getBoundingClientRect()
  card.style.setProperty('--mx', `${e.clientX - r.left}px`)
  card.style.setProperty('--my', `${e.clientY - r.top}px`)
}

export function Dashboard() {
  const { user, can } = useSession()
  const home = useQuery({ queryKey: ['/home'], queryFn: () => api<HomeData>('/home/'), refetchInterval: 60_000, refetchOnWindowFocus: true })
  const d = home.data
  // The person's first name, or else their login name with a capital letter ("admin" becomes "Admin").
  const login = user?.username?.trim() ?? ''
  const name = user?.first_name?.trim() || (login ? login.charAt(0).toUpperCase() + login.slice(1) : '')
  return (
    <div className="dash-board mx-auto min-w-0 max-w-[1280px]" data-home-ready={d ? '' : undefined} onPointerMove={followPointer}>
      <div className="dash-aurora" aria-hidden="true" />
      <div className="relative z-20 flex flex-wrap items-center gap-x-3 gap-y-3">
        <p className="text-paragraph-sm text-text-sub-600">{longDate(d?.today ?? localToday())}</p>
        <UpdatedButton at={home.dataUpdatedAt} fetching={home.isFetching} failed={Boolean(home.error && d)} onRefresh={() => void home.refetch()} />
        {/* Search and the two buttons need about 460px. With less than that beside the date they take a row of their own. */}
        <div className="flex flex-[1_1_460px] flex-wrap items-center justify-end gap-2">
          <GlobalSearch className="min-w-[220px] flex-1 sm:max-w-[400px]" />
          <div className="flex gap-2">
            {can('sales.add_customerorder') && <ButtonLink to="/sales/orders/new" icon={RiShoppingCart2Line}>New order</ButtonLink>}
            {can('sales.add_salesinvoice') && <ButtonLink tone="primary" to="/sales/invoices/new" icon={RiAddLine}>New bill</ButtonLink>}
          </div>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3">
        <h1 className="text-title-h5 font-semibold tracking-tight text-text-strong-950">{greeting(new Date().getHours())}{name ? `, ${name}` : ''}</h1>
        {d && !(nothingShown(d) && !d.attention.some((i) => i.count > 0)) && <Tally items={d.attention} />}
      </div>

      <div className="mt-5">
        {/* With figures already on screen a failed refresh is only a quiet note beside the time; the banner is for a first load that failed. */}
        {!d && <ErrorBanner error={home.error} />}
        {!d && !home.error && <BoardSkeleton />}
        {d && <Board d={d} />}
      </div>
    </div>
  )
}

function UpdatedButton({ at, fetching, failed, onRefresh }: { at: number; fetching: boolean; failed: boolean; onRefresh: () => void }) {
  const time = at ? new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : ''
  // The icon turns only when the user asked for a refresh; the quiet refresh every minute moves nothing.
  const [asked, setAsked] = useState(false)
  useEffect(() => {
    if (!fetching) setAsked(false)
  }, [fetching])
  const refresh = () => {
    setAsked(true)
    onRefresh()
  }
  return (
    <button type="button" onClick={refresh} aria-label={!time ? 'Refresh now' : failed ? `Could not refresh. Showing figures from ${time}. Try again.` : `Updated at ${time}. Refresh now.`} title="Refreshes itself every minute. Click to refresh now."
      className="dash-focus group -my-1 flex items-center gap-1.5 rounded-lg px-2 py-1 text-paragraph-sm text-text-sub-600 transition-colors hover:bg-bg-soft-200">
      {failed || !time ? <span aria-hidden="true" className="text-text-disabled-300">·</span> : <span aria-hidden="true" className="dash-live" />}
      <span>{fetching && !time ? 'Loading…' : !time ? '' : failed ? `Could not refresh. Showing figures from ${time}` : `Updated ${time}`}</span>
      <RiRefreshLine className={cn('size-4 text-text-soft-400', asked && fetching && 'animate-spin')} />
    </button>
  )
}

/** How the day stands, as three coloured chips: urgent, due soon, to do. */
function Tally({ items }: { items: AttentionItem[] }) {
  const chips = attentionTally(items)
  if (!chips.length) {
    return <span className="dash-chip"><RiCheckboxCircleFill className="size-4" style={{ color: 'var(--success-base)' }} aria-hidden="true" />All clear</span>
  }
  return (
    <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Needs attention">
      {chips.map((c) => {
        const Icon = TONE_ICON[c.tone].icon
        return (
          <li key={c.tone} className="dash-chip">
            <Icon className="size-4" style={{ color: TONE_ICON[c.tone].color }} aria-hidden="true" />
            {c.text}
          </li>
        )
      })}
    </ul>
  )
}

/* ------------------------------------------------------------------------ board */

/** A card's width on the 12-column board (wide screens); narrower boards stack the cards. */
type Span = 3 | 4 | 6 | 8 | 12
const spanOf = (n: number): Span => (n >= 4 ? 3 : n === 3 ? 4 : n === 2 ? 6 : 12)

function Board({ d }: { d: HomeData }) {
  const kpis: ReactNode[] = []
  if (d.sales) kpis.push(<SalesKpi key="sales" sales={d.sales} today={d.today} />)
  if (d.sales) kpis.push(<TargetKpi key="target" sales={d.sales} today={d.today} />)
  if (d.jobwork) kpis.push(<StockKpi key="stock" jw={d.jobwork} />)
  if (d.production) kpis.push(<MadeKpi key="made" production={d.production} today={d.today} />)
  // One key figure alone in a row says little; its card below says it better.
  const shownKpis = kpis.length >= 2 ? kpis.slice(0, 4) : []

  // The big chart: sales by day for whoever sees sales, else what the shop floor processed each day.
  const chart = d.sales ? <SalesChart sales={d.sales} today={d.today} /> : d.production ? <MadeChart production={d.production} today={d.today} /> : null

  // Things to keep an eye on, most pressing first: stock running out stops the line.
  const watch: ReactNode[] = []
  if (d.stock) watch.push(<LowStockCard key="low" stock={d.stock} />)
  if (d.production) watch.push(<RejectedCard key="rejected" production={d.production} />)
  if (d.customers) watch.push(<QuietCustomersCard key="quiet" customers={d.customers} />)

  if (nothingShown(d) && !d.attention.some((i) => i.count > 0)) {
    return (
      <section className="dash-card flex flex-col items-center gap-3 py-10 text-center">
        <RiInformationLine className="size-9 text-text-soft-400" aria-hidden="true" />
        <p className="max-w-md text-paragraph-md text-text-sub-600">Nothing to show for your role yet. Ask the administrator for access to the screens you use.</p>
      </section>
    )
  }

  return (
    <div className="space-y-4">
      {shownKpis.length > 0 && (
        <Reveal className="dash-grid dash-kpis">
          {shownKpis.map((k, i) => <div key={i} className={cn('dash-kpi', `dash-span-${spanOf(shownKpis.length)}`)}>{k}</div>)}
        </Reveal>
      )}
      {/* On a phone or tablet what needs doing comes right after the key figures; on a wide screen it sits beside the chart. */}
      {chart && <div className="dash-narrow-only grid"><AttentionCard items={d.attention} fixed /></div>}
      {/* Read top to bottom: how the business is doing, what to do now, money, the plant, then what to keep an eye on. */}
      <Reveal index={1} className="dash-grid">
        {chart && <div className="dash-span-8 grid">{chart}</div>}
        <div className={cn('grid', chart ? 'dash-span-4 dash-wide-only' : 'dash-span-12')}><AttentionCard items={d.attention} fixed={Boolean(chart)} /></div>
      </Reveal>
      {d.finance && (
        <Reveal index={2} className="dash-grid">
          <div className="dash-span-12 grid"><FinanceCard f={d.finance} today={d.today} /></div>
        </Reveal>
      )}
      {d.jobwork && (
        <Reveal index={3} className="dash-grid">
          <div className="dash-span-6 grid"><CustomerStockCard jw={d.jobwork} /></div>
          <div className="dash-span-3 grid"><ChallanAgeCard jw={d.jobwork} /></div>
          <div className="dash-span-3 grid"><TodayCard jw={d.jobwork} production={d.production} today={d.today} /></div>
        </Reveal>
      )}
      {watch.length > 0 && (
        <Reveal index={4} className="dash-grid">
          {watch.map((b, i) => <div key={i} className={cn('grid', `dash-span-${spanOf(watch.length)}`)}>{b}</div>)}
        </Reveal>
      )}
    </div>
  )
}

/** True when the user may see none of the board's sections (only, perhaps, the attention list). */
const nothingShown = (d: HomeData) => !d.sales && !d.jobwork && !d.production && !d.stock && !d.customers && !d.finance

function BoardSkeleton() {
  return (
    <div className="dash-skeleton space-y-4" aria-busy="true" aria-label="Loading the home screen">
      <div className="dash-grid">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="dash-kpi dash-span-3 h-[112px] rounded-2xl" />)}</div>
      <div className="dash-grid"><Skeleton className="dash-span-8 h-[280px] rounded-2xl" /><Skeleton className="dash-span-4 h-[280px] rounded-2xl" /></div>
      <div className="dash-grid"><Skeleton className="dash-span-12 h-[240px] rounded-2xl" /></div>
    </div>
  )
}

/* -------------------------------------------------------------- shared pieces */

const PERM_BY_PATH = new Map(MENU.flatMap((g) => g.items).flatMap((i) => (i.perm ? [[i.path, i.perm] as const] : [])))

/** Whether the user may open a screen, by the permission the menu asks for it. A card never links to a screen that would refuse them. */
function useMayOpen() {
  const { can } = useSession()
  return (to: string) => {
    const perm = PERM_BY_PATH.get(to.split('?')[0] ?? to)
    return !perm || can(perm)
  }
}

/** Stands in for a link when the user may not open the screen behind it. */
const PlainRow = ({ children, className, title }: { children: ReactNode; className?: string; title?: string; to?: string }) => (
  <div className={className} title={title}>{children}</div>
)

/** A flat card: its name on a header line (with a link to the full list on the right), then its picture. */
function Card({ title, to, link = 'View all', extra, children, className, glow }: {
  title: string; to?: string; link?: string; extra?: ReactNode; children: ReactNode; className?: string; glow?: string
}) {
  const id = useId()
  const may = useMayOpen()
  return (
    <section className={cn('dash-card flex min-w-0 flex-col', className)} aria-labelledby={id} style={glow ? ({ '--glow': glow } as CSSProperties) : undefined}>
      <header className="dash-card-head flex items-center justify-between gap-3">
        <h2 id={id} className="min-w-0 text-label-md leading-snug text-text-strong-950">{title}</h2>
        {extra}
        {to && may(to) && (
          <Link to={to} className="dash-focus group -mr-1 inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-paragraph-sm font-medium text-primary-base">
            {link}
            <RiArrowRightSLine className="size-5 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col pt-6">{children}</div>
    </section>
  )
}

/** A status in words with its icon. The words stay in the text colour; only the icon carries the colour. */
function Status({ kind, children, className }: { kind: 'over' | 'warn' | 'good'; children: ReactNode; className?: string }) {
  const Icon = kind === 'good' ? RiCheckboxCircleFill : kind === 'over' ? RiAlertFill : RiTimeFill
  const color = kind === 'good' ? 'var(--success-base)' : kind === 'over' ? 'var(--dash-over)' : 'var(--dash-warn)'
  return (
    <span className={cn('inline-flex items-start gap-1.5', className)}>
      <Icon className="mt-0.5 size-4 shrink-0" style={{ color }} aria-hidden="true" />
      <span>{children}</span>
    </span>
  )
}

const Sub = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn('text-paragraph-sm text-text-sub-600', className)}>{children}</p>
)

/** A legend entry: a colour square and its words. */
const Key = ({ color, children }: { color: string; children: ReactNode }) => (
  <span className="inline-flex items-center gap-1.5 text-paragraph-sm text-text-sub-600">
    <span className="size-2.5 rounded-sm" style={{ background: color }} aria-hidden="true" />
    {children}
  </span>
)

/* ------------------------------------------------------------------ key figures */

/** One key figure: a coloured icon and its name, the figure itself (short), a line under it, and maybe a ring. */
function Kpi({ icon: Icon, color, label, value, valueTitle, picture, children }: {
  icon: ComponentType<{ className?: string; style?: CSSProperties }>; color: string; label: string; value: string; valueTitle?: string; picture?: ReactNode; children?: ReactNode
}) {
  return (
    <section className="dash-card flex h-full items-start gap-3" aria-label={label} style={{ '--glow': color } as CSSProperties}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="dash-icon flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `color-mix(in srgb, ${color} 14%, transparent)` }} aria-hidden="true">
            <Icon className="size-[18px]" style={{ color }} />
          </span>
          <p className="min-w-0 text-paragraph-sm leading-tight text-text-sub-600">{label}</p>
        </div>
        <p className="dash-kpi-value mt-2 truncate font-semibold tabular-nums text-text-strong-950" title={valueTitle}>{value}</p>
        {children && <div className="mt-1 text-paragraph-sm text-text-sub-600">{children}</div>}
      </div>
      {picture && <div className="dash-kpi-picture shrink-0 self-center">{picture}</div>}
    </section>
  )
}

function SalesKpi({ sales, today }: { sales: SalesSection; today: string }) {
  const month = num(sales.month.value)
  const change = salesChange(sales)
  const Arrow = change?.up ? RiArrowUpLine : RiArrowDownLine
  return (
    <Kpi icon={RiLineChartLine} color="var(--dash-c-sales)" label="Sales this month" value={shortRupees(month)}
      valueTitle={`${rupees(month)}. ${salesCompare(sales) ?? ''} ${salesToday(sales, today)}`.trim()}>
      {change && (
        <span className="flex items-center gap-1" title={salesCompare(sales) ?? undefined}>
          {change.up !== null && <Arrow className="size-4" style={{ color: change.up ? 'var(--success-base)' : 'var(--dash-warn)' }} aria-hidden="true" />}
          {change.text}
        </span>
      )}
      <span className="block">{num(sales.today.value) > 0 ? `Today: ${shortRupees(num(sales.today.value))}` : month <= 0 ? 'No sales yet this month' : 'No sales yet today'}</span>
    </Kpi>
  )
}

function TargetKpi({ sales, today }: { sales: SalesSection; today: string }) {
  const month = monthName(Number(today.slice(5, 7)))
  const view = salesTarget(sales)
  // "Dec target": the full month name does not fit beside the ring on a laptop.
  const label = `${month.slice(0, 3)} target`
  if (!view) {
    return <Kpi icon={RiFocus2Line} color="var(--dash-c-target)" label={label} value="Not set yet">Set after a full month of sales</Kpi>
  }
  const words = `${targetPct(view)} of the ${month} target achieved; ${Math.round(view.duePct)}% was due by today. ${targetBasis(sales)} ${targetPace(view, monthEnd(today))}`.trim()
  return (
    <Kpi icon={RiFocus2Line} color="var(--dash-c-target)" label={label} value={targetPct(view)} valueTitle={words}
      picture={(
        <Ring size={52} thickness={7} parts={[{ value: Math.min(view.donePct, 100), color: 'var(--dash-c-target)' }]} total={100}
          tick={view.state === 'met' ? null : view.duePct} label={`${words} The tick on the ring is the target till today.`} />
      )}>
      <span className="block">of {shortRupees(view.target)}</span>
      <Status kind={view.state === 'behind' ? 'warn' : 'good'}>{TARGET_WORDS[view.state]}</Status>
    </Kpi>
  )
}

function StockKpi({ jw }: { jw: JobWorkSection }) {
  return (
    <Kpi icon={RiBox3Line} color="var(--dash-c-stock)" label="Customer stock" value={shortRupees(num(jw.stock.value))}
      valueTitle={`Value of parts: ${rupees(num(jw.stock.value))}. ${whole(jw.stock.items)} items, ${stockQty(jw)}.`}>
      {jw.challans === 0 ? 'Nothing with us right now' : (
        <>
          <span className="block">{plural(jw.challans, 'challan', 'challans')} · {plural(jw.customers, 'customer', 'customers')}</span>
          <span className="block">{plural(jw.stock.items, 'item', 'items')} · {stockQty(jw)}</span>
        </>
      )}
    </Kpi>
  )
}

function MadeKpi({ production, today }: { production: ProductionSection; today: string }) {
  const made = num(production.today.made)
  const rejected = num(production.today.rejected)
  const last = production.last_day
  const word = unitWord(production.unit, made)
  return (
    <Kpi icon={RiHammerLine} color="var(--dash-c-made)" label="Processed today" value={`${whole(made)}${word ? ` ${word}` : ''}`}>
      {made > 0
        ? (rejected > 0 ? `Rejected today: ${whole(rejected)}` : 'No rejection today')
        : last ? `${onDay(last.date, today)}: ${whole(num(last.made))}` : 'No production yet today'}
    </Kpi>
  )
}

/** The last day of the month of `iso` (yyyy-mm-dd). */
function monthEnd(iso: string) {
  const year = Number(iso.slice(0, 4))
  const month = Number(iso.slice(5, 7))
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${iso.slice(0, 8)}${String(last).padStart(2, '0')}`
}

/* ------------------------------------------------------------------------ charts */

function SalesChart({ sales, today }: { sales: SalesSection; today: string }) {
  const days = sales.daily.map((x) => ({ date: x.date, value: num(x.value), note: plural(x.count, 'bill', 'bills') }))
  return (
    <Card title="Sales" to="/reports/sales-register" link="All sales">
      <DayBars className="mt-auto" height={140} days={days} todayIso={today} splitIso={`${today.slice(0, 8)}01`} format={rupees}
        caption={`Sales each day, last ${days.length} days`} hoverTarget />
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
        <Key color="var(--dash-mark-soft)">Last month</Key>
        <Key color="var(--dash-mark)">This month</Key>
        <Key color="var(--dash-mark-strong)">Today</Key>
      </div>
    </Card>
  )
}

function MadeChart({ production, today }: { production: ProductionSection; today: string }) {
  const days = production.series.map((x) => ({ date: x.date, value: num(x.made), note: `${whole(num(x.rejected))} rejected` }))
  const amount = (n: number) => `${whole(n)}${unitWord(production.unit, n) ? ` ${unitWord(production.unit, n)}` : ''}`
  return (
    <Card title="Processed each day" to="/production/register" link="Register">
      <DayBars className="mt-auto" height={140} days={days} todayIso={today} format={amount} caption={`Production each day, last ${days.length} days`} />
    </Card>
  )
}

/* ------------------------------------------------------------- needs attention */

const TONE_ICON: Record<Tone, { icon: typeof RiAlertFill; chip: string; color: string }> = {
  error: { icon: RiAlertFill, chip: 'bg-error-lighter', color: 'var(--dash-over)' },
  warning: { icon: RiTimeFill, chip: 'bg-warning-lighter', color: 'var(--dash-warn)' },
  information: { icon: RiRecordCircleLine, chip: 'bg-bg-weak-50', color: 'var(--text-soft-400)' },
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const tone = TONE_ICON[item.tone] ?? TONE_ICON.information
  const Icon = tone.icon
  return (
    <li>
      <Link to={item.to} title={item.info?.name || undefined} className="dash-rowlink dash-focus flex items-start gap-3 rounded-lg px-2 py-2">
        <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full', tone.chip)} aria-hidden="true">
          <Icon className="size-4" style={{ color: tone.color }} />
        </span>
        <span className="min-w-0 flex-1 pt-0.5 text-paragraph-sm text-text-strong-950">
          <span className="sr-only">{toneWord(item.tone)}: </span>
          {attentionSentence(item)}
        </span>
        <RiArrowRightSLine className="dash-chevron mt-0.5 size-5 shrink-0 text-text-soft-400 opacity-60" aria-hidden="true" />
      </Link>
    </li>
  )
}

/** What to do first, most pressing first. Each row opens its list already filtered. The list scrolls inside the card. */
function AttentionCard({ items, fixed }: { items: AttentionItem[]; fixed: boolean }) {
  const live = items.filter((i) => i.count > 0)
  return (
    <Card title="Needs attention" className={cn(fixed && 'min-h-[280px]')}
      extra={live.length > 0 ? <span className="ml-auto rounded-full bg-bg-weak-50 px-2 text-paragraph-sm tabular-nums text-text-sub-600">{live.length}</span> : undefined}>
      {live.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-6 text-center">
          <RiCheckboxCircleFill className="size-9" style={{ color: 'var(--success-base)' }} aria-hidden="true" />
          <p className="text-paragraph-sm text-text-sub-600">All clear.</p>
        </div>
      ) : fixed ? (
        <div className="relative -mx-2 min-h-0 flex-1">
          <ul tabIndex={0} aria-label="Needs attention" className="dash-scroll dash-focus absolute inset-0 m-0 list-none overflow-y-auto p-0 pb-4">
            {live.map((item) => <AttentionRow key={item.key} item={item} />)}
          </ul>
        </div>
      ) : null}
      {fixed && live.length > 5 && <Sub className="mt-2 border-t border-stroke-soft-200 pt-2">Scroll to see all {whole(live.length)}</Sub>}
      {live.length === 0 || fixed ? null : (
        <ul className="-mx-2 m-0 grid list-none gap-x-4 p-0 md:grid-cols-2">{live.map((item) => <AttentionRow key={item.key} item={item} />)}</ul>
      )}
    </Card>
  )
}

/* --------------------------------------------------------------- customer stock */

/** The age of a customer's oldest challan as a small pill: grey while calm, amber near the limit, red past it. */
function AgeChip({ c, warn }: { c: CustomerStock; warn: number }) {
  const kind = c.days_left < 0 ? 'over' : c.days >= warn ? 'warn' : null
  return (
    <span title={`Oldest challan: ${customerStockAge(c, warn)}`}
      className={cn('dash-age inline-flex shrink-0 items-center justify-center gap-1 rounded-full px-2 text-paragraph-sm tabular-nums',
        kind === 'over' ? 'bg-error-lighter text-text-strong-950' : kind === 'warn' ? 'bg-warning-lighter text-text-strong-950' : 'bg-bg-weak-50 text-text-sub-600')}>
      {kind && (kind === 'over' ? <RiAlertFill className="size-3.5" style={{ color: 'var(--dash-over)' }} aria-hidden="true" /> : <RiTimeFill className="size-3.5" style={{ color: 'var(--dash-warn)' }} aria-hidden="true" />)}
      <span className="sm:hidden">Oldest:</span> {plural(c.days, 'day', 'days')}{kind === 'over' ? ' · over limit' : kind === 'warn' ? ' · near limit' : ''}
    </span>
  )
}

/** Each customer's parts with us as a bar (by value), biggest first, with the age of their oldest challan. */
function CustomerStockCard({ jw }: { jw: JobWorkSection }) {
  const may = useMayOpen()
  const Row = may('/gate/pending-challans') ? Link : PlainRow
  const max = Math.max(...jw.by_customer.map((c) => num(c.value)), 0)
  return (
    <Card title="Customer stock with us" to="/gate/pending-challans" link="Challans"
      extra={jw.challans > 0 ? <span className="ml-auto hidden text-paragraph-sm text-text-sub-600 sm:inline">Oldest challan</span> : undefined}>
      {jw.challans === 0 ? (
        <Sub>{partsCount(jw)}</Sub>
      ) : (
        <>
          <ul className="m-0 list-none space-y-1 p-0">
            {jw.by_customer.map((c, i) => (
              <li key={c.party}>
                <Row to={`/gate/pending-challans?party=${c.party}`} title={`${c.name}: ${plural(c.challans, 'challan', 'challans')}, ${customerStockQty(c, jw.stock.unit)}, worth ${rupees(num(c.value))}`}
                  className="dash-rowlink dash-focus -mx-2 block rounded-lg px-2 py-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-paragraph-sm font-medium text-text-strong-950">{c.name}</span>
                    <span className="shrink-0 text-paragraph-sm font-semibold tabular-nums text-text-strong-950">{shortRupees(num(c.value))}</span>
                  </div>
                  <div className="mt-1.5"><HBar pct={max > 0 ? (num(c.value) / max) * 100 : 0} color="var(--dash-c-stock)" delay={i * 60} /></div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <p className="min-w-0 text-paragraph-sm text-text-sub-600">{plural(c.challans, 'challan', 'challans')} · {customerStockQty(c, jw.stock.unit)}</p>
                    <AgeChip c={c} warn={jw.warn_days} />
                  </div>
                </Row>
              </li>
            ))}
          </ul>
          {jw.by_customer_more > 0 && <Sub className="mt-2">and {plural(jw.by_customer_more, 'more customer', 'more customers')}</Sub>}
        </>
      )}
    </Card>
  )
}

/** All open challans split by age: within the limit, close to it, past it. */
function ChallanAgeCard({ jw }: { jw: JobWorkSection }) {
  const calm = Math.max(jw.challans - jw.near_limit - jw.over_limit, 0)
  const parts = [
    { name: `Under ${jw.warn_days} days`, value: calm, color: 'var(--success-base)' },
    { name: `${jw.warn_days} to ${jw.limit_days} days`, value: jw.near_limit, color: 'var(--dash-warn)' },
    { name: `Over ${jw.limit_days} days`, value: jw.over_limit, color: 'var(--dash-over)' },
  ]
  const label = `Challans by age: ${parts.map((p) => `${p.name}: ${whole(p.value)}`).join(', ')}.`
  return (
    <Card title="Challan age" to={`/gate/pending-challans?min_age=${jw.warn_days}`} link="Old challans">
      {jw.challans === 0 ? (
        <Sub>No open challans.</Sub>
      ) : (
        <div role="img" aria-label={label}>
          <p className="flex items-baseline gap-1.5">
            <span className="text-title-h5 font-semibold tabular-nums text-text-strong-950">{whole(jw.challans)}</span>
            <span className="text-paragraph-sm text-text-sub-600">open {jw.challans === 1 ? 'challan' : 'challans'}</span>
          </p>
          {/* one bar split by age; a part with no challans takes no room */}
          <div className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-[var(--dash-track)]" aria-hidden="true">
            {parts.filter((p) => p.value > 0).map((p) => (
              <span key={p.name} className="h-full first:rounded-l-full last:rounded-r-full" style={{ flexGrow: p.value, background: p.color }} />
            ))}
          </div>
          <ul className="m-0 mt-3 list-none space-y-1.5 p-0" aria-hidden="true">
            {parts.map((p) => (
              <li key={p.name} className="flex items-center justify-between gap-2 text-paragraph-sm">
                <Key color={p.color}>{p.name}</Key>
                <span className="font-semibold tabular-nums text-text-strong-950">{whole(p.value)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}

/** What moved today: parts received, processed and sent back, as three bars on one scale. */
function TodayCard({ jw, production }: { jw: JobWorkSection; production?: ProductionSection; today: string }) {
  const nowRows = [
    { name: 'Received', value: num(jw.today.received_qty), unit: jw.unit },
    ...(production ? [{ name: 'Processed', value: num(production.today.made), unit: production.unit }] : []),
    { name: 'Returned', value: num(jw.today.returned_qty), unit: jw.unit },
  ]
  const quiet = nowRows.every((r) => r.value <= 0)
  const day = quiet && jw.last_day ? jw.last_day.date : null
  const rows = day && jw.last_day ? [
    { name: 'Received', value: num(jw.last_day.received_qty), unit: jw.unit },
    ...(production ? [{ name: 'Processed', value: num(production.last_day?.date === day ? production.last_day.made : production.series.find((s) => s.date === day)?.made), unit: production.unit }] : []),
    { name: 'Returned', value: num(jw.last_day.returned_qty), unit: jw.unit },
  ] : nowRows
  const max = Math.max(...rows.map((r) => r.value), 0)
  // Bars on one scale only make sense when every row counts the same thing (all pieces, or all kg).
  const sameUnit = Boolean(rows[0]?.unit) && rows.every((r) => r.unit === rows[0]?.unit)
  return (
    <Card title={day ? 'Last activity in the plant' : 'Today in the plant'}>
      {quiet && !day ? (
        <Sub>No movement yet today.</Sub>
      ) : (
        <>
          {day && <Sub className="-mt-1 mb-3">No movement yet today. Showing {new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}.</Sub>}
          <ul className="m-0 list-none space-y-3 p-0">
            {rows.map((r, i) => {
              const word = unitWord(r.unit, r.value)
              return (
                <li key={r.name}>
                  <div className="flex items-baseline justify-between gap-3 text-paragraph-sm">
                    <span className="text-text-sub-600">{r.name}</span>
                    <span className="font-semibold tabular-nums text-text-strong-950">{whole(r.value)}{word ? ` ${word}` : ''}</span>
                  </div>
                  {sameUnit && <div className="mt-1"><HBar pct={max > 0 ? (r.value / max) * 100 : 0} color="var(--dash-c-stock)" height={8} delay={i * 80} /></div>}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </Card>
  )
}

/* --------------------------------------------------------------------- rejected */

/** The month's rejection two ways, as two rings: by count of parts and by their value. */
function RejectedCard({ production }: { production: ProductionSection }) {
  const made = num(production.month.made)
  const rejected = num(production.month.rejected)
  const pct = num(production.month.rej_pct)
  const valuePct = production.month.rej_value_pct === null ? null : num(production.month.rej_value_pct)
  const worth = production.month.rejected_value === null ? 0 : num(production.month.rejected_value)
  // A few rejected pieces in a big month round to 0.0%: that is still not "no rejection".
  const some = rejected > 0
  const shown = (p: number) => (some && p === 0 ? '<0.1%' : `${p.toFixed(1)}%`)
  const word = unitWord(production.unit, rejected)
  const ring = (p: number, what: string) => (
    <div className="flex flex-col items-center gap-1.5">
      <Ring size={64} thickness={8} parts={[{ value: p, color: 'var(--dash-c-rej)' }]} total={100} label={`${shown(p)} rejected ${what}`}>
        <span className="text-label-md font-semibold tabular-nums text-text-strong-950">{shown(p)}</span>
      </Ring>
      <span className="text-paragraph-sm text-text-sub-600">{what}</span>
    </div>
  )
  return (
    <Card title="Rejected this month" glow="var(--dash-c-rej)" to="/quality/rejection-analysis" link="Reasons">
      {made <= 0 ? (
        <Sub>No production yet this month.</Sub>
      ) : (
        <>
          <div className="flex items-start justify-around gap-4">
            {ring(pct, 'by quantity')}
            {valuePct !== null && ring(valuePct, 'by value')}
          </div>
          <div className="mt-3 space-y-1 border-t border-stroke-soft-200 pt-3">
            {some ? (
              <p className="flex justify-between gap-3 text-paragraph-sm"><span className="text-text-sub-600">Rejected</span>
                <span className="font-semibold tabular-nums text-text-strong-950">{whole(rejected)}{word ? ` ${word}` : ''}{worth > 0 ? ` · ${shortRupees(worth)}` : ''}</span></p>
            ) : <Sub>No rejection this month.</Sub>}
            {production.top_reason && some && (
              <p className="flex justify-between gap-3 text-paragraph-sm"><span className="shrink-0 text-text-sub-600">Main reason</span>
                <span className="truncate text-right font-medium text-text-strong-950" title={production.top_reason}>{production.top_reason}</span></p>
            )}
          </div>
        </>
      )}
    </Card>
  )
}

/* -------------------------------------------------------------------- low stock */

/** "8 Dec" from a server time stamp, in the user's own time zone. */
const sentOn = (at: string) => {
  const d = new Date(at)
  return `${d.getDate()} ${monthName(d.getMonth() + 1).slice(0, 3)}`
}

/** How low an item is, in a word: red when out or below the alarm line, amber otherwise. */
function LevelChip({ pct, critical }: { pct: number; critical: number }) {
  const out = pct <= 0
  const very = !out && pct < critical
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-paragraph-sm text-text-strong-950', out || very ? 'bg-error-lighter' : 'bg-warning-lighter')}>
      {out || very ? <RiAlertFill className="size-3.5" style={{ color: 'var(--dash-over)' }} aria-hidden="true" /> : <RiTimeFill className="size-3.5" style={{ color: 'var(--dash-warn)' }} aria-hidden="true" />}
      {out ? 'Out of stock' : very ? 'Very low' : 'Low'}
    </span>
  )
}

function LowStockCard({ stock }: { stock: StockSection }) {
  const may = useMayOpen()
  const { can } = useSession()
  const [ordering, setOrdering] = useState<LowStockRow | null>(null)
  const Wrap = may('/masters/items') ? Link : PlainRow
  const more = stock.low_count - stock.low.length
  // The email is a firm order, so only someone who may approve purchase orders may send it (the server checks the same).
  const mayOrder = can('purchase.authorise_purchaseorder')
  return (
    <Card title="Low stock items" to="/reports/stock" link="All stock">
      {stock.low.length === 0 ? (
        <p className="text-paragraph-sm text-text-sub-600">
          {stock.configured > 0 ? <Status kind="good">All items are above minimum stock.</Status> : 'Minimum stock is not set for any item.'}
        </p>
      ) : (
        <>
          <ul className="m-0 list-none space-y-3 p-0">
            {stock.low.map((row) => {
              const pct = num(row.pct)
              return (
                <li key={row.item}>
                  <div className="flex items-start gap-2">
                    <Wrap to={`/masters/items?q=${encodeURIComponent(row.code)}`} className="dash-focus block min-w-0 flex-1 rounded pt-0.5 text-paragraph-sm font-medium text-text-strong-950" title={`${row.name}. ${stockLine(row)}`}>{row.name}</Wrap>
                    {mayOrder && (
                      <Button size="xxsmall" className="shrink-0" icon={RiShoppingCart2Line} onClick={() => setOrdering(row)} aria-label={`Order ${row.name}`}>Order</Button>
                    )}
                  </div>
                  <div className="mt-2"><LevelBar pct={pct} alarm={pct < stock.critical_pct} /></div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <LevelChip pct={pct} critical={stock.critical_pct} />
                    <Sub>{stockLine(row)}</Sub>
                  </div>
                  {row.ordered && (
                    <Sub className="mt-1">
                      <Status kind="good">Ordered on {sentOn(row.ordered.at)}: {amountOf(num(row.ordered.qty), row.uom, row.uom_name, true)} from {stop(shortName(row.ordered.to))}</Status>
                    </Sub>
                  )}
                </li>
              )
            })}
          </ul>
          {more > 0 && <Sub className="mt-3">and {whole(more)} more</Sub>}
        </>
      )}
      {ordering && <OrderDialog row={ordering} onClose={() => setOrdering(null)} />}
    </Card>
  )
}

/** How much to suggest: what was ordered last time, or else enough to bring the stock back up to its minimum. */
function suggestedQty(row: LowStockRow) {
  const last = num(row.supplier?.qty)
  if (last > 0) return String(last)
  return String(Math.max(Math.ceil(num(row.reorder_level) - Math.max(num(row.balance), 0)), 1))
}

/** Order a low item from a supplier by email. The supplier and quantity of the last purchase are filled in. */
function OrderDialog({ row, onClose }: { row: LowStockRow; onClose: () => void }) {
  const qc = useQueryClient()
  const [supplier, setSupplier] = useState<number | null>(row.supplier?.id ?? null)
  const [email, setEmail] = useState(row.supplier?.email ?? '')
  const [qty, setQty] = useState(suggestedQty(row))
  const [note, setNote] = useState('')
  const send = useMutation({
    mutationFn: () => api<{ sent_to: string; supplier_name: string }>('/home/order-stock/', { method: 'POST', json: { item: row.item, supplier, qty, note } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['/home'] }),
  })
  const fields = send.error instanceof ApiError ? send.error.fields : {}
  const done = send.data
  // An error belongs to what was sent: once the user changes a field it no longer applies.
  const edit = <T,>(set: (v: T) => void) => (v: T) => { if (send.error) send.reset(); set(v) }
  // While the email is going out the window stays open, so the result (or the error) is seen and the order is not
  // sent a second time from a dialog opened again.
  const close = () => { if (!send.isPending) onClose() }
  return (
    <Modal
      title={`Order ${row.name}`}
      icon={RiShoppingCart2Line}
      description={done ? undefined : 'An email with this order goes to the supplier.'}
      onClose={close}
      footer={done ? <Button tone="primary" onClick={onClose}>Done</Button> : (
        <>
          <Button onClick={close} disabled={send.isPending}>Cancel</Button>
          <Button tone="primary" disabled={send.isPending || supplier === null} onClick={() => send.mutate()}>{send.isPending ? 'Sending…' : 'Send order'}</Button>
        </>
      )}
    >
      {done ? (
        <Notice tone="success">Order sent to {done.supplier_name} ({done.sent_to}).</Notice>
      ) : (
        <div className="space-y-4">
          <p className="text-paragraph-sm text-text-sub-600">{stockLine(row)}</p>
          <Field label="Supplier" error={fields.supplier?.join(' ')} hint={email ? `Email: ${email}` : supplier !== null ? 'This supplier has no email address.' : undefined}>
            <Lookup<Party> endpoint="/masters/parties/" params={{ supplier: 'true' }} value={supplier} display={(p) => p.name}
              onChange={(pid, record) => { if (send.error) send.reset(); setSupplier(pid); setEmail(record?.email ?? '') }} aria-label="Supplier" />
          </Field>
          <Field label="Quantity" error={fields.qty?.join(' ')}>
            <TextInput type="number" min="0" step="any" value={qty} onChange={edit(setQty)} suffix={amountOf(2, row.uom, row.uom_name).replace(/^2 /, '')} />
          </Field>
          <Field label="Note for the supplier (optional)">
            <TextInput value={note} onChange={edit(setNote)} maxLength={500} placeholder="Delivery by Friday, please" />
          </Field>
          {send.error && !fields.supplier && !fields.qty && <Notice tone="error">{send.error.message}</Notice>}
        </div>
      )}
    </Modal>
  )
}

/* ---------------------------------------------------------------- finance */

/** A date as a small calendar leaf: the month on top, the day under it. */
function DateLeaf({ iso, today }: { iso: string; today: string }) {
  const isToday = iso === today
  return (
    <span className={cn('flex w-12 shrink-0 flex-col items-center rounded-lg py-1 leading-tight', isToday ? 'bg-primary-base text-static-white' : 'bg-bg-weak-50 text-text-strong-950')}
      title={isToday ? 'Today' : tipDate(iso)}>
      <span className={cn('text-paragraph-sm', isToday ? 'text-static-white' : 'text-text-sub-600')}>{monthName(Number(iso.slice(5, 7))).slice(0, 3)}</span>
      <span className="text-label-md font-semibold tabular-nums">{Number(iso.slice(8, 10))}</span>
    </span>
  )
}

/** A small heading inside the Finance card. */
const FinHead = ({ children }: { children: ReactNode }) => <h3 className="mb-4 text-paragraph-sm font-medium text-text-sub-600">{children}</h3>

/** The month in money: what came in and went out, who paid for which bills, and the dates money is due. */
function FinanceCard({ f, today }: { f: FinanceSection; today: string }) {
  const may = useMayOpen()
  const month = monthName(Number(today.slice(5, 7)))
  const late = f.due ? num(f.due.late.total) : 0
  const bars = [
    ...(f.received ? [{ name: 'Received', value: num(f.received.total), color: 'var(--dash-c-stock)', note: null as string | null }] : []),
    ...(f.paid_out !== undefined ? [{ name: 'Paid out', value: num(f.paid_out), color: 'var(--dash-c-made)', note: null }] : []),
    ...(f.due ? [{ name: `To collect by ${shortDate(f.month_end)}`, value: num(f.due.from_customers.total), color: 'var(--dash-c-target)',
      note: plural(f.due.from_customers.bills, 'bill', 'bills') }] : []),
    ...(f.due && num(f.due.to_suppliers.total) > 0 ? [{ name: `To pay by ${shortDate(f.month_end)}`, value: num(f.due.to_suppliers.total), color: 'var(--dash-c-sales)',
      note: plural(f.due.to_suppliers.bills, 'bill', 'bills') }] : []),
  ]
  const max = Math.max(...bars.map((b) => b.value), late, 0)
  const ChequeRow = may('/accounts/bank') ? Link : PlainRow
  const BillRow = may('/reports/outstanding') ? Link : PlainRow
  const paidMax = Math.max(...(f.received?.customers ?? []).map((c) => num(c.amount)), 0)
  return (
    <Card title={`Finance · ${month}`} to="/reports/outstanding" link="Outstanding">
      <div className="dash-fin">
        <div>
          <FinHead>This month</FinHead>
          <ul className="m-0 list-none space-y-3 p-0">
            {bars.map((b, i) => (
              <li key={b.name} title={`${b.name}: ${rupees(b.value)}`}>
                <div className="flex items-baseline justify-between gap-3 text-paragraph-sm">
                  <span className="min-w-0 text-text-sub-600">{b.name}{b.note ? ` · ${b.note}` : ''}</span>
                  <span className="shrink-0 font-semibold tabular-nums text-text-strong-950">{shortRupees(b.value)}</span>
                </div>
                <div className="mt-1"><HBar pct={max > 0 ? (b.value / max) * 100 : 0} color={b.color} height={8} delay={i * 80} /></div>
              </li>
            ))}
            {f.due && late > 0 && (
              <li title={`Late payments: ${rupees(late)}`}>
                <div className="flex items-baseline justify-between gap-3 text-paragraph-sm">
                  <Status kind="over" className="min-w-0 text-text-sub-600">Late: {plural(f.due.late.parties, 'customer', 'customers')}</Status>
                  <span className="shrink-0 font-semibold tabular-nums text-text-strong-950">{shortRupees(late)}</span>
                </div>
                <div className="mt-1"><HBar pct={max > 0 ? (late / max) * 100 : 0} color="var(--dash-over)" height={8} delay={bars.length * 80} /></div>
              </li>
            )}
          </ul>
        </div>

        {f.received && (
          <div>
            <FinHead>Paid by customers</FinHead>
            {f.received.customers.length === 0 ? <Sub>No payment from customers yet this month.</Sub> : (
              <ul className="m-0 list-none space-y-3 p-0">
                {f.received.customers.map((c, i) => (
                  <li key={c.party} title={`${c.name} paid ${rupees(num(c.amount))} this month${c.bills.length ? ` for ${c.bills.join(', ')}` : ''}.`}>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 text-paragraph-sm font-medium text-text-strong-950">{c.name}</span>
                      <span className="shrink-0 text-paragraph-sm font-semibold tabular-nums text-text-strong-950">{shortRupees(num(c.amount))}</span>
                    </div>
                    <div className="mt-1"><HBar pct={paidMax > 0 ? (num(c.amount) / paidMax) * 100 : 0} color="var(--dash-c-stock)" height={6} delay={i * 60} /></div>
                    <Sub className="mt-1">
                      {c.bills.length > 0 ? (
                        <span title={c.bills.join(', ')}>{plural(c.bills.length + c.bills_more, 'bill', 'bills')}: {c.bills.map((b) => b.split('/').pop()).join(', ')}{c.bills_more > 0 ? ` +${whole(c.bills_more)}` : ''}</span>
                      ) : 'Paid on account'}
                      {c.last ? ` · ${shortDate(c.last)}` : ''}
                    </Sub>
                  </li>
                ))}
              </ul>
            )}
            {f.received.more > 0 && <Sub className="mt-2">and {plural(f.received.more, 'more customer', 'more customers')}</Sub>}
          </div>
        )}

        <div>
          {f.cheques && (
            <>
              <FinHead>Cheques due</FinHead>
              {f.cheques.rows.length === 0 ? <Sub className="mb-4">No cheques due in the next 30 days.</Sub> : (
                <ul className="m-0 mb-4 list-none space-y-2 p-0">
                  {f.cheques.rows.map((c) => (
                    <li key={c.id}>
                      <ChequeRow to={`/accounts/${c.kind === 'C' ? 'cash' : 'bank'}`} title={`Cheque${c.cheque_no ? ` ${c.cheque_no}` : ''} dated ${tipDate(c.date)}: ${c.incoming ? 'to receive from' : 'to pay to'} ${c.name}, ${rupees(num(c.amount))}`}
                        className="dash-rowlink dash-focus -mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5">
                        <DateLeaf iso={c.date} today={today} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0 text-paragraph-sm font-medium text-text-strong-950">{c.name}</span>
                            <span className="shrink-0 text-paragraph-sm font-semibold tabular-nums text-text-strong-950">{shortRupees(num(c.amount))}</span>
                          </span>
                          <span className="block whitespace-nowrap text-paragraph-sm text-text-sub-600">{c.incoming ? 'To receive' : 'To pay'}{c.cheque_no ? ` · No. ${c.cheque_no}` : ''}</span>
                        </span>
                      </ChequeRow>
                    </li>
                  ))}
                </ul>
              )}
              {f.cheques.count > f.cheques.rows.length && <Sub className="-mt-2 mb-4">and {whole(f.cheques.count - f.cheques.rows.length)} more</Sub>}
            </>
          )}
          {f.due && (
            <>
              <FinHead>Customer payments due next</FinHead>
              {f.due.next.length === 0 ? <Sub>No more customer bills fall due this month.</Sub> : (
                <ul className="m-0 list-none space-y-2 p-0">
                  {f.due.next.map((b) => (
                    <li key={`${b.number}-${b.party}`}>
                      <BillRow to="/reports/outstanding" title={`${b.name}: bill ${b.number}, ${rupees(num(b.amount))} due on ${tipDate(b.date)}`}
                        className="dash-rowlink dash-focus -mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5">
                        <DateLeaf iso={b.date} today={today} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0 text-paragraph-sm font-medium text-text-strong-950">{b.name}</span>
                            <span className="shrink-0 text-paragraph-sm font-semibold tabular-nums text-text-strong-950">{shortRupees(num(b.amount))}</span>
                          </span>
                          <span className="block whitespace-nowrap text-paragraph-sm text-text-sub-600">Bill {b.number}</span>
                        </span>
                      </BillRow>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </Card>
  )
}

/* ---------------------------------------------------------------- customers */

/** Customers who used to order and have gone quiet: a ring of how many, and the biggest of them by name. */
function QuietCustomersCard({ customers }: { customers: CustomersSection }) {
  const may = useMayOpen()
  const Row = may('/masters/parties') ? Link : PlainRow
  return (
    <Card title="Customers not ordering" glow="var(--dash-c-quiet)" to="/reports/sales-register" link="All sales">
      {customers.quiet === 0 ? (
        <p className="text-paragraph-sm text-text-sub-600">
          {customers.active > 0 ? <Status kind="good">{quietLine(customers)}</Status> : quietLine(customers)}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-4">
            <Ring size={72} thickness={9} parts={[{ value: customers.quiet, color: 'var(--dash-c-quiet)' }]} total={customers.active}
              label={`${whole(customers.quiet)} of ${plural(customers.active, 'customer', 'customers')} have not ordered in the last ${Math.round(customers.quiet_days / 30)} months.`}>
              <span className="text-label-md font-semibold tabular-nums text-text-strong-950">{whole(customers.quiet)}/{whole(customers.active)}</span>
            </Ring>
            <div className="min-w-0">
              <p className="text-label-md text-text-strong-950">{quietLine(customers)}</p>
              <Sub className="mt-0.5">{plural(customers.active, 'customer', 'customers')} ordered in the last year.</Sub>
            </div>
          </div>
          <ul className="m-0 mt-4 list-none space-y-1 border-t border-stroke-soft-200 p-0 pt-3">
            {customers.rows.map((c) => (
              <li key={c.party}>
                <Row to={`/masters/parties?q=${encodeURIComponent(c.name)}`} title={`${c.name}. ${lastOrder(c.last, c.days)}`} className="dash-rowlink dash-focus -mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-1.5">
                  <span className="min-w-0 text-paragraph-sm font-medium text-text-strong-950">{c.name}</span>
                  <span className="shrink-0 rounded-full bg-bg-weak-50 px-2 text-paragraph-sm tabular-nums text-text-sub-600">{plural(c.days, 'day', 'days')}</span>
                </Row>
              </li>
            ))}
          </ul>
          {customers.more > 0 && <Sub className="mt-2">and {plural(customers.more, 'more customer', 'more customers')}</Sub>}
        </>
      )}
    </Card>
  )
}
