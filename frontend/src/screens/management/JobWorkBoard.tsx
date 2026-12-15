/**
 * Job work board: the management view of customer parts. It answers, top to bottom: where are customers' parts right
 * now, how long have they been here, what is at risk under the GST one-year rule, what is waiting to be billed, how
 * fast we bill, which items and customers reject, where credit notes go, how billing is moving, where we billed below
 * the order rate, and which customers are rising, falling or quiet.
 *
 * One call: GET /home/management/job-work/?as_on=&period=month|fy (apps/core/jobwork_board.py). Figures add up the
 * units ticked in the header. Each panel opens the report behind it.
 */
import {
  RiArrowLeftLine, RiArrowRightLine, RiArrowRightUpLine, RiBillLine, RiErrorWarningLine, RiFlowChart, RiHourglassLine,
  RiRefreshLine, RiScales3Line, RiTeamLine, RiThumbDownLine, RiTimerFlashLine,
} from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { FactoryBackdrop } from '../auth/Backdrop'
import { shortRupees } from '../home/story'
import type { IconType } from '../launcher/apps'
import { Info } from './info'

interface Step { count: number; oldest_days: number | null; lines?: number; qty?: string; nearly_done?: number }
interface Ranked { name: string; qty: string; value: string; pct: string | null }
interface Mover { name: string; now: string; avg: string; change: string }
export interface Board {
  as_on: string; today: string; period: 'month' | 'fy'; period_start: string
  pipeline: Record<'at_gate' | 'not_authorised' | 'not_billed' | 'part_billed' | 'bill_draft', Step>
  ageing: { buckets: string[]; rows: { party: number; name: string; counts: number[] }[]; others: number[] | null; others_customers: number; total: number }
  deadline: { limit_days: number; over: number; due_30: number; due_90: number; material_value: string }
  waiting: { value: string; unpriced_lines: number; top: { name: string; value: string }[] }
  speed: { from: string; to: string; received: string; day_1: string | null; day_7: string | null }
  rejection: { by_item: Ranked[]; by_customer: Ranked[] }
  notes: { count: number; value: string; reasons: { reason: string; count: number; value: string }[]; worst: { name: string; pct: string; value: string } | null }
  billing: { month: string; job_work: string; other: string }[]
  below_rate: { lines: number; value: string; top: { name: string; value: string }[] }
  customers: {
    top1: string | null; top5: string | null; top1_name: string | null; falls: Mover[]; rises: Mover[]; quiet: { name: string; value: string }[]
    active: { customers_sending: number; customers_billed: number; items_received: number; items_billed: number }
  }
}

const num = (v: string | number | null | undefined) => Number(v ?? 0) || 0
const rs = (v: string | number | null | undefined) => shortRupees(num(v))
const days = (n: number | null) => (n == null ? '' : n === 0 ? 'today' : n === 1 ? '1 day' : `${n.toLocaleString('en-IN')} days`)
const monthName = (iso: string) => { const [y, m] = iso.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short' }) }
const PENDING = '/gate/pending-challans'

const WORDS: Record<string, string> = {
  'Where customer parts are now': 'Every load of customer parts, step by step from the gate to the bill. "Oldest" is how long the oldest one has been at that step. Click a step for its list.',
  'Open challans by age': 'Challan lines with parts still to go back, by customer and by how many days since the customer’s challan date. Red columns are old work that needs a decision: bill it, return it, or ask the customer.',
  'GST one-year limit': 'Under GST, parts a customer sends for job work must go back within 1 year of their challan date, or the customer has to treat them as supplied. "Material value" is the value on the customers’ challans of all the parts still here.',
  'Work waiting to bill': 'Processing charges locked in parts we hold and have not billed: pieces still here × the rate on their customer order. Lines without an order rate are counted separately.',
  'Billing speed': 'Of the parts received in a 30-day window ending a week ago, the share billed within 1 day and within 7 days of receipt.',
  'Rejection hotspots': 'Rejection credit notes in the period: pieces and value, and the pieces as a share of the pieces billed for that item or to that customer in the same period.',
  'Credit notes by reason': 'All credit notes in the period by reason. Below: the customer whose credit notes are the biggest share of what we billed them.',
  'Billing month by month': 'Bills before GST for the last 12 months: job work (process charges) and everything else (sale of own parts, scrap and so on).',
  'Billed below order rate': 'Bill lines in the period where the rate on the bill is below the rate on the customer order line. The amount is what those lines would have earned at the order rate.',
  'Customer health': 'How much of this year’s job work comes from the biggest customer and the top five; customers whose last full month fell or rose most against their 6-month average; customers billed in the 60 days before the last 30 but not since; and how many customers and items were active in the period.',
}

export function useJobWorkBoard(asOn: string, period: string) {
  return useQuery({
    queryKey: ['/home/management/job-work', asOn, period],
    queryFn: () => api<Board>(`/home/management/job-work/?${new URLSearchParams({ ...(asOn ? { as_on: asOn } : {}), period })}`, { allUnits: true }),
    refetchInterval: 120_000,
  })
}

/* ------------------------------------------------------------------ the page */

export function JobWorkBoardPage() {
  const { company } = useSession()
  const [asOn, setAsOn] = useState('')
  const [period, setPeriod] = useState<'month' | 'fy'>('month')
  const q = useJobWorkBoard(asOn, period)
  const b = q.data
  const periodWord = period === 'fy' ? 'this financial year' : 'this month'
  return (
    <div className="lx-page login-page relative flex min-h-screen flex-col overflow-clip">
      <FactoryBackdrop />
      <div className="lx-head">
        <header className="mx-auto flex h-14 w-full max-w-[1236px] items-center justify-between gap-3 px-4 sm:px-8">
          <Link to="/management" className="lx-info flex items-center gap-1.5 rounded-lg px-2 py-1 text-label-sm"><RiArrowLeftLine className="size-4" /> Management</Link>
          <div className="flex flex-wrap items-center gap-2 text-paragraph-xs text-text-sub-600">
            <label className="flex items-center gap-1.5">As of
              <input type="date" value={asOn || b?.today || ''} max={b?.today} onChange={(e) => setAsOn(e.target.value === b?.today ? '' : e.target.value)}
                className="rounded-md bg-bg-white-0 px-2 py-1 text-paragraph-xs ring-1 ring-inset ring-stroke-soft-200" />
            </label>
            <div className="flex rounded-md ring-1 ring-inset ring-stroke-soft-200" role="group" aria-label="Period">
              {(['month', 'fy'] as const).map((p) => (
                <button key={p} type="button" onClick={() => setPeriod(p)} aria-pressed={period === p}
                  className={`px-2.5 py-1 text-paragraph-xs ${period === p ? 'rounded-md bg-bg-weak-50 text-text-strong-950' : ''}`}>{p === 'fy' ? 'This year' : 'This month'}</button>
              ))}
            </div>
            <button type="button" onClick={() => void q.refetch()} aria-label="Refresh" title="Refresh" className="lx-info flex size-8 items-center justify-center rounded-full">
              <RiRefreshLine className={`size-[18px] ${q.isFetching ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>
      </div>
      <main className="mx-auto flex w-full max-w-[1236px] flex-1 flex-col gap-4 px-4 pb-8 pt-5 sm:px-8">
        <div className="lx-group">
          <h1 className="text-title-h4 text-text-strong-950">Job work</h1>
          <p className="mt-1 text-paragraph-sm text-text-sub-600">
            {company?.name ?? 'Your company'} · customer parts as of {b ? new Date(b.as_on).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : '…'} · money figures for {periodWord}
          </p>
        </div>
        {q.isError && (
          <div className="flex items-center gap-2 rounded-xl bg-error-lighter px-3 py-2 text-paragraph-sm text-error-base">
            <RiErrorWarningLine className="size-4" /> The figures could not be loaded. <button type="button" className="underline" onClick={() => void q.refetch()}>Try again</button>
          </div>
        )}
        {!b && !q.isError && <div className="mg-card h-40 animate-pulse" />}
        {b && <BoardBody b={b} periodWord={periodWord} />}
      </main>
    </div>
  )
}

function BoardBody({ b, periodWord }: { b: Board; periodWord: string }) {
  return (
    <>
      <Pipeline p={b.pipeline} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Ageing a={b.ageing} />
        <Deadline d={b.deadline} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Figure title="Work waiting to bill" icon={RiHourglassLine} to={PENDING} value={rs(b.waiting.value)}
          sub={b.waiting.unpriced_lines ? `${b.waiting.unpriced_lines} lines have no order rate` : 'open pieces × order rate'} />
        <Figure title="Billing speed" icon={RiTimerFlashLine} value={b.speed.day_1 != null ? `${Math.round(num(b.speed.day_1))}% · ${Math.round(num(b.speed.day_7))}%` : '—'}
          sub={b.speed.day_1 != null ? 'billed within 1 day · 7 days' : 'nothing received in the window'} />
        <Figure title="Credit notes" icon={RiBillLine} to="/sales/notes" value={rs(b.notes.value)} sub={`${b.notes.count} notes ${periodWord}`} />
        <Figure title="Billed below order rate" icon={RiScales3Line} value={rs(b.below_rate.value)} tone={num(b.below_rate.value) > 0 ? 'bad' : undefined}
          sub={b.below_rate.lines ? `${b.below_rate.lines} bill lines${b.below_rate.top[0] ? ` · most ${b.below_rate.top[0].name}` : ''}` : `none ${periodWord}`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Rejection r={b.rejection} />
        <Notes n={b.notes} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Billing rows={b.billing} />
        <Customers c={b.customers} periodWord={periodWord} />
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ pieces */

function Card({ title, icon: Icon, to, action, children, className = '' }: { title: string; icon: IconType; to?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`mg-card flex min-w-0 flex-col ${className}`}>
      <div className="mb-3 flex items-center gap-2">
        <Icon className="size-4 text-text-soft-400" />
        <h2 className="truncate text-label-sm text-text-strong-950">{title}</h2>
        <Info title={title} text={WORDS[title]} />
        <span className="flex-1" />
        {action}
        {to && <Link to={to} className="mg-row rounded-md px-1.5 py-0.5 text-paragraph-xs text-text-sub-600">Open <RiArrowRightUpLine className="inline size-3.5" /></Link>}
      </div>
      {children}
    </section>
  )
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-paragraph-sm text-text-soft-400">{children}</p>

function Figure({ title, icon, value, sub, to, tone }: { title: string; icon: IconType; value: string; sub: string; to?: string; tone?: 'bad' }) {
  return (
    <Card title={title} icon={icon} to={to}>
      <div className={`truncate text-title-h5 tabular-nums ${tone === 'bad' ? 'text-error-base' : 'text-text-strong-950'}`}>{value}</div>
      <div className="mt-1 text-paragraph-xs text-text-sub-600">{sub}</div>
    </Card>
  )
}

const STEPS: { key: keyof Board['pipeline']; label: string; to: string; note: (s: Step) => string }[] = [
  { key: 'at_gate', label: 'At the gate, no receipt', to: '/gate/entries', note: () => 'loads' },
  { key: 'not_authorised', label: 'Receipt not approved', to: '/gate/receipts', note: () => 'receipts' },
  { key: 'not_billed', label: 'Received, not billed', to: PENDING, note: (s) => `challans · ${num(s.qty).toLocaleString('en-IN')} pcs` },
  { key: 'part_billed', label: 'Part billed', to: PENDING, note: (s) => `challans${s.nearly_done ? ` · ${s.nearly_done} lines nearly done` : ''}` },
  { key: 'bill_draft', label: 'Bill drafted, not posted', to: '/sales/invoices', note: () => 'bills' },
]

function Pipeline({ p }: { p: Board['pipeline'] }) {
  return (
    <Card title="Where customer parts are now" icon={RiFlowChart}>
      <div className="grid gap-2 sm:grid-cols-5">
        {STEPS.map((s, i) => {
          const step = p[s.key]
          const old = step.oldest_days ?? 0
          const tone = s.key === 'not_billed' || s.key === 'part_billed' ? (old > 180 ? 'text-error-base' : old > 30 ? 'text-warning-base' : 'text-text-sub-600')
            : old > 2 ? 'text-warning-base' : 'text-text-sub-600'
          return (
            <Link key={s.key} to={s.to} className="mg-row relative flex min-w-0 flex-col rounded-xl bg-bg-weak-50 px-3 py-2.5">
              <span className="truncate text-paragraph-xs text-text-sub-600">{s.label}</span>
              <span className="text-title-h5 tabular-nums text-text-strong-950">{step.count.toLocaleString('en-IN')}</span>
              <span className="truncate text-paragraph-xs text-text-sub-600">{s.note(step)}</span>
              {step.count > 0 && step.oldest_days != null && <span className={`text-paragraph-xs ${tone}`}>oldest {days(step.oldest_days)}</span>}
              {i < STEPS.length - 1 && <RiArrowRightLine className="absolute -right-2.5 top-1/2 z-10 hidden size-4 -translate-y-1/2 text-text-soft-400 sm:block" aria-hidden="true" />}
            </Link>
          )
        })}
      </div>
    </Card>
  )
}

const AGE_COLOR = ['37 125 224', '37 125 224', '37 125 224', '242 166 0', '242 166 0', '236 70 71']

function Ageing({ a }: { a: Board['ageing'] }) {
  const rows = [...a.rows.map((r) => ({ name: r.name, counts: r.counts })), ...(a.others ? [{ name: `${a.others_customers} other customers`, counts: a.others }] : [])]
  const max = Math.max(1, ...rows.flatMap((r) => r.counts))
  return (
    <Card title="Open challans by age" icon={RiHourglassLine} to={PENDING}>
      {!rows.length ? <Empty>No open challans.</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[440px] border-separate border-spacing-[3px] text-paragraph-xs">
            <thead><tr><th className="w-[34%]" />{a.buckets.map((h) => <th key={h} className="font-normal text-text-sub-600">{h} d</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td className="truncate pr-2 text-text-strong-950" title={r.name}>{r.name}</td>
                  {r.counts.map((n, i) => (
                    <td key={i} className="rounded py-1 text-center tabular-nums text-text-strong-950"
                      style={{ background: n ? `rgb(${AGE_COLOR[i]} / ${0.12 + 0.6 * (n / max)})` : undefined }}>{n || ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-2 text-paragraph-xs text-text-sub-600">{a.total.toLocaleString('en-IN')} open lines · days since the customer’s challan</div>
    </Card>
  )
}

function Bar({ pct, color }: { pct: number; color: string }) {
  return <div className="h-2 w-full overflow-hidden rounded-full bg-bg-weak-50"><div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, pct))}%`, background: color }} /></div>
}

function Deadline({ d }: { d: Board['deadline'] }) {
  const max = Math.max(1, d.over, d.due_30, d.due_90)
  const rows: [string, number, string][] = [['Past 1 year', d.over, 'var(--error-base)'], ['Due in 30 days', d.due_30, 'var(--warning-base)'], ['Due in 31–90 days', d.due_90, 'var(--text-soft-400)']]
  return (
    <Card title="GST one-year limit" icon={RiErrorWarningLine} to={PENDING}>
      <div className="flex flex-col gap-2.5">
        {rows.map(([label, n, color]) => (
          <div key={label} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px] items-center gap-2 text-paragraph-sm">
            <span className={n && label === 'Past 1 year' ? 'text-error-base' : 'text-text-strong-950'}>{label}</span>
            <Bar pct={(n / max) * 100} color={color} />
            <span className="text-right tabular-nums text-text-strong-950">{n}</span>
          </div>
        ))}
      </div>
      <div className="mt-3 text-paragraph-xs text-text-sub-600">Customer material held: <b className="font-medium text-text-strong-950">{rs(d.material_value)}</b></div>
    </Card>
  )
}

function Rejection({ r }: { r: Board['rejection'] }) {
  const [by, setBy] = useState<'item' | 'customer'>('item')
  const rows = by === 'item' ? r.by_item : r.by_customer
  const max = Math.max(1, ...rows.map((x) => num(x.value)))
  const toggle = (
    <div className="flex rounded-md ring-1 ring-inset ring-stroke-soft-200" role="group" aria-label="Rejection by">
      {(['item', 'customer'] as const).map((k) => (
        <button key={k} type="button" aria-pressed={by === k} onClick={() => setBy(k)}
          className={`px-2 py-0.5 text-paragraph-xs ${by === k ? 'rounded-md bg-bg-weak-50 text-text-strong-950' : 'text-text-sub-600'}`}>By {k}</button>
      ))}
    </div>
  )
  return (
    <Card title="Rejection hotspots" icon={RiThumbDownLine} action={toggle}>
      {!rows.length ? <Empty>No rejection credit notes in this period.</Empty> : (
        <div className="flex flex-col gap-2">
          {rows.map((x) => (
            <div key={x.name} className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_88px] items-center gap-2 text-paragraph-sm">
              <span className="truncate text-text-strong-950" title={x.name}>{x.name}</span>
              <Bar pct={(num(x.value) / max) * 100} color="var(--error-base)" />
              <span className="text-right tabular-nums text-text-sub-600">{rs(x.value)}{x.pct != null ? ` · ${num(x.pct).toFixed(1)}%` : ''}</span>
            </div>
          ))}
          <div className="text-paragraph-xs text-text-sub-600">credit value · rejected pieces as % of billed</div>
        </div>
      )}
    </Card>
  )
}

const REASON_COLORS = ['#257de0', '#f47230', '#00b894', '#b4b2a9', '#6a4ce2']

function Notes({ n }: { n: Board['notes'] }) {
  const total = Math.max(1, num(n.value))
  return (
    <Card title="Credit notes by reason" icon={RiBillLine} to="/sales/notes">
      {!n.reasons.length ? <Empty>No credit notes in this period.</Empty> : (
        <>
          <div className="flex h-3.5 gap-0.5 overflow-hidden rounded-full">
            {n.reasons.map((r, i) => <i key={r.reason} style={{ flex: Math.max(num(r.value), total * 0.01), background: REASON_COLORS[i % REASON_COLORS.length] }} title={`${r.reason}: ${rs(r.value)}`} />)}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {n.reasons.map((r, i) => (
              <span key={r.reason} className="inline-flex items-center gap-1.5 text-paragraph-xs text-text-sub-600">
                <span className="size-2.5 rounded-sm" style={{ background: REASON_COLORS[i % REASON_COLORS.length] }} />{r.reason} {rs(r.value)} ({r.count})
              </span>
            ))}
          </div>
          {n.worst && num(n.worst.pct) >= 5 && (
            <div className="mt-3 rounded-lg bg-error-lighter/60 px-3 py-2 text-paragraph-sm text-text-strong-950">
              <b className="font-medium">{n.worst.name}</b>: credit notes are {num(n.worst.pct).toFixed(0)}% of what we billed them ({rs(n.worst.value)})
            </div>
          )}
        </>
      )}
    </Card>
  )
}

function Billing({ rows }: { rows: Board['billing'] }) {
  const max = Math.max(1, ...rows.map((r) => num(r.job_work) + num(r.other)))
  const any = rows.some((r) => num(r.job_work) + num(r.other) > 0)
  return (
    <Card title="Billing month by month" icon={RiBillLine} to="/reports/sales-register">
      {!any ? <Empty>No bills in the last 12 months.</Empty> : (
        <>
          <div className="flex h-36 items-end gap-1.5">
            {rows.map((r) => {
              const jw = num(r.job_work), ot = num(r.other)
              return (
                <div key={r.month} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-0.5" title={`${monthName(r.month)}: job work ${rs(jw)}, other ${rs(ot)}`}>
                  <div className="rounded-t-sm" style={{ height: `${(ot / max) * 100}%`, background: '#f47230' }} />
                  <div className={ot ? '' : 'rounded-t-sm'} style={{ height: `${(jw / max) * 100}%`, background: '#257de0' }} />
                </div>
              )
            })}
          </div>
          <div className="mt-1 flex gap-1.5">{rows.map((r) => <span key={r.month} className="flex-1 text-center text-[11px] text-text-soft-400">{monthName(r.month)[0]}</span>)}</div>
          <div className="mt-2 flex gap-4 text-paragraph-xs text-text-sub-600">
            <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-[#257de0]" />Job work</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-[#f47230]" />Other sales</span>
          </div>
        </>
      )}
    </Card>
  )
}

function Customers({ c, periodWord }: { c: Board['customers']; periodWord: string }) {
  const row = (name: string, mid: string, right: ReactNode) => (
    <div key={name + mid} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_56px] items-center gap-2 text-paragraph-sm">
      <span className="truncate text-text-strong-950" title={name}>{name}</span><span className="truncate text-paragraph-xs text-text-sub-600">{mid}</span>
      <span className="text-right tabular-nums">{right}</span>
    </div>
  )
  return (
    <Card title="Customer health" icon={RiTeamLine} to="/reports/sales-register">
      <div className="flex flex-col gap-2">
        {c.top5 != null && row('Top 5 customers', 'share of job work this year', <b className="font-medium text-text-strong-950">{Math.round(num(c.top5))}%</b>)}
        {c.top1 != null && row(c.top1_name ?? 'Biggest customer', 'biggest customer', <b className="font-medium text-text-strong-950">{Math.round(num(c.top1))}%</b>)}
        {c.falls.map((m) => row(m.name, `${rs(m.avg)} → ${rs(m.now)} a month`, <span className="text-error-base">{m.change}%</span>))}
        {c.quiet.map((q) => row(q.name, 'no bill in the last 30 days', <span className="text-warning-base">quiet</span>))}
        {c.rises.map((m) => row(m.name, `${rs(m.avg)} → ${rs(m.now)} a month`, <span className="text-success-base">+{m.change}%</span>))}
        {c.top5 == null && !c.falls.length && !c.quiet.length && <Empty>No job work bills yet.</Empty>}
      </div>
      <div className="mt-3 text-paragraph-xs text-text-sub-600">
        Active {periodWord}: {c.active.customers_sending} customers sent parts, {c.active.customers_billed} were billed · {c.active.items_received.toLocaleString('en-IN')} items received, {c.active.items_billed.toLocaleString('en-IN')} billed
      </div>
    </Card>
  )
}

/* ------------------------------------------------------------------ the link on the management dashboard */

export function JobWorkBoardLink() {
  return (
    <Link to="/management/job-work" className="mg-card mg-row flex items-center gap-3">
      <RiFlowChart className="size-5 shrink-0 text-primary-base" />
      <span className="min-w-0 flex-1">
        <span className="block text-label-sm text-text-strong-950">Job work: where customer parts are</span>
        <span className="block text-paragraph-xs text-text-sub-600">Gate to bill, challan age, GST one-year limit, rejection by item and customer, billing below order rate</span>
      </span>
      <RiArrowRightLine className="size-4 shrink-0 text-text-soft-400" />
    </Link>
  )
}
