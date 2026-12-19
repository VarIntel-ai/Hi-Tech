/**
 * Home screen. One request (GET /home/) brings every section the user may see.
 *
 * The page is read at three volumes. Loudest: one line under the greeting that says how the day stands, then the
 * month's sales (figure, target and the days as bars) beside "Needs attention". Quieter: Money, the plant, and what
 * to keep an eye on, one card each, with groups inside set apart by space and not by more boxes. Quietest: every
 * section that has nothing to say is one line in a short list at the foot of the page, so a healthy plant is not
 * shown empty cards and a new company is not shown rows of zeros.
 *
 * Rules for this screen: plain words (story.ts writes every sentence); nothing smaller than 14px; one blue for
 * marks, and red and amber kept for trouble and always beside an icon and words; a list shows its first rows and
 * opens on request; an amount is written the short way (₹46.1 lakh) with the full figure in its tooltip.
 */
import {
  RiAddLine, RiAlertFill, RiCloseLine, RiEyeLine, RiArrowDownLine, RiArrowRightSLine, RiArrowUpLine, RiBox3Line, RiCheckboxCircleFill, RiContactsBook3Line, RiInboxArchiveLine,
  RiInformationLine, RiReceiptLine, RiRecordCircleLine, RiRefreshLine, RiShoppingCart2Line, RiStackLine, RiSubtractLine, RiTimeFill,
} from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { Reveal, Skeleton } from '../../components/motion'
import { Button, ButtonLink, cn, ErrorBanner, Select } from '../../components/ui'
import { today as localToday } from '../../format'
import { HomeAccess, sectionOrder, useBillingFirst, useHomeCan, usePreview, type PreviewRole, type SectionKey } from './access'
import { BillingDesk } from './billing'
import { DayBars, Meter } from './pieces'
import { financeIdle, isFresh, jobworkIdle, nothingShown, productionIdle, quietRows, salesIdle, stockIdle, customersIdle, type QuietRow } from './quiet'
import { GlobalSearch } from './search'
import { MoneySection, PlantSection, WatchSection } from './sections'
import { MoreLink, Section, Status, useMayOpen, useShowAll } from './shared'
import {
  attentionSentence, attentionTally, greeting, headline, longDate, monthName, num, onDay, plural, rupees, salesChange, salesCompare, salesTarget, salesToday,
  shortRupees, TARGET_WORDS, targetBasis, targetPace, targetPct, toneWord, unitWord, whole,
} from './story'
import type { AttentionItem, HomeData, ProductionSection, SalesSection, Tone } from './types'

/** Home data as the server sends it while a role is previewed (?as_role=). */
type HomeFeed = HomeData & { preview?: { role: PreviewRole; permissions: string[] } }
interface RoleRow { id: number; name: string; users: number }

/* ---------------------------------------------------------------------- screen */

export function Dashboard() {
  const { user, can } = useSession()
  // An administrator who may see the roles can look at the home screen as any role sees it (?as_role=<id>).
  const mayPreview = can('auth.view_user')
  const [params, setParams] = useSearchParams()
  const asRole = mayPreview ? params.get('as_role') ?? '' : ''
  const setRole = (id: string) => setParams((p) => { const next = new URLSearchParams(p); if (id) next.set('as_role', id); else next.delete('as_role'); return next }, { replace: true })
  const home = useQuery({
    queryKey: ['/home', asRole],
    queryFn: () => api<HomeFeed>(asRole ? `/home/?as_role=${encodeURIComponent(asRole)}` : '/home/'),
    refetchInterval: 60_000, refetchOnWindowFocus: true,
  })
  const d = home.data
  const preview = d?.preview ?? null
  // The person's first name, or else their login name with a capital letter ("admin" becomes "Admin").
  const login = user?.username?.trim() ?? ''
  const name = user?.first_name?.trim() || (login ? login.charAt(0).toUpperCase() + login.slice(1) : '')
  return (
    <HomeAccess role={preview?.role ?? null} permissions={preview?.permissions ?? null}>
      <div className="dash-board mx-auto min-w-0 max-w-[1200px]" data-home-ready={d ? '' : undefined}>
        <div className="relative z-20 flex flex-wrap items-center gap-x-3 gap-y-3">
          <p className="text-paragraph-sm text-text-sub-600">{longDate(d?.today ?? localToday())}</p>
          <UpdatedButton at={home.dataUpdatedAt} fetching={home.isFetching} failed={Boolean(home.error && d)} onRefresh={() => void home.refetch()} />
          {/* Search and the two buttons need about 460px. With less than that beside the date they take a row of their own. */}
          <div className="flex flex-[1_1_460px] flex-wrap items-center justify-end gap-2">
            <GlobalSearch className="min-w-[220px] flex-1 sm:max-w-[400px]" />
            <QuickActions />
          </div>
        </div>

        <header className="mt-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <h1 className="dash-h1">{greeting(new Date().getHours())}{name ? `, ${name}` : ''}</h1>
            {d && !(nothingShown(d) && !d.attention.some((i) => i.count > 0)) && !isFresh(d) && <Headline items={d.attention} />}
          </div>
          {mayPreview && <RolePicker value={asRole} onChange={setRole} you={name} />}
        </header>

        {preview && <PreviewBanner role={preview.role} onExit={() => setRole('')} />}

        <div className={preview ? 'mt-6' : 'mt-8'}>
          {/* With figures already on screen a failed refresh is only a quiet note beside the time; the banner is for a first load that failed. */}
          {!d && <ErrorBanner error={home.error} />}
          {!d && !home.error && <BoardSkeleton />}
          {d && <Board d={d} />}
        </div>
      </div>
    </HomeAccess>
  )
}

/** "New order" and "New bill", each only for whoever may (the previewed role, while previewing). */
function QuickActions() {
  const can = useHomeCan()
  return (
    <div className="flex gap-2">
      {can('sales.add_customerorder') && <ButtonLink to="/sales/orders/new" icon={RiShoppingCart2Line}>New order</ButtonLink>}
      {can('sales.add_salesinvoice') && <ButtonLink tone="primary" to="/sales/invoices/new" icon={RiAddLine}>New bill</ButtonLink>}
    </div>
  )
}

/** "Preview as": the administrator's own view, or the home screen of any role. */
function RolePicker({ value, onChange, you }: { value: string; onChange: (id: string) => void; you: string }) {
  const roles = useQuery({ queryKey: ['/users/roles'], queryFn: () => api<RoleRow[]>('/users/roles/'), staleTime: 5 * 60_000 })
  // "My view" is the Select's empty choice (an item may not have an empty value of its own).
  const options = (roles.data ?? []).map((r) => ({ value: String(r.id), label: r.name }))
  return (
    <label className="flex items-center gap-2 text-paragraph-sm text-text-sub-600">
      <RiEyeLine className="size-[18px] shrink-0 text-text-soft-400" aria-hidden="true" />
      <span className="whitespace-nowrap">Preview as</span>
      <Select className="w-56" options={options} value={value} placeholder={you ? `My view (${you})` : 'My view'} onChange={onChange} aria-label="Preview the home screen as a role" disabled={roles.isLoading} />
    </label>
  )
}

/** Says plainly that this is someone else's view, and how to leave it. */
function PreviewBanner({ role, onExit }: { role: PreviewRole; onExit: () => void }) {
  return (
    <div className="dash-preview mt-6" role="status">
      <RiEyeLine className="size-5 shrink-0" style={{ color: 'var(--dash-mark)' }} aria-hidden="true" />
      <p className="min-w-0 flex-1 text-paragraph-sm text-text-sub-600">
        <span className="font-medium text-text-strong-950">Previewing the {role.name} home screen.</span>{' '}
        This is what someone with only this role sees. Only you see this preview; nothing changes for anyone.
      </p>
      <Button size="xsmall" icon={RiCloseLine} onClick={onExit}>Back to my view</Button>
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

export const TONE_ICON: Record<Tone, { icon: typeof RiAlertFill; color: string }> = {
  error: { icon: RiAlertFill, color: 'var(--dash-over)' },
  warning: { icon: RiTimeFill, color: 'var(--dash-warn)' },
  information: { icon: RiRecordCircleLine, color: 'var(--text-soft-400)' },
}

/** How the day stands, in one sentence under the greeting, with the count of each kind when there is more than one kind. */
function Headline({ items }: { items: AttentionItem[] }) {
  const tally = attentionTally(items)
  const first = tally[0]
  const Icon = first ? TONE_ICON[first.tone].icon : RiCheckboxCircleFill
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-paragraph-md text-text-sub-600">
      <Icon className="size-5 shrink-0" style={{ color: first ? TONE_ICON[first.tone].color : 'var(--success-base)' }} aria-hidden="true" />
      <span className="text-text-strong-950">{headline(items)}</span>
      {tally.length > 1 && <span>{tally.map((c) => c.text).join(' · ')}</span>}
    </p>
  )
}

/* ------------------------------------------------------------------------ board */

/** "Needs attention" rows the billing desk already shows as tiles; on the desk's own page they are not said twice. */
const ON_THE_DESK = new Set(['draft_invoices', 'packed_unbilled', 'einvoice_failed', 'einvoice_late'])

function Board({ d }: { d: HomeData }) {
  const preview = usePreview()
  const billingFirst = useBillingFirst() && Boolean(d.billing)
  const live = d.attention.filter((i) => i.count > 0 && !(billingFirst && ON_THE_DESK.has(i.key)))

  if (nothingShown(d) && live.length === 0) {
    return (
      <section className="dash-card flex flex-col items-center gap-3 py-10 text-center">
        <RiInformationLine className="size-9 text-text-soft-400" aria-hidden="true" />
        <p className="max-w-md text-paragraph-md text-text-sub-600">{preview ? `The home screen has nothing to show for ${preview.name}: this role may not see any of its sections.` : 'Nothing to show for your role yet. Ask the administrator for access to the screens you use.'}</p>
      </section>
    )
  }

  const quiet = quietRows(d)
  if (isFresh(d)) {
    return (
      <div className="dash-stack">
        <Reveal><Welcome /></Reveal>
        <Reveal index={1}><QuietList rows={quiet} fresh /></Reveal>
      </div>
    )
  }

  // A section with nothing to say is not drawn as a card: it is one line in the list at the foot of the page.
  const sales = d.sales && !salesIdle(d.sales) ? d.sales : undefined
  const finance = d.finance && !financeIdle(d.finance) ? d.finance : undefined
  const jobwork = d.jobwork && !jobworkIdle(d.jobwork) ? d.jobwork : undefined
  const production = d.production && !productionIdle(d.production) ? d.production : undefined
  const stock = d.stock && !stockIdle(d.stock) ? d.stock : undefined
  const customers = d.customers && !customersIdle(d.customers) ? d.customers : undefined

  // The headline: sales by day for whoever sees sales, else what the shop floor processed each day.
  const madeIsHero = !d.sales && Boolean(production)
  // The billing desk's own page opens on the desk, which has the day's bills, so the month's sales are not drawn again.
  const hero = billingFirst ? null : sales ? <SalesHero sales={sales} today={d.today} /> : madeIsHero && production ? <MadeHero production={production} today={d.today} /> : null
  const plant = Boolean(jobwork || production)
  // Below the headline the sections come in the order most useful to the role (money first for accounts, and so on).
  const sections: Partial<Record<SectionKey, ReactNode>> = {
    money: finance ? <MoneySection f={finance} today={d.today} /> : null,
    plant: plant ? <PlantSection jw={jobwork} production={production} today={d.today} showProcessed={!(madeIsHero && !jobwork)} /> : null,
    watch: stock || customers ? <WatchSection stock={stock} customers={customers} /> : null,
    billing: d.billing && !billingFirst ? <BillingDesk b={d.billing} today={d.today} /> : null,
  }
  const lower = sectionOrder(preview?.name).flatMap((key) => (sections[key] ? [[key, sections[key]] as const] : []))

  return (
    <div className="dash-stack">
      {billingFirst && d.billing && <Reveal><BillingDesk b={d.billing} today={d.today} /></Reveal>}
      {/* Read top to bottom: how the business is doing and what to do now; then money, the plant, what to keep an eye on. */}
      {(hero || live.length > 0) && (
        <Reveal className="dash-row">
          {hero && <div className={cn('grid', live.length > 0 ? 'dash-span-8' : 'dash-span-12')}>{hero}</div>}
          {live.length > 0 && <div className={cn('grid', hero ? 'dash-span-4' : 'dash-span-12')}><Attention items={live} beside={Boolean(hero)} /></div>}
        </Reveal>
      )}
      {lower.map(([key, node], i) => <Reveal key={key} index={i + 1}>{node}</Reveal>)}
      {quiet.length > 0 && <Reveal index={lower.length + 1}><QuietList rows={quiet} /></Reveal>}
    </div>
  )
}

function BoardSkeleton() {
  return (
    <div className="dash-skeleton dash-stack" aria-busy="true" aria-label="Loading the home screen">
      <div className="dash-row"><Skeleton className="dash-span-8 h-[320px] rounded-2xl" /><Skeleton className="dash-span-4 h-[320px] rounded-2xl" /></div>
      <Skeleton className="h-[200px] rounded-2xl" />
    </div>
  )
}

/* ------------------------------------------------------------------- headline */

/** The last day of the month of `iso` (yyyy-mm-dd). */
function monthEnd(iso: string) {
  const year = Number(iso.slice(0, 4))
  const month = Number(iso.slice(5, 7))
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${iso.slice(0, 8)}${String(last).padStart(2, '0')}`
}

/** A legend entry: a colour square and its words. */
const Key = ({ color, children }: { color: string; children: string }) => (
  <span className="inline-flex items-center gap-1.5 text-paragraph-sm text-text-sub-600">
    <span className="size-2.5 rounded-sm" style={{ background: color }} aria-hidden="true" />
    {children}
  </span>
)

/** The month's sales: the figure, how it compares, where it stands against the target, and each day as a bar. */
function SalesHero({ sales, today }: { sales: SalesSection; today: string }) {
  const month = num(sales.month.value)
  const change = salesChange(sales)
  const Arrow = change?.up ? RiArrowUpLine : RiArrowDownLine
  const days = sales.daily.map((x) => ({ date: x.date, value: num(x.value), note: plural(x.count, 'bill', 'bills') }))
  return (
    <Section title="Sales" to="/reports/sales-register" link="All sales">
      <div className="dash-card flex flex-1 flex-col">
        <div className="flex flex-wrap items-start justify-between gap-x-12 gap-y-6">
          <div className="min-w-0">
            <p className="text-paragraph-sm text-text-sub-600">This month</p>
            <p className="dash-figure mt-1" title={`${rupees(month)}. ${salesCompare(sales) ?? ''}`.trim()}>{shortRupees(month)}</p>
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-paragraph-sm text-text-sub-600">
              {change && (
                <span className="inline-flex items-center gap-1 font-medium text-text-strong-950" title={salesCompare(sales) ?? undefined}>
                  {change.up !== null && <Arrow className="size-4" style={{ color: change.up ? 'var(--success-base)' : 'var(--dash-warn)' }} aria-hidden="true" />}
                  {change.text}
                </span>
              )}
              <span>{salesToday(sales, today)}</span>
            </p>
          </div>
          <Target sales={sales} today={today} />
        </div>
        <DayBars className="mt-auto pt-8" height={132} days={days} todayIso={today} splitIso={`${today.slice(0, 8)}01`} format={rupees}
          caption={`Sales each day, last ${days.length} days`} hoverTarget />
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          <Key color="var(--dash-mark-soft)">Last month</Key>
          <Key color="var(--dash-mark)">This month</Key>
          <Key color="var(--dash-mark-strong)">Today</Key>
        </div>
      </div>
    </Section>
  )
}

/** This month's target: the share reached on one thin bar, with a tick where the month should stand by today. */
function Target({ sales, today }: { sales: SalesSection; today: string }) {
  const month = monthName(Number(today.slice(5, 7)))
  const view = salesTarget(sales)
  if (!view) {
    return (
      <div className="dash-target">
        <p className="text-paragraph-sm text-text-sub-600">{month} target</p>
        <p className="mt-1 text-label-md text-text-strong-950">Not set yet</p>
        <p className="mt-1 text-paragraph-sm text-text-sub-600">Set after a full month of sales</p>
      </div>
    )
  }
  const pace = targetPace(view, monthEnd(today))
  const words = `${targetPct(view)} of the ${month} target achieved; ${Math.round(view.duePct)}% was due by today. ${targetBasis(sales)} ${pace}`.trim()
  return (
    <div className="dash-target" title={`${words}${view.state === 'met' ? '' : ' The tick on the bar is the target till today.'}`}>
      <p className="flex items-baseline justify-between gap-3 text-paragraph-sm text-text-sub-600">
        <span>{month} target</span>
        <span><span className="text-label-md tabular-nums text-text-strong-950">{targetPct(view)}</span> of {shortRupees(view.target)}</span>
      </p>
      <Meter className="mt-3" total={100} parts={[{ value: Math.min(view.donePct, 100), color: 'var(--dash-mark)' }]} tick={view.state === 'met' ? null : view.duePct} />
      <p className="mt-3 flex flex-wrap items-start gap-x-3 gap-y-1 text-paragraph-sm text-text-sub-600">
        <Status kind={view.state === 'behind' ? 'warn' : 'good'} className="font-medium text-text-strong-950">{TARGET_WORDS[view.state]}</Status>
        {pace && <span>{pace}</span>}
      </p>
      <span className="sr-only">{Math.round(view.duePct)}% of the target was due by today. {targetBasis(sales)}</span>
    </div>
  )
}

/** For someone who sees production but not sales: what was processed today, and each day as a bar. */
function MadeHero({ production, today }: { production: ProductionSection; today: string }) {
  const made = num(production.today.made)
  const rejected = num(production.today.rejected)
  const last = production.last_day
  const amount = (n: number) => `${whole(n)}${unitWord(production.unit, n) ? ` ${unitWord(production.unit, n)}` : ''}`
  const days = production.series.map((x) => ({ date: x.date, value: num(x.made), note: `${whole(num(x.rejected))} rejected` }))
  return (
    <Section title="Production" to="/production/register" link="Register">
      <div className="dash-card flex flex-1 flex-col">
        <p className="text-paragraph-sm text-text-sub-600">Processed today</p>
        <p className="dash-figure mt-1">{amount(made)}</p>
        <p className="mt-2 text-paragraph-sm text-text-sub-600">
          {made > 0
            ? (rejected > 0 ? `Rejected today: ${whole(rejected)}` : 'No rejection today')
            : last ? `${onDay(last.date, today)}: ${whole(num(last.made))}` : 'No production yet today'}
        </p>
        <DayBars className="mt-auto pt-8" height={132} days={days} todayIso={today} format={amount} caption={`Production each day, last ${days.length} days`} />
      </div>
    </Section>
  )
}

/* ------------------------------------------------------------- needs attention */

export function AttentionRow({ item }: { item: AttentionItem }) {
  const tone = TONE_ICON[item.tone] ?? TONE_ICON.information
  const Icon = tone.icon
  return (
    <li>
      <Link to={item.to} title={item.info?.name || undefined} className="dash-rowlink dash-focus flex items-start gap-3 py-2.5">
        <Icon className="mt-0.5 size-[18px] shrink-0" style={{ color: tone.color }} aria-hidden="true" />
        <span className="dash-row-text min-w-0 flex-1 text-paragraph-sm text-text-strong-950">
          <span className="sr-only">{toneWord(item.tone)}: </span>
          {attentionSentence(item)}
        </span>
        <RiArrowRightSLine className="dash-chevron mt-0.5 size-[18px] shrink-0 text-text-soft-400" aria-hidden="true" />
      </Link>
    </li>
  )
}

/** What to do first, most pressing first. Each row opens its list already filtered. The first rows show; one button opens the rest. */
function Attention({ items, beside }: { items: AttentionItem[]; beside: boolean }) {
  const list = useShowAll(items, beside ? 6 : 8)
  return (
    <Section title="Needs attention" note={whole(items.length)}>
      <div className="dash-card dash-card-list flex-1">
        <ul id={list.id} className={cn('dash-list', !beside && 'dash-list-2')}>
          {list.shown.map((item) => <AttentionRow key={item.key} item={item} />)}
        </ul>
        {list.toggle}
      </div>
    </Section>
  )
}

/* ------------------------------------------------------------- nothing to show */

/** Sections with nothing to say, one line each: what it is, the line, and the way to its full list. */
function QuietList({ rows, fresh }: { rows: QuietRow[]; fresh?: boolean }) {
  return (
    <Section title={fresh ? 'What will show here' : 'Nothing to report'}>
      <ul className="dash-quiet">
        {rows.map((r) => (
          <li key={r.key} className="dash-quiet-row">
            {r.good
              ? <RiCheckboxCircleFill className="mt-0.5 size-[18px] shrink-0" style={{ color: 'var(--success-base)' }} aria-hidden="true" />
              : <RiSubtractLine className="mt-0.5 size-[18px] shrink-0 text-text-soft-400" aria-hidden="true" />}
            <span className="dash-quiet-name">{r.name}</span>
            <span className="min-w-0 flex-1 text-paragraph-sm text-text-sub-600">{r.text}</span>
            <MoreLink to={r.to}>{r.link}</MoreLink>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** A new company's first morning: a few words of welcome and the first things to enter, each only if the user may. */
function Welcome() {
  const can = useHomeCan()
  const may = useMayOpen()
  const steps = [
    { to: '/masters/parties', ok: may('/masters/parties'), icon: RiContactsBook3Line, title: 'Add your customers', text: 'Names, GSTIN and payment terms.' },
    { to: '/masters/items', ok: may('/masters/items'), icon: RiStackLine, title: 'Add your items', text: 'Parts, rates and minimum stock.' },
    { to: '/gate/receipts', ok: may('/gate/receipts'), icon: RiInboxArchiveLine, title: 'Receive customer material', text: 'The first job work challan.' },
    { to: '/sales/orders/new', ok: can('sales.add_customerorder'), icon: RiBox3Line, title: 'Take an order', text: 'What the customer wants, and by when.' },
    { to: '/sales/invoices/new', ok: can('sales.add_salesinvoice'), icon: RiReceiptLine, title: 'Make the first bill', text: 'Sales and the month\'s target start here.' },
  ].filter((s) => s.ok).slice(0, 4)
  return (
    <section className="dash-card dash-welcome" aria-labelledby="dash-welcome-title">
      <div className="max-w-xl">
        <h2 id="dash-welcome-title" className="text-title-h6 font-semibold tracking-tight text-text-strong-950">Your dashboard is ready</h2>
        <p className="mt-2 text-paragraph-md text-text-sub-600">
          Sales, money and the plant show up here on their own as work is entered. Nothing needs setting up on this page.
          {steps.length > 0 ? ' A good place to start:' : ''}
        </p>
      </div>
      {steps.length > 0 && (
        <ol className="dash-steps">
          {steps.map((s, i) => (
            <li key={s.to}>
              <Link to={s.to} className="dash-step dash-focus group">
                <span className="dash-step-icon" aria-hidden="true"><s.icon className="size-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-label-sm text-text-strong-950"><span className="sr-only">Step {i + 1}: </span>{s.title}</span>
                  <span className="block text-paragraph-sm text-text-sub-600">{s.text}</span>
                </span>
                <RiArrowRightSLine className="size-5 shrink-0 text-text-soft-400 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
