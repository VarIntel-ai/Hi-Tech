/**
 * The management dashboard: one page for the MD, CEO and management. It is built around the questions an owner asks:
 *   Am I selling enough?  Am I making money?  Is money coming in?  Is the plant making good parts?
 *   Which customers matter, and is anyone leaving?  What needs me today?
 * Live figures come from two calls: the home feed (/home/, the same one the ERP home screen uses) and /home/management/
 * (a year of monthly sales, top customers, the age of what customers owe, and profit from the books). Both leave out what
 * the user may not see, and every card hides itself when its figures are missing. The plant figures from apps not
 * switched on yet (people, hangers, treatment plant) are sample data, marked as such, and open that app's preview.
 */
import {
  RiArrowLeftLine, RiArrowRightLine, RiArrowRightUpLine, RiErrorWarningLine, RiFundsLine,
  RiHandCoinLine, RiLineChartLine, RiLockLine, RiRefreshLine, RiShieldCheckLine, RiTeamLine, RiVipCrownLine, RiWaterFlashLine, RiWebcamLine,
} from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import type { CSSProperties, ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api/client'
import type { User } from '../../api/types'
import { useSession } from '../../auth/session'
import { FactoryBackdrop } from '../auth/Backdrop'
import { shortRupees } from '../home/story'
import type { AttentionItem, HomeData } from '../home/types'
import type { IconType } from '../launcher/apps'
import { JobWorkBoardLink } from './JobWorkBoard'
import { OwnerBoard } from './OwnerBoard'
import { Info } from './info'

/** Who gets the management dashboard: an administrator, or a role given its own right (core.view_management_dashboard),
 *  so a user can work every screen of the ERP and still not see it. */
export function isManagement(user: User | null, can: (perm: string) => boolean) {
  if (!user) return false
  return user.is_superuser || can('core.view_management_dashboard')
}

/** The job work board inside the dashboard: its API also needs sales invoices and job work receipts (jobwork_board.py). */
export function canJobWorkBoard(user: User | null, can: (perm: string) => boolean) {
  return isManagement(user, can) && (user!.is_superuser || (can('sales.view_salesinvoice') && can('gate.view_jobworkreceipt')))
}

interface ProfitPart { income: string; expense: string; net: string }
interface MgmtData {
  today: string
  fy: { start: string; name: string }
  months?: { month: string; value: string; last_year: string }[]
  top_customers?: { total: string; customers: number; rows: { party: number; name: string; value: string; share: string | null }[] }
  ageing?: Record<'not_due' | '0_30' | '31_60' | '61_90' | '91_plus', string>
  profit?: { month: ProfitPart; year: ProfitPart }
}

const LIVE = { refetchInterval: 60_000, refetchOnWindowFocus: true }
/** The home feed, shared with the owner board on the same page (one request, not two). */
export const useHome = () => useQuery({ queryKey: ['/home', ''], queryFn: () => api<HomeData>('/home/', { allUnits: true }), ...LIVE })
const useMgmt = () => useQuery({ queryKey: ['/home/management'], queryFn: () => api<MgmtData>('/home/management/', { allUnits: true }), ...LIVE })

const num = (v: string | number | null | undefined) => Number(v ?? 0) || 0
const rs = (v: string | number | null | undefined) => shortRupees(num(v))
const open = (items: AttentionItem[] | undefined) => (items ?? []).filter((i) => i.count > 0)
// Built from the date's own parts: new Date('2026-04-01') is UTC midnight, which is still March west of UTC.
const monthName = (iso: string, style: 'short' | 'long' = 'short') => {
  const [y, m] = iso.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: style })
}

/** This month against last month by the same date: +12, -8, or null when there is nothing to compare with. */
function vsLastMonth(d: HomeData | undefined) {
  const now = num(d?.sales?.month.value)
  const before = num(d?.sales?.prev_month_to_date.value)
  return before ? Math.round(((now - before) / before) * 100) : null
}

/** Where this month's sales stand against the target the ERP works out from the last three months. */
function pace(d: HomeData | undefined) {
  const t = d?.sales?.target
  if (!t || !d?.sales) return null
  const target = num(t.value)
  const sold = num(d.sales.month.value)
  const expected = (target * t.day) / t.days_in_month
  return { target, sold, pct: Math.round((sold / target) * 100), dayPct: Math.round((t.day / t.days_in_month) * 100), ahead: sold >= expected * 0.97 }
}

/* ------------------------------------------------------------------ the card on the apps screen */

export function ManagementCard() {
  const navigate = useNavigate()
  const home = useHome()
  const d = home.data
  const change = vsLastMonth(d)
  const receivable = d?.money?.receivable
  const made = d?.production?.month
  const urgent = open(d?.attention).filter((a) => a.tone === 'error').length
  return (
    <section className="lx-mgmt flex min-w-0 flex-col" style={{ '--tint': '124 82 220' } as CSSProperties}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-label-lg text-text-strong-950">Management dashboard</h2>
          <p className="text-paragraph-xs text-text-sub-600">For the MD, CEO and management</p>
        </div>
        <span className="lx-mgmt-icon"><RiLineChartLine className="size-5" /></span>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
        <Figure label="Sales this month" value={d?.sales ? rs(d.sales.month.value) : '—'}
          sub={change != null ? `${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}% on last month` : undefined} tone={change != null && change < 0 ? 'bad' : 'good'} loading={home.isLoading} />
        <Figure label="Due from customers" value={receivable ? rs(receivable.total) : '—'}
          sub={receivable ? (num(receivable.overdue) ? `${rs(receivable.overdue)} overdue` : 'Nothing overdue') : undefined}
          tone={receivable && num(receivable.overdue) ? 'bad' : 'good'} loading={home.isLoading} />
        <Figure label="Rejection this month" value={made?.rej_pct != null ? `${made.rej_pct}%` : '—'}
          sub={made ? `${num(made.made).toLocaleString('en-IN')} ${d?.production?.unit ?? ''} made`.trim() : undefined} tone="muted" loading={home.isLoading} />
        <Figure label="Needs you today" value={d ? String(urgent) : '—'}
          sub={d ? (urgent ? 'urgent items' : 'Nothing urgent') : undefined} tone={urgent ? 'bad' : 'good'} loading={home.isLoading} />
      </dl>
      <button type="button" onClick={() => navigate('/management')}
        className="lx-mgmt-go mt-auto flex h-11 w-full items-center justify-center gap-2 rounded-xl text-label-md">
        Open management dashboard <RiArrowRightLine className="size-4" />
      </button>
    </section>
  )
}

const TONE = { good: 'text-success-base', bad: 'text-error-base', warn: 'text-warning-base', muted: 'text-text-sub-600' }

function Figure({ label, value, sub, tone, loading }: { label: string; value: string; sub?: string; tone: keyof typeof TONE; loading?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-paragraph-xs text-text-sub-600">{label}</dt>
      <dd className="m-0">
        {loading ? <span className="mt-1 block h-5 w-20 animate-pulse rounded bg-bg-weak-50" /> : (
          <span className="block truncate text-label-lg tabular-nums text-text-strong-950">{value}</span>
        )}
        {sub && <span className={`block truncate text-paragraph-xs ${TONE[tone]}`}>{sub}</span>}
      </dd>
    </div>
  )
}

/* ------------------------------------------------------------------ the page */

export function ManagementDashboard() {
  const { company, user, can } = useSession()
  const home = useHome()
  const mgmt = useMgmt()
  const d = home.data
  const m = mgmt.data
  const loading = home.isLoading || mgmt.isLoading
  const updated = home.dataUpdatedAt ? new Date(home.dataUpdatedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : ''
  const refresh = () => { void home.refetch(); void mgmt.refetch() }

  return (
    <div className="lx-page login-page relative flex min-h-screen flex-col overflow-clip">
      <span aria-hidden className="pl-blob left-[6%] top-[10%] size-40 bg-[#7FD1C7]" />
      <span aria-hidden className="pl-blob bottom-[8%] right-[8%] size-52 bg-[#F8C96B]" style={{ animationDelay: '-4s' }} />
      <FactoryBackdrop />
      <div className="lx-head">
        <header className="mx-auto flex h-14 w-full max-w-[1236px] items-center justify-between gap-3 px-4 sm:px-8">
          <Link to="/apps" className="lx-info flex items-center gap-1.5 rounded-lg px-2 py-1 text-label-sm"><RiArrowLeftLine className="size-4" /> All apps</Link>
          <div className="flex items-center gap-3 text-paragraph-xs text-text-sub-600">
            {updated && <span>Updated {updated}</span>}
            <button type="button" onClick={refresh} aria-label="Refresh" title="Refresh" className="lx-info flex size-8 items-center justify-center rounded-full">
              <RiRefreshLine className={`size-[18px] ${home.isFetching || mgmt.isFetching ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>
      </div>

      <main className="mx-auto flex w-full max-w-[1236px] flex-1 flex-col gap-4 px-4 pb-8 pt-5 sm:px-8">
        <div className="lx-group">
          <h1 className="text-title-h4 text-text-strong-950">Management dashboard</h1>
          <p className="mt-1 text-paragraph-sm text-text-sub-600">
            {company?.name ?? 'Your company'} · {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
            {m?.fy ? ` · Financial year ${m.fy.name}` : ''}
          </p>
        </div>

        {(home.isError || mgmt.isError) && (
          <div className="flex items-center gap-2 rounded-xl bg-error-lighter px-3 py-2 text-paragraph-sm text-error-base">
            <RiErrorWarningLine className="size-4" /> Some figures could not be loaded. <button type="button" className="underline" onClick={refresh}>Try again</button>
          </div>
        )}

        {!loading && d && <Summary d={d} m={m} />}

        {canJobWorkBoard(user, can) && <div className="lx-group" style={{ '--delay': '30ms' } as CSSProperties}><JobWorkBoardLink /></div>}

        {/* The ERP home screen as it was before the 11 Dec redesign, then what an owner needs on top of it. */}
        <div className="lx-group" style={{ '--delay': '40ms' } as CSSProperties}>
          <OwnerBoard>
            <h2 className="pt-2 text-label-lg text-text-strong-950">The bigger picture</h2>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <ProfitTile m={m} loading={loading} />
              <SalesYear m={m} loading={loading} />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <OwedByAge d={d} m={m} loading={loading} />
              <TopCustomers m={m} loading={loading} />
            </div>
          </OwnerBoard>
        </div>

        <PlantRow />
      </main>
    </div>
  )
}

/* ------------------------------------------------------------------ the summary sentence */

function Summary({ d, m }: { d: HomeData; m?: MgmtData }) {
  const parts: { text: string; tone: 'good' | 'warn' | 'bad' }[] = []
  const p = pace(d)
  const change = vsLastMonth(d)
  if (p) parts.push({ text: `sales are ${p.ahead ? 'on pace for' : 'behind'} this month's target (${p.pct}% done, ${p.dayPct}% of the month gone)`, tone: p.ahead ? 'good' : 'warn' })
  else if (change != null) parts.push({ text: `sales are ${Math.abs(change)}% ${change >= 0 ? 'ahead of' : 'behind'} last month`, tone: change >= 0 ? 'good' : 'warn' })
  const r = d.money?.receivable
  if (r && num(r.overdue)) parts.push({ text: `${rs(r.overdue)} is overdue from ${r.late.parties} customer${r.late.parties === 1 ? '' : 's'}`, tone: 'warn' })
  const urgent = open(d.attention).filter((a) => a.tone === 'error').length
  parts.push(urgent ? { text: `${urgent} thing${urgent === 1 ? '' : 's'} need you today`, tone: 'bad' } : { text: 'nothing urgent today', tone: 'good' })
  const year = m?.profit?.year
  if (year && num(year.income) && num(year.net) < 0) parts.push({ text: 'the books show a loss this year so far', tone: 'bad' })
  const worst = parts.some((x) => x.tone === 'bad') ? 'bad' : parts.some((x) => x.tone === 'warn') ? 'warn' : 'good'
  const text = parts.map((x) => x.text).join('; ')
  return (
    <div className={`lx-group flex items-start gap-3 rounded-2xl px-4 py-3 ring-1 ring-inset ${worst === 'good' ? 'bg-success-lighter/50 ring-success-base/30' : 'bg-warning-lighter/50 ring-warning-base/30'}`}
      style={{ '--delay': '20ms' } as CSSProperties}>
      {worst === 'good' ? <RiShieldCheckLine className="mt-0.5 size-5 shrink-0 text-success-base" /> : <RiErrorWarningLine className="mt-0.5 size-5 shrink-0 text-warning-base" />}
      <p className="text-paragraph-md text-text-strong-950"><b className="font-medium">Today in short:</b> {text.charAt(0).toUpperCase() + text.slice(1)}.</p>
      <Info title="Today in short" />
    </div>
  )
}

/* ------------------------------------------------------------------ the four tiles */

function Tile({ icon: Icon, label, to, loading, children }: { icon: IconType; label: string; to?: string; loading: boolean; children: ReactNode }) {
  // The card is not one big link: the ⓘ button may not sit inside a link. The "Open" link is its own control.
  return (
    <div className="mg-card">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5"><span className="truncate text-label-sm text-text-sub-600">{label}</span><Info title={label} /></span>
        {to
          ? <Link to={to} className="mg-row rounded-md px-1.5 py-0.5 text-paragraph-xs text-text-sub-600">Open <RiArrowRightUpLine className="inline size-3.5" /></Link>
          : <Icon className="size-4 shrink-0 text-text-soft-400" />}
      </div>
      {loading ? <Skeleton rows={3} /> : <div className="mt-1.5">{children}</div>}
    </div>
  )
}

const Big = ({ children }: { children: ReactNode }) => <div className="truncate text-title-h5 tabular-nums text-text-strong-950">{children}</div>
const Line = ({ tone = 'muted', children }: { tone?: keyof typeof TONE; children: ReactNode }) => (
  <div className={`mt-1 text-paragraph-xs ${TONE[tone]}`}>{children}</div>
)

function ProfitTile({ m, loading }: { m?: MgmtData; loading: boolean }) {
  const y = m?.profit?.year
  const mo = m?.profit?.month
  if (!loading && !y) return null
  const net = num(y?.net)
  const margin = num(y?.income) ? Math.round((net / num(y?.income)) * 100) : null
  return (
    <Tile icon={RiFundsLine} label="Profit this year (from the books)" to="/accounts/profit-loss" loading={loading}>
      <Big><span className={net < 0 ? 'text-error-base' : undefined}>{y ? rs(y.net) : '—'}</span></Big>
      {y && <Line>Income {rs(y.income)} · costs {rs(y.expense)}{margin != null ? ` · ${margin}% margin` : ''}</Line>}
      {mo && <Line tone={num(mo.net) < 0 ? 'bad' : 'good'}>This month {num(mo.net) < 0 ? 'loss' : 'profit'} {rs(Math.abs(num(mo.net)))}</Line>}
      <Line>Stock in hand is not counted</Line>
    </Tile>
  )
}

function Card({ title, icon: Icon, action, to, children }: { title: string; icon: IconType; action?: ReactNode; to?: string; children: ReactNode }) {
  return (
    <section className="mg-card flex min-w-0 flex-col">
      <div className="mb-3 flex items-center gap-2">
        <Icon className="size-4 text-text-soft-400" />
        <h2 className="truncate text-label-sm text-text-strong-950">{title}</h2>
        <Info title={title} />
        <span className="flex-1" />
        {action}
        {to && <Link to={to} className="mg-row rounded-md px-1.5 py-0.5 text-paragraph-xs text-text-sub-600">Open <RiArrowRightUpLine className="inline size-3.5" /></Link>}
      </div>
      {children}
    </section>
  )
}

function SalesYear({ m, loading }: { m?: MgmtData; loading: boolean }) {
  const months = m?.months ?? []
  if (!loading && !months.length) return null
  const max = Math.max(1, ...months.flatMap((x) => [num(x.value), num(x.last_year)]))
  const hasLastYear = months.some((x) => num(x.last_year))
  const fyTotal = months.filter((x) => m && x.month >= m.fy.start).reduce((a, x) => a + num(x.value), 0)
  const best = months.slice(0, -1).reduce<{ month: string; value: string } | null>((b, x) => (!b || num(x.value) > num(b.value) ? x : b), null)
  return (
    <Card title="Sales month by month" icon={RiLineChartLine} to="/reports/sales-register"
      action={hasLastYear ? <span className="flex items-center gap-1 text-paragraph-xs text-text-sub-600"><span className="size-2 rounded-sm bg-stroke-sub-300" />Last year</span> : undefined}>
      {loading ? <span className="block h-[168px] animate-pulse rounded-lg bg-bg-weak-50" /> : (
        <>
          <div className="flex h-[168px] items-end gap-1.5" role="img" aria-label="Sales for each of the last 12 months">
            {months.map((x, i) => {
              const v = num(x.value)
              const now = i === months.length - 1
              return (
                <div key={x.month} className="flex h-full flex-1 flex-col items-center justify-end gap-1"
                  title={`${monthName(x.month, 'long')}: ${shortRupees(v)}${hasLastYear ? ` (last year ${rs(x.last_year)})` : ''}${now ? ', so far' : ''}`}>
                  <div className="relative flex h-full w-full items-end justify-center">
                    {hasLastYear && <span className="absolute bottom-0 w-full max-w-7 rounded-t bg-stroke-soft-200" style={{ height: `${(num(x.last_year) / max) * 100}%` }} />}
                    <span className={`mg-bar relative w-full max-w-5 rounded-t ${now ? 'opacity-60' : ''}`} style={{ height: `${Math.max(v ? 2 : 0, (v / max) * 100)}%` }} />
                  </div>
                  <span className={`text-[11px] ${now ? 'text-text-strong-950' : 'text-text-soft-400'}`}>{monthName(x.month)}</span>
                </div>
              )
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-paragraph-xs text-text-sub-600">
            <span>This financial year so far: <b className="font-medium text-text-strong-950">{shortRupees(fyTotal)}</b></span>
            {best && num(best.value) > 0 && <span>Best month: <b className="font-medium text-text-strong-950">{monthName(best.month, 'long')} ({rs(best.value)})</b></span>}
            <span>This month is still running</span>
          </div>
        </>
      )}
    </Card>
  )
}

const AGE = [
  { key: 'not_due', label: 'Not due yet', cls: 'bg-success-base' },
  { key: '0_30', label: '1–30 days late', cls: 'bg-warning-base/60' },
  { key: '31_60', label: '31–60 days late', cls: 'bg-warning-base' },
  { key: '61_90', label: '61–90 days late', cls: 'bg-error-base/70' },
  { key: '91_plus', label: 'Over 90 days late', cls: 'bg-error-base' },
] as const

function OwedByAge({ d, m, loading }: { d?: HomeData; m?: MgmtData; loading: boolean }) {
  const a = m?.ageing
  if (!loading && !a) return null
  const total = a ? AGE.reduce((s, x) => s + num(a[x.key]), 0) : 0
  const worst = d?.money?.receivable?.late.worst
  return (
    <Card title="Money customers owe you" icon={RiHandCoinLine} to="/reports/outstanding">
      {loading || !a ? <Skeleton rows={5} /> : total === 0 ? (
        <p className="py-8 text-center text-paragraph-sm text-text-sub-600">No customer owes you anything right now.</p>
      ) : (
        <>
          <div className="text-title-h5 tabular-nums text-text-strong-950">{shortRupees(total)}</div>
          <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-bg-weak-50" aria-hidden>
            {AGE.map((x) => num(a[x.key]) > 0 && <span key={x.key} className={x.cls} style={{ width: `${(num(a[x.key]) / total) * 100}%` }} />)}
          </div>
          <ul className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0">
            {AGE.map((x) => (
              <li key={x.key} className="flex items-center gap-2 text-paragraph-sm">
                <span className={`size-2.5 shrink-0 rounded-sm ${x.cls}`} />
                <span className="flex-1 text-text-sub-600">{x.label}</span>
                <span className={`tabular-nums ${num(a[x.key]) ? 'text-text-strong-950' : 'text-text-soft-400'}`}>{rs(a[x.key])}</span>
              </li>
            ))}
          </ul>
          {worst && <p className="mt-3 text-paragraph-xs text-text-sub-600">Biggest late payer: <b className="font-medium text-text-strong-950">{worst.name}</b>, {rs(worst.amount)}</p>}
        </>
      )}
    </Card>
  )
}

/* ------------------------------------------------------------------ customers, today, risks */

function TopCustomers({ m, loading }: { m?: MgmtData; loading: boolean }) {
  const t = m?.top_customers
  if (!loading && !t) return null
  const top = t?.rows[0]
  const leaning = top && num(top.share) >= 30
  return (
    <Card title="Biggest customers this year" icon={RiVipCrownLine} to="/reports/sales-register">
      {loading || !t ? <Skeleton rows={5} /> : t.rows.length === 0 ? (
        <p className="py-8 text-center text-paragraph-sm text-text-sub-600">No sales this financial year yet.</p>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {t.rows.map((r) => (
              <li key={r.party}>
                <div className="flex items-baseline justify-between gap-2 text-paragraph-sm">
                  <span className="truncate text-text-strong-950">{r.name}</span>
                  <span className="shrink-0 tabular-nums text-text-sub-600">{rs(r.value)} · {r.share}%</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-bg-weak-50">
                  <div className="mg-share h-1.5 rounded-full" style={{ width: `${num(r.share)}%` }} />
                </div>
              </li>
            ))}
          </ul>
          <p className={`mt-3 text-paragraph-xs ${leaning ? 'text-warning-base' : 'text-text-sub-600'}`}>
            {leaning && top ? `${top.name} alone is ${top.share}% of sales: a lot rests on one customer.` : `${t.customers} customers billed this year; no single one is too big a share.`}
          </p>
        </>
      )}
    </Card>
  )
}

function PlantRow() {
  return (
    <section className="lx-group" style={{ '--delay': '160ms' } as CSSProperties} aria-labelledby="mg-plant">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="mg-plant" className="text-label-md text-text-strong-950">Across the plant</h2>
          <Info title="Across the plant" />
        <span className="flex items-center gap-1 text-paragraph-xs text-text-sub-600">
          <RiLockLine className="size-3.5" /> Sample figures. These come live once the app is switched on for your company.
        </span>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        <PlantCard to="/apps/hr" icon={RiTeamLine} tint="16 150 120" app="HR" title="People present today" value="148 of 161"
          sub="92% attendance · 6 on leave" status="ok" />
        <PlantCard to="/apps/hangers" icon={RiWebcamLine} tint="205 60 110" app="Hanger Watch" title="Shift scores today" value="Morning 91 · Night 66"
          sub="Night shift falling behind · 3 workers need a word" status="warn" />
        <PlantCard to="/apps/stp" icon={RiWaterFlashLine} tint="76 140 32" app="STP Plant" title="Treatment plant" value="All 7 stages running"
          sub="5 of 6 readings in limit · BOD near limit" status="warn" />
      </div>
    </section>
  )
}

function PlantCard({ to, icon: Icon, tint, app, title, value, sub, status }: {
  to: string; icon: IconType; tint: string; app: string; title: string; value: string; sub: string; status: 'ok' | 'warn'
}) {
  return (
    <Link to={to} className="mg-card mg-card-link mg-plant block" style={{ '--tint': tint } as CSSProperties}>
      <div className="flex items-center gap-2">
        <span className="lx-icon lx-icon-tint lx-icon-sm !size-8 !rounded-lg"><Icon className="size-4" /></span>
        <span className="flex-1 text-label-sm text-text-strong-950">{app}</span>
        <span className="rounded-full bg-bg-weak-50 px-2 py-0.5 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">Sample</span>
      </div>
      <div className="mt-3 text-paragraph-xs text-text-sub-600">{title}</div>
      <div className="mt-0.5 text-title-h6 text-text-strong-950">{value}</div>
      <div className={`mt-0.5 text-paragraph-xs ${status === 'warn' ? 'text-warning-base' : 'text-success-base'}`}>{sub}</div>
    </Link>
  )
}

/* ------------------------------------------------------------------ small pieces */

function Skeleton({ rows }: { rows: number }) {
  return <div className="mt-2 flex flex-col gap-2">{Array.from({ length: rows }, (_, i) => <span key={i} className="h-5 animate-pulse rounded bg-bg-weak-50" />)}</div>
}

/** A small line of the last 30 days' balance. */
