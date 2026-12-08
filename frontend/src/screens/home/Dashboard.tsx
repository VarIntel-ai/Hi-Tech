/**
 * Home screen. One request (GET /home/) brings every section the user may see.
 *
 * The page is a board of a few tiles, read top to bottom: one line that says how the day stands, the hero tile
 * (money, for the owner) beside "Needs attention", the customer parts tile with its day line, then a row of small
 * tiles. Three surfaces carry the ranking: ink for the hero, a tint for customer parts, paper for the rest.
 *
 * Rules for this screen: one idea per tile; a figure is shown once; plain words (story.ts writes every sentence);
 * nothing smaller than 14px; red and amber only for real trouble and always beside words; no tabs, switches or
 * filters. Entrances play once when a tile first shows and never again on the minute's refresh.
 */
import {
  RiAddLine, RiAlertFill, RiArrowRightLine, RiArrowRightSLine, RiCheckboxCircleFill, RiRecordCircleLine, RiRefreshLine, RiShoppingCart2Line, RiTimeFill,
} from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { Reveal, Skeleton } from '../../components/motion'
import { ButtonLink, cn, ErrorBanner } from '../../components/ui'
import { today as localToday } from '../../format'
import { MENU } from '../../menu'
import { BalanceLine, DayBars, DayLine, LevelBar, OweBar, RollingNumber, TargetBar } from './pieces'
import { GlobalSearch } from './search'
import {
  attentionSentence, balanceTrend, calmLabel, flaggedLine, flaggedMore, greeting, headline, lateLine, longDate, monthName, movement, num, onDay, partsCount,
  partsStatus, plural, rejectedLine, rupees, salesCompare, salesToday, stockLine, stop, TARGET_WORDS, targetBehind, targetLine, targetState, toneWord, unitWord, whole,
} from './story'
import type { AttentionItem, DespatchSection, HomeData, JobWorkSection, MoneySection, OpenSide, ProductionSection, SalesSection, StockSection, Tone } from './types'

/* ------------------------------------------------------------------ who is looking */

type Persona = 'owner' | 'billing' | 'stores' | 'shopfloor' | 'purchase' | 'general'

function usePersona(): Persona {
  const { user, can } = useSession()
  return useMemo(() => {
    if (user?.is_superuser) return 'owner'
    const money = can('accounts.view_voucher') || can('accounts.view_openitem')
    const sales = can('sales.view_salesinvoice')
    const stores = can('gate.view_jobworkreceipt') || can('despatch.view_packinglist')
    const prod = can('production.view_productionentry')
    const purchase = can('purchase.view_purchaseorder')
    if (sales && money && (stores || prod)) return 'owner'
    if (sales) return 'billing'
    if (prod) return 'shopfloor'
    if (stores) return 'stores'
    if (purchase) return 'purchase'
    return 'general'
  }, [user, can])
}

type TileKind = 'money' | 'sales' | 'parts' | 'production' | 'chemicals'

/** The tile each role acts on first takes the big slot beside "Needs attention". */
const LEAD: Record<Persona, TileKind[]> = {
  owner: ['money', 'sales', 'parts', 'production', 'chemicals'],
  general: ['money', 'sales', 'parts', 'production', 'chemicals'],
  billing: ['sales', 'money', 'parts'],
  stores: ['parts', 'chemicals', 'production'],
  shopfloor: ['production', 'parts', 'chemicals'],
  purchase: ['chemicals', 'money', 'parts'],
}

/* ---------------------------------------------------------------------- screen */

export function Dashboard() {
  const { user, can } = useSession()
  const persona = usePersona()
  const home = useQuery({ queryKey: ['/home'], queryFn: () => api<HomeData>('/home/'), refetchInterval: 60_000, refetchOnWindowFocus: true })
  const d = home.data
  const name = user?.first_name
  return (
    <div className="dash-board mx-auto min-w-0 max-w-[1280px]" data-home-ready={d ? '' : undefined}>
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

      <h1 className="dash-display mt-7">
        <span className="block text-text-sub-600">{greeting(new Date().getHours())}{name ? `, ${name}` : ''}.</span>
        {d && <span className="block text-text-strong-950">{headline(d.attention)}</span>}
      </h1>

      <div className="mt-7">
        {/* With figures already on screen a failed refresh is only a quiet note beside the time; the banner is for a first load that failed. */}
        {!d && <ErrorBanner error={home.error} />}
        {!d && !home.error && <BoardSkeleton />}
        {d && <Board d={d} persona={persona} />}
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
      <span aria-hidden="true" className="text-text-disabled-300">·</span>
      <span>{fetching && !time ? 'Loading…' : !time ? '' : failed ? `Could not refresh. Showing figures from ${time}` : `Updated ${time}`}</span>
      <RiRefreshLine className={cn('size-4 text-text-soft-400', asked && fetching && 'animate-spin')} />
    </button>
  )
}

function Board({ d, persona }: { d: HomeData; persona: Persona }) {
  const has: Record<TileKind, boolean> = {
    money: d.money?.total !== undefined,
    sales: Boolean(d.sales),
    parts: Boolean(d.jobwork),
    production: Boolean(d.production),
    chemicals: Boolean(d.stock),
  }
  const lead = LEAD[persona].find((k) => has[k])
  const small: ReactNode[] = []
  if (d.money && lead !== 'money' && (d.money.receivable || d.money.total !== undefined)) small.push(<MoneyTile key="money" money={d.money} />)
  if (d.sales && lead !== 'sales') small.push(<SalesTile key="sales" sales={d.sales} today={d.today} />)
  if (d.despatch) small.push(<TargetTile key="target" target={d.despatch} />)
  if (d.production) small.push(<RejectedTile key="rejected" production={d.production} today={d.today} />)
  if (d.stock && lead !== 'chemicals') small.push(<ChemicalsTile key="chemicals" stock={d.stock} />)
  const columns = small.length > 4 ? Math.ceil(small.length / 2) : small.length

  return (
    <div className="space-y-4">
      <Reveal className={cn('dash-row', lead && 'dash-row-lead')}>
        {lead && (
          <div className="grid min-w-0">
            {lead === 'money' && d.money && <MoneyHero money={d.money} />}
            {lead === 'sales' && d.sales && <SalesTile sales={d.sales} today={d.today} hero />}
            {lead === 'parts' && d.jobwork && <PartsTile jw={d.jobwork} production={d.production} today={d.today} />}
            {lead === 'production' && d.production && <ProductionTile production={d.production} today={d.today} />}
            {lead === 'chemicals' && d.stock && <ChemicalsTile stock={d.stock} />}
          </div>
        )}
        <AttentionTile items={d.attention} />
      </Reveal>
      {d.jobwork && lead !== 'parts' && (
        <Reveal index={1}><PartsTile jw={d.jobwork} production={lead === 'production' ? undefined : d.production} today={d.today} /></Reveal>
      )}
      {small.length > 0 && (
        <Reveal index={2} className="dash-row dash-row-small" style={{ ['--tiles' as string]: columns } as CSSProperties}>{small}</Reveal>
      )}
    </div>
  )
}

function BoardSkeleton() {
  return (
    <div className="dash-skeleton space-y-4" aria-busy="true" aria-label="Loading the home screen">
      <div className="dash-row dash-row-lead"><Skeleton className="h-[400px] rounded-[20px]" /><Skeleton className="h-[400px] rounded-[20px]" /></div>
      <Skeleton className="h-[230px] rounded-[20px]" />
      <div className="dash-row dash-row-small">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[250px] rounded-[20px]" />)}</div>
    </div>
  )
}

/* -------------------------------------------------------------- shared pieces */

const MARK = { color: 'var(--dash-mark)' }

const PERM_BY_PATH = new Map(MENU.flatMap((g) => g.items).flatMap((i) => (i.perm ? [[i.path, i.perm] as const] : [])))

/** Whether the user may open a screen, by the permission the menu asks for it. A tile never links to a screen that would refuse them. */
function useMayOpen() {
  const { can } = useSession()
  return (to: string) => {
    const perm = PERM_BY_PATH.get(to.split('?')[0] ?? to)
    return !perm || can(perm)
  }
}

/** The heading of a tile; with `to` the heading itself opens the full list. */
function TileTitle({ id, to, children }: { id: string; to?: string; children: ReactNode }) {
  const may = useMayOpen()
  return (
    <h2 id={id} className="text-label-md text-text-strong-950">
      {to && may(to) ? (
        <Link to={to} className="dash-focus group -mx-1 inline-flex items-center gap-0.5 rounded px-1">
          {children}
          <RiArrowRightSLine className="size-5 text-text-soft-400 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
        </Link>
      ) : children}
    </h2>
  )
}

/** The link at the foot of a tile to the screen with the full detail. */
function TileLink({ to, children }: { to: string; children: ReactNode }) {
  const may = useMayOpen()
  if (!may(to)) return null
  return (
    <div className="mt-auto pt-4">
      <Link to={to} className="dash-focus group -mx-1 inline-flex items-center gap-1 rounded px-1 text-paragraph-sm font-medium" style={MARK}>
        {children}
        <RiArrowRightLine className="size-4 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
      </Link>
    </div>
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

/* ------------------------------------------------------------- needs attention */

const SHOWN_FIRST = 5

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
      <Link to={item.to} title={item.info?.name || undefined} className="dash-rowlink dash-focus flex items-start gap-3 px-6 py-2.5">
        <span className={cn('mt-px flex size-7 shrink-0 items-center justify-center rounded-full', tone.chip)} aria-hidden="true">
          <Icon className="size-4" style={{ color: tone.color }} />
        </span>
        <span className="min-w-0 flex-1 pt-0.5 text-[0.9375rem] leading-[1.4rem] text-text-strong-950">
          <span className="sr-only">{toneWord(item.tone)}: </span>
          {attentionSentence(item)}
        </span>
        <RiArrowRightSLine className="dash-chevron mt-1 size-5 shrink-0 text-text-soft-400 opacity-60" aria-hidden="true" />
      </Link>
    </li>
  )
}

/**
 * What to do first, as sentences, most pressing first. Each row opens its list already filtered.
 * Every row is in the list. With more than fit, the list scrolls inside the tile, which keeps the height of the tile beside it.
 */
function AttentionTile({ items }: { items: AttentionItem[] }) {
  const id = useId()
  const live = items.filter((i) => i.count > 0)
  const scrolls = live.length > SHOWN_FIRST
  return (
    <section className={cn('dash-tile flex flex-col !px-0 !pb-2', scrolls && 'min-h-[388px]')} aria-labelledby={`${id}-title`}>
      <div className="flex items-baseline justify-between gap-3 px-6 pb-2">
        <h2 id={`${id}-title`} className="text-label-lg text-text-strong-950">Needs attention</h2>
        {scrolls && <span className="text-paragraph-sm tabular-nums text-text-sub-600">{live.length} items</span>}
      </div>
      {live.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-6 pt-4 text-center">
          <RiCheckboxCircleFill className="size-9" style={{ color: 'var(--success-base)' }} aria-hidden="true" />
          <p className="text-paragraph-md text-text-sub-600">All clear.</p>
        </div>
      ) : scrolls ? (
        <div className="relative min-h-0 flex-1">
          <ul tabIndex={0} aria-labelledby={`${id}-title`} className="dash-scroll dash-focus absolute inset-0 m-0 list-none overflow-y-auto p-0 pb-6">
            {live.map((item) => <AttentionRow key={item.key} item={item} />)}
          </ul>
        </div>
      ) : (
        <ul className="m-0 list-none p-0">{live.map((item) => <AttentionRow key={item.key} item={item} />)}</ul>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ money (hero) */

function Owe({ title, to, side, who, max, delay }: { title: string; to: string; side: OpenSide; who: 'customers' | 'suppliers'; max: number; delay: number }) {
  const late = num(side.overdue)
  return (
    <Link to={to} className="dash-focus group -m-2 block rounded-xl p-2">
      <div className="flex items-center gap-0.5 text-paragraph-sm text-text-sub-600">
        {title}
        <RiArrowRightSLine className="size-5 text-text-soft-400 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
      </div>
      <div className="mt-0.5 text-title-h5 font-semibold tabular-nums text-text-strong-950">{rupees(num(side.total))}</div>
      <div className="mt-2.5"><OweBar value={num(side.total)} late={late} max={max} delay={delay} /></div>
      <p className="mt-2.5 flex items-start gap-1.5 text-paragraph-sm text-text-sub-600">
        {late > 0 && <RiTimeFill className="mt-0.5 size-4 shrink-0" style={{ color: 'var(--dash-late)' }} aria-hidden="true" />}
        <span>{lateLine(side, who)}</span>
      </p>
    </Link>
  )
}

/** The owner's first number: money in hand, where it has been heading, and who has to pay whom. */
function MoneyHero({ money }: { money: MoneySection }) {
  const id = useId()
  const r = money.receivable
  const p = money.payable
  const max = Math.max(num(r?.total), num(p?.total))
  const points = (money.daily ?? []).map((x) => ({ date: x.date, value: num(x.balance) }))
  return (
    <section className="dash-tile dash-ink flex flex-col" aria-labelledby={id}>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
        <div className="min-w-0">
          <TileTitle id={id} to="/accounts/bank">Accounts</TileTitle>
          <RollingNumber text={rupees(num(money.total))} className="dash-hero-number mt-3 block text-text-strong-950" />
          {points.length > 1 && <p className="mt-1 text-paragraph-md text-text-sub-600">{balanceTrend(money.daily)}</p>}
        </div>
        {points.length > 1 && (
          <BalanceLine className="min-w-[140px] flex-1" points={points} format={rupees} caption={`Cash and bank balance at the end of each day, last ${points.length} days`} />
        )}
      </div>
      {(r || p) && (
        <div className="mt-auto pt-6">
          <div className="grid gap-x-8 gap-y-5 border-t border-stroke-soft-200 pt-5 sm:grid-cols-2">
            {r && <Owe title="Customers have to pay us" to="/reports/outstanding" side={r} who="customers" max={max} delay={500} />}
            {p && <Owe title="We have to pay suppliers" to="/reports/outstanding?side=P" side={p} who="suppliers" max={max} delay={620} />}
          </div>
        </div>
      )}
    </section>
  )
}

/** Money as a small tile, for a role whose first tile is something else. */
function MoneyTile({ money }: { money: MoneySection }) {
  const id = useId()
  const r = money.receivable
  if (!r) {
    return (
      <section className="dash-tile flex flex-col" aria-labelledby={id}>
        <TileTitle id={id}>Accounts</TileTitle>
        <p className="dash-number mt-2 text-text-strong-950">{rupees(num(money.total))}</p>
        <Sub className="mt-1">{balanceTrend(money.daily)}</Sub>
        <TileLink to="/accounts/bank">Bank book</TileLink>
      </section>
    )
  }
  const late = num(r.overdue)
  return (
    <section className="dash-tile flex flex-col" aria-labelledby={id}>
      <TileTitle id={id}>Customers have to pay us</TileTitle>
      <p className="dash-number mt-2 text-text-strong-950">{rupees(num(r.total))}</p>
      <Sub className="mt-1">{late > 0 ? <Status kind="warn">{lateLine(r, 'customers')}</Status> : lateLine(r, 'customers')}</Sub>
      <TileLink to="/reports/outstanding">Customer-wise details</TileLink>
    </section>
  )
}

/* ------------------------------------------------------------------------ sales */

function SalesTile({ sales, today, hero }: { sales: SalesSection; today: string; hero?: boolean }) {
  const id = useId()
  const month = num(sales.month.value)
  const days = sales.daily.map((x) => ({ date: x.date, value: num(x.value), note: plural(x.count, 'bill', 'bills') }))
  const compare = salesCompare(sales)
  return (
    <section className={cn('dash-tile flex flex-col', hero && 'dash-ink')} aria-labelledby={id}>
      <TileTitle id={id} to={hero ? '/reports/sales-register' : undefined}>Sales this month</TileTitle>
      {hero
        ? <RollingNumber text={rupees(month)} className="dash-hero-number mt-3 block text-text-strong-950" />
        : <p className="dash-number mt-2 text-text-strong-950">{rupees(month)}</p>}
      {compare && <Sub className={cn('mt-1', hero && '!text-paragraph-md')}>{compare}</Sub>}
      <DayBars className={hero ? 'mt-8' : 'mt-5'} height={hero ? 120 : 72} days={days} todayIso={today} splitIso={`${today.slice(0, 8)}01`} format={rupees}
        caption={`Sales each day, last ${days.length} days`} hoverTarget />
      <Sub className="mt-3">{salesToday(sales, today)}</Sub>
      {!hero && <TileLink to="/reports/sales-register">All sales</TileLink>}
    </section>
  )
}

/* --------------------------------------------------------------- customer parts */

/** Whose parts are lying here and for how long, against the day limit; then the day's movement in one line. */
function PartsTile({ jw, production, today }: { jw: JobWorkSection; production?: ProductionSection; today: string }) {
  const id = useId()
  const status = partsStatus(jw)
  const describe = (f: JobWorkSection['flagged'][number]) => flaggedLine(f.days, f.days_left)
  return (
    <section className="dash-tile dash-tint flex flex-col" aria-labelledby={id}>
      <TileTitle id={id} to="/gate/pending-challans">Customer stock with us</TileTitle>
      {jw.challans === 0 ? (
        <Sub className="mt-3 !text-paragraph-md">{partsCount(jw)}</Sub>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-title-h5 font-semibold text-text-strong-950">{partsCount(jw)}</p>
            {/* When a customer is flagged, the row under the line says it with the name; the summary would only repeat it. */}
            {status && jw.flagged.length === 0 && (
              <p className="text-paragraph-md text-text-sub-600">
                {jw.over_limit > 0 ? <Status kind="over">{status}</Status> : jw.near_limit > 0 ? <Status kind="warn">{status}</Status> : <Status kind="good">{status}</Status>}
              </p>
            )}
          </div>
          <div className="mt-5">
            <DayLine calm={jw.calm} calmText={jw.calm ? calmLabel(jw.calm) : null} calmShort={jw.calm ? plural(jw.calm.challans, 'challan', 'challans') : null} flagged={jw.flagged} limit={jw.limit_days} warn={jw.warn_days} describe={describe}
              caption={`How old the customer stock is, against the ${jw.limit_days}-day limit`} />
          </div>
          {jw.flagged.length > 0 && (
            <ul className="m-0 mt-3 list-none p-0">
              {jw.flagged.map((f) => (
                <li key={f.party}>
                  <Link to={`/gate/pending-challans?party=${f.party}&min_age=${jw.warn_days}`} title={f.name}
                    className="dash-rowlink dash-focus -mx-2 flex items-start gap-2 rounded-lg px-2 py-1.5 text-paragraph-sm">
                    <Status kind={f.over ? 'over' : 'warn'} className="min-w-0 flex-1">
                      <span className="font-medium text-text-strong-950">{f.name}</span>
                      <span className="text-text-sub-600">: {describe(f)}.{f.challans > 1 ? ` ${flaggedMore(f.challans, f.over)}` : ''}</span>
                    </Status>
                    <RiArrowRightSLine className="dash-chevron size-5 shrink-0 text-text-soft-400 opacity-60" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {jw.flagged_more > 0 && <Sub className="mt-1">and {plural(jw.flagged_more, 'more customer', 'more customers')}</Sub>}
        </>
      )}
      <div className="mt-auto pt-4">
        <Sub className="border-t border-[var(--dash-tint-line)] pt-4">{movement(jw, production, today)}</Sub>
      </div>
    </section>
  )
}

/* ----------------------------------------------------------------------- target */

function TargetTile({ target }: { target: DespatchSection }) {
  const id = useId()
  const state = targetState(target)
  const month = monthName(target.month)
  const done = num(target.achieved_pct)
  const due = target.due_pct === null ? null : num(target.due_pct)
  return (
    <section className="dash-tile flex flex-col" aria-labelledby={id}>
      <TileTitle id={id}>{month} target</TileTitle>
      {state === 'none' ? (
        <>
          <Sub className="mt-3 !text-paragraph-md">No target entered for {month}.</Sub>
          <TileLink to="/despatch/schedules">Enter target</TileLink>
        </>
      ) : (
        <>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-text-strong-950">
            <span className="dash-number">{Math.round(done)}%</span>
            <span className="text-paragraph-md text-text-sub-600">despatched</span>
          </p>
          <p className="mt-1 text-paragraph-sm text-text-strong-950">
            <Status kind={state === 'behind' ? 'warn' : 'good'}>{TARGET_WORDS[state]}</Status>
          </p>
          <div className="mt-5">
            <TargetBar donePct={done} duePct={state === 'met' ? null : due} dueLabel="Target till today"
              label={`${Math.round(done)}% of the ${month} target is despatched.${due !== null ? ` The target till today was ${Math.round(due)}%.` : ''}`} />
          </div>
          <Sub className="mt-3">{targetLine(target)}{state === 'behind' && target.behind ? ` ${targetBehind(target.behind.name)}` : ''}</Sub>
          <TileLink to="/despatch/schedule-performance">Full report</TileLink>
        </>
      )}
    </section>
  )
}

/* --------------------------------------------------------------------- rejected */

function RejectedTile({ production, today }: { production: ProductionSection; today: string }) {
  const id = useId()
  const made = num(production.month.made)
  const pct = num(production.month.rej_pct)
  // A few rejected pieces in a big month round to 0.0%: that is still not "no rejection".
  const some = num(production.month.rejected) > 0
  // Share rejected each day, so a busy day and a quiet day can be compared fairly.
  const days = production.series.map((x) => {
    const m = num(x.made)
    const r = num(x.rejected)
    const word = unitWord(production.unit, m)
    return { date: x.date, value: m > 0 ? (r / m) * 100 : 0, note: m > 0 ? `${whole(r)} out of ${whole(m)}${word ? ` ${word}` : ''}` : 'no production' }
  })
  const drawn = days.some((x) => x.value > 0)
  return (
    <section className="dash-tile flex flex-col" aria-labelledby={id}>
      <TileTitle id={id}>Rejected this month</TileTitle>
      {made <= 0 ? (
        <Sub className="mt-3 !text-paragraph-md">No production yet this month.</Sub>
      ) : (
        <>
          <p className="dash-number mt-2 text-text-strong-950">{some && pct === 0 ? 'Under 0.1%' : `${pct.toFixed(1)}%`}</p>
          <Sub className="mt-1">{rejectedLine(some && pct === 0 ? 0.01 : pct, production.unit)}</Sub>
          {drawn && (
            <DayBars className="mt-5" height={72} days={days} todayIso={today} splitIso={`${today.slice(0, 8)}01`} format={(n) => `${n.toFixed(1)}% rejected`}
              caption={`Rejection percentage each day, last ${days.length} days`} />
          )}
          {production.top_reason && some && <Sub className="mt-3">Main reason: {stop(production.top_reason)}</Sub>}
        </>
      )}
      <TileLink to="/quality/rejection-analysis">See reasons</TileLink>
    </section>
  )
}

/* ------------------------------------------------------------------- production */

/** The shop floor's first tile: what was processed today, with the last two weeks behind it. */
function ProductionTile({ production, today }: { production: ProductionSection; today: string }) {
  const id = useId()
  const made = num(production.today.made)
  const rejected = num(production.today.rejected)
  const last = production.last_day
  const days = production.series.map((x) => ({ date: x.date, value: num(x.made), note: `${whole(num(x.rejected))} rejected` }))
  const amount = (n: number) => `${whole(n)}${unitWord(production.unit, n) ? ` ${unitWord(production.unit, n)}` : ''}`
  return (
    <section className="dash-tile dash-ink flex flex-col" aria-labelledby={id}>
      <TileTitle id={id} to="/production/register">Processed today</TileTitle>
      <p className="mt-3 flex flex-wrap items-baseline gap-x-3 text-text-strong-950">
        <RollingNumber text={whole(made)} className="dash-hero-number" />
        {unitWord(production.unit, made) && <span className="text-paragraph-md text-text-sub-600">{unitWord(production.unit, made)}</span>}
      </p>
      <Sub className="mt-1 !text-paragraph-md">
        {made > 0
          ? (rejected > 0 ? `Rejected: ${whole(rejected)}.` : 'No rejection today.')
          : last ? `No production yet today. ${onDay(last.date, today)}: ${amount(num(last.made))} processed.` : 'No production yet today.'}
      </Sub>
      <DayBars className="mt-8" height={120} days={days} todayIso={today} format={amount} caption={`Production each day, last ${days.length} days`} />
    </section>
  )
}

/* -------------------------------------------------------------------- chemicals */

/** Stands in for a link when the user may not open the screen behind it. */
const PlainRow = ({ children, className, title }: { children: ReactNode; className?: string; title?: string; to?: string }) => (
  <div className={className} title={title}>{children}</div>
)

function ChemicalsTile({ stock }: { stock: StockSection }) {
  const id = useId()
  const may = useMayOpen()
  const Wrap = may('/masters/items') ? Link : PlainRow
  const more = stock.low_count - stock.low.length
  return (
    <section className="dash-tile flex flex-col" aria-labelledby={id}>
      <TileTitle id={id}>Low stock items</TileTitle>
      {stock.low.length === 0 ? (
        <>
          <p className="mt-3 text-paragraph-md text-text-sub-600">
            {stock.configured > 0 ? <Status kind="good">All items are above minimum stock.</Status> : 'Minimum stock is not set for any item.'}
          </p>
          {stock.configured > 0 ? <TileLink to="/reports/stock">All stock</TileLink> : <TileLink to="/masters/items">Set minimum stock</TileLink>}
        </>
      ) : (
        <>
          <ul className="m-0 mt-3 list-none space-y-4 p-0">
            {stock.low.map((row) => (
              <li key={row.item}>
                <Wrap to={`/masters/items?q=${encodeURIComponent(row.code)}`} className="dash-focus block rounded-lg" title={row.name}>
                  <p className="truncate text-paragraph-sm font-medium text-text-strong-950">{row.name}</p>
                  <div className="mt-2"><LevelBar pct={num(row.pct)} /></div>
                  <Sub className="mt-1.5">{stockLine(row)}</Sub>
                </Wrap>
              </li>
            ))}
          </ul>
          {more > 0 && <Sub className="mt-3">and {whole(more)} more</Sub>}
          <TileLink to="/reports/stock">All stock</TileLink>
        </>
      )}
    </section>
  )
}
