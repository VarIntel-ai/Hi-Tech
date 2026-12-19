/**
 * The Android app's welcome dashboard: the first thing after sign-in (and each time the app is opened), before the
 * person enters the ERP. A full screen of its own, no menu: the month at a glance, drawn from the same data as the
 * website's dashboard (GET /home/, shared cache) and worded by the same story.ts, then one big button to go in.
 *
 * Only the app sends people here (App.tsx, through shouldWelcome); the website never does.
 * Same rules as the dashboard: plain words, red only for what is already wrong, amber for soon, every figure tappable
 * to the screen behind it when the user may open it.
 */
import {
  RiAlertFill, RiArrowRightLine, RiArrowRightUpLine, RiArrowDownLine, RiArrowUpLine, RiBankLine, RiBox3Line, RiCheckboxCircleFill, RiHandCoinLine,
  RiArrowDownSLine, RiBuilding2Line, RiCheckLine, RiSettings3Line, RiTimeFill, RiTruckLine, RiWallet3Line,
} from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { Sheet } from '../../components/Sheet'
import { cn } from '../../components/ui'
import { today as localToday } from '../../format'
import { productionIdle, salesIdle } from './quiet'
import { useMayOpen } from './shared'
import {
  attentionSentence, greeting, headline, longDate, monthName, num, plural, salesChange, salesTarget, shortDate, shortRupees, TARGET_WORDS, targetPace, unitWord, whole,
} from './story'
import type { AttentionItem, HomeData } from './types'

/* ------------------------------------------------------------ when to show it */

/** The user this launch of the app has already welcomed. Kept in memory, so the welcome shows again each time the app starts. */
let welcomedUser: number | null = null

export const shouldWelcome = (userId: number) => welcomedUser !== userId
export const markWelcomed = (userId: number) => { welcomedUser = userId }
/** After signing out, the next sign-in is welcomed again. */
export const resetWelcome = () => { welcomedUser = null }

/* ---------------------------------------------------------------- motion */

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** A number that counts up from 0 to `target` once, in about a second (at once when the phone asks for less motion). */
function useCountUp(target: number, ms = 1100) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    if (reducedMotion()) return
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min((now - start) / ms, 1)
      setValue(target * (1 - Math.pow(1 - t, 3)))
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [target, ms])
  return reducedMotion() ? target : value
}

function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const shown = useCountUp(value)
  // The final figure is what a screen reader hears; the moving one is only for the eye.
  return (
    <>
      <span aria-hidden="true">{format(shown)}</span>
      <span className="sr-only">{format(value)}</span>
    </>
  )
}

/* ---------------------------------------------------------------- screen */

export function AppWelcome() {
  const { user, company, companies, switchCompany } = useSession()
  const [picking, setPicking] = useState(false)
  const navigate = useNavigate()
  const may = useMayOpen()
  const home = useQuery({ queryKey: ['/home', ''], queryFn: () => api<HomeData>('/home/'), refetchInterval: 60_000 })
  const d = home.data

  const login = user?.username?.trim() ?? ''
  const name = user?.first_name?.trim() || (login ? login.charAt(0).toUpperCase() + login.slice(1) : '')
  const todayIso = d?.today ?? localToday()

  /** Goes into the app: to Home, or straight to the screen behind a figure that was tapped. */
  const enter = (to = '/') => {
    if (user) markWelcomed(user.id)
    navigate(to, { replace: true })
  }
  const go = (to?: string) => (to && may(to) ? () => enter(to) : undefined)

  const live = d?.attention.filter((i) => i.count > 0) ?? []

  return (
    <div className="aw-screen" data-home-ready={d ? '' : undefined}>
      <div className="aw-orb aw-orb-1" aria-hidden="true" />
      <div className="aw-orb aw-orb-2" aria-hidden="true" />

      <main className="aw-body">
        <header className="aw-top aw-rise" style={delay(0)}>
          {companies.length > 1 ? (
            <button type="button" className="aw-company aw-tap" onClick={() => setPicking(true)} aria-label={`Company: ${company?.name ?? ''}. Change company`}>
              <span className="aw-company-mark" aria-hidden="true">{(company?.name ?? 'V').charAt(0)}</span>
              <span className="truncate">{company?.name ?? 'VarIntel'}</span>
              <RiArrowDownSLine className="size-4 shrink-0 text-white/60" aria-hidden="true" />
            </button>
          ) : (
            <span className="aw-company">
              <span className="aw-company-mark" aria-hidden="true">{(company?.name ?? 'V').charAt(0)}</span>
              <span className="truncate">{company?.name ?? 'VarIntel'}</span>
            </span>
          )}
          <span className="aw-date">{longDate(todayIso)}</span>
        </header>

        <section className="aw-rise" style={delay(1)}>
          <h1 className="aw-hello">{greeting(new Date().getHours())}{name ? `,` : ''}{name && <><br /><span className="aw-name">{name}</span></>}</h1>
          {d && <DayChip items={d.attention} />}
        </section>

        {!d && !home.error && <Loading />}
        {!d && home.error ? <p className="aw-note aw-rise">Could not load the figures. You can still go in.</p> : null}

        {d && (
          <>
            <SalesHero d={d} onOpen={go('/reports/sales-register')} />
            <Tiles d={d} go={go} />
            {live.length > 0 ? <Attention items={live} go={go} /> : <AllClear />}
            {d.production && !productionIdle(d.production) && <Production d={d} onOpen={go('/production/register')} />}
          </>
        )}
      </main>

      <Sheet open={picking} onClose={() => setPicking(false)} title="Choose company" icon={RiBuilding2Line}>
        <ul className="ph-card overflow-hidden p-0">
          {companies.map((c) => (
            <li key={c.id}>
              <button type="button" className="ph-sheet-link w-full text-left" onClick={() => { setPicking(false); if (c.id !== company?.id) switchCompany(c.id) }}>
                <span className="min-w-0 flex-1">{c.name}<span className="block text-paragraph-sm text-text-sub-600">{c.code}</span></span>
                {c.id === company?.id && <RiCheckLine className="size-5 shrink-0 text-primary-base" aria-label="Chosen" />}
              </button>
            </li>
          ))}
        </ul>
      </Sheet>

      <footer className="aw-foot">
        <button type="button" className="aw-enter" onClick={() => enter()} autoFocus>
          <span>Enter VarIntel</span>
          <span className="aw-enter-arrow" aria-hidden="true"><RiArrowRightLine className="size-5" /></span>
        </button>
      </footer>
    </div>
  )
}

const delay = (step: number) => ({ '--aw-delay': `${step * 70}ms` }) as CSSProperties

/** How the day stands, as one chip: green when nothing is pending, red or amber for the most pressing kind. */
function DayChip({ items }: { items: AttentionItem[] }) {
  const live = items.filter((i) => i.count > 0)
  const tone = live.some((i) => i.tone === 'error') ? 'over' : live.some((i) => i.tone === 'warning') ? 'warn' : 'good'
  const Icon = tone === 'over' ? RiAlertFill : tone === 'warn' ? RiTimeFill : RiCheckboxCircleFill
  return (
    <p className={cn('aw-chip aw-rise', `is-${tone}`)} style={delay(2)}>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span>{headline(items)}</span>
    </p>
  )
}

function Loading() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading the figures">
      <div className="aw-glass aw-shimmer h-[220px]" />
      <div className="grid grid-cols-2 gap-3">
        <div className="aw-glass aw-shimmer h-[112px]" />
        <div className="aw-glass aw-shimmer h-[112px]" />
      </div>
    </div>
  )
}

/* ------------------------------------------------------------ sales hero */

/** The month's sales: a ring for the target, the figure counting up, and the last 30 days as a line. */
function SalesHero({ d, onOpen }: { d: HomeData; onOpen?: () => void }) {
  const s = d.sales
  if (!s) return null
  const idle = salesIdle(s)
  const month = num(s.month.value)
  const target = salesTarget(s)
  const change = salesChange(s)
  const monthEnd = `${d.today.slice(0, 8)}${String(s.target?.days_in_month ?? 30).padStart(2, '0')}`
  const pace = target ? targetPace(target, monthEnd) : ''
  const Change = change?.up === true ? RiArrowUpLine : change?.up === false ? RiArrowDownLine : null

  const body = (
    <>
      <div className="flex items-center gap-4">
        {target && <Ring pct={target.donePct} due={target.duePct} state={target.state} />}
        <div className="min-w-0 flex-1">
          <p className="aw-label">Sales in {monthName(Number(d.today.slice(5, 7)))}</p>
          <p className="aw-big"><CountUp value={month} format={shortRupees} /></p>
          {target && <p className={cn('aw-state', `is-${target.state}`)}>{TARGET_WORDS[target.state]} · of {shortRupees(target.target)}</p>}
          {!target && <p className="aw-sub">{idle ? 'No bills yet this month' : plural(s.month.count, 'bill', 'bills')}</p>}
        </div>
      </div>
      {idle ? (
        <p className="aw-empty">The first bill of the month will start this chart.</p>
      ) : (
        <Spark values={s.daily.map((x) => num(x.value))} />
      )}
      <div className="aw-hero-foot">
        {change && (
          <span className={cn('aw-pill', change.up === true && 'is-up', change.up === false && 'is-down')}>
            {Change && <Change className="size-4" aria-hidden="true" />}{change.text}
          </span>
        )}
        {pace && <span className="aw-sub">{pace}</span>}
      </div>
    </>
  )
  return (
    <section className="aw-rise" style={delay(3)} aria-label="Sales this month">
      {onOpen ? <button type="button" className="aw-glass aw-hero aw-tap" onClick={onOpen}>{body}</button> : <div className="aw-glass aw-hero">{body}</div>}
    </section>
  )
}

/** Share of the target reached, as a ring that fills; a small tick marks where the month should be by today. */
function Ring({ pct, due, state }: { pct: number; due: number; state: 'met' | 'behind' | 'on_track' }) {
  const shown = useCountUp(Math.min(pct, 100), 1300)
  const r = 44
  const c = 2 * Math.PI * r
  const tick = (Math.min(due, 100) / 100) * 2 * Math.PI - Math.PI / 2
  return (
    <div className="aw-ring" role="img" aria-label={`${Math.floor(pct)}% of the month's target`}>
      <svg viewBox="0 0 108 108" className="size-[108px]">
        <defs>
          <linearGradient id="aw-ring-fill" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={state === 'behind' ? '#ffb86b' : '#7ef0c5'} />
            <stop offset="100%" stopColor={state === 'behind' ? '#ff7a45' : '#5b8cff'} />
          </linearGradient>
        </defs>
        <circle cx="54" cy="54" r={r} className="aw-ring-track" />
        <circle cx="54" cy="54" r={r} className="aw-ring-fill" stroke="url(#aw-ring-fill)" strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} transform="rotate(-90 54 54)" />
        {due > 0 && due < 100 && <circle cx={54 + r * Math.cos(tick)} cy={54 + r * Math.sin(tick)} r="3.5" className="aw-ring-due" />}
      </svg>
      <span className="aw-ring-text" aria-hidden="true">
        <span className="aw-ring-pct">{Math.floor(pct > 0 && pct < 1 ? 1 : shown)}%</span>
        <span className="aw-ring-of">of target</span>
      </span>
    </div>
  )
}

/** The last 30 days of sales as a soft line with a glow under it; the last day with sales gets a dot. */
function Spark({ values }: { values: number[] }) {
  const W = 320
  const H = 64
  const max = Math.max(...values, 1)
  const step = values.length > 1 ? W / (values.length - 1) : W
  const pts = values.map((v, i) => [i * step, H - 4 - (v / max) * (H - 10)] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const last = pts[pts.length - 1]
  if (values.length < 2 || !last) return null
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="aw-spark" aria-hidden="true">
      <defs>
        <linearGradient id="aw-spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#8fb0ff" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#8fb0ff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${W},${H} L0,${H} Z`} fill="url(#aw-spark-fill)" />
      <path d={line} className="aw-spark-line" pathLength={1} />
    </svg>
  )
}

/* ---------------------------------------------------------------- tiles */

interface Tile {
  key: string
  icon: ComponentType<{ className?: string }>
  hue: string
  label: string
  value: number
  format: (n: number) => string
  note?: ReactNode
  tone?: 'over' | 'warn' | 'good'
  to?: string
}

/** Money and the plant in small tiles, two to a row. Only what the user may see, and only what has something to say. */
function Tiles({ d, go }: { d: HomeData; go: (to?: string) => (() => void) | undefined }) {
  const tiles = useMemo(() => {
    const out: Tile[] = []
    const m = d.money
    if (m?.total != null) {
      out.push({ key: 'cash', icon: RiBankLine, hue: '#5b8cff', label: 'Bank and cash', value: num(m.total), format: shortRupees, note: m.accounts ? plural(m.accounts, 'account', 'accounts') : undefined, to: '/accounts/bank' })
    }
    const received = d.finance?.received
    if (received) {
      const total = num(received.total)
      const who = received.customers.length + received.more
      out.push({ key: 'in', icon: RiHandCoinLine, hue: '#2fd3a0', label: 'Received this month', value: total, format: shortRupees, note: total > 0 ? plural(who, 'customer', 'customers') : 'Nothing received yet' })
    }
    const due = d.finance?.due
    if (due) {
      const late = num(due.late.total)
      out.push({
        key: 'late', icon: RiWallet3Line, hue: '#ff6b7d', label: 'Overdue from customers', value: late, format: shortRupees,
        note: late > 0 ? plural(due.late.parties, 'customer', 'customers') : 'Nobody is late', tone: late > 0 ? 'over' : 'good', to: '/reports/outstanding',
      })
    }
    const jw = d.jobwork
    if (jw) {
      out.push({
        key: 'parts', icon: RiTruckLine, hue: '#b78cff', label: 'Customer parts in plant', value: num(jw.stock.value), format: shortRupees,
        note: jw.challans === 0 ? 'No open challans' : jw.over_limit > 0 ? `${plural(jw.over_limit, 'challan', 'challans')} past limit` : plural(jw.challans, 'challan', 'challans'),
        tone: jw.over_limit > 0 ? 'over' : undefined, to: '/gate/pending-challans',
      })
    }
    const p = d.production
    if (p) {
      const made = num(p.month.made)
      const unit = unitWord(p.unit, made)
      out.push({
        key: 'made', icon: RiSettings3Line, hue: '#ffb547', label: 'Processed this month', value: made, format: (n) => `${compact(n)}${unit && made > 0 ? ` ${unit}` : ''}`,
        note: made <= 0 ? 'Nothing processed yet' : p.month.rej_pct != null ? `${p.month.rej_pct}% rejected` : undefined, to: '/production/register',
      })
    }
    const st = d.stock
    if (st) {
      out.push({
        key: 'low', icon: RiBox3Line, hue: '#ff9a4d', label: 'Items low in stock', value: st.low_count, format: (n) => whole(n),
        note: st.configured === 0 ? 'No minimum levels set' : st.out_count > 0 ? `${whole(st.out_count)} out of stock` : st.low_count > 0 ? `of ${whole(st.configured)} watched` : 'All above minimum',
        tone: st.out_count > 0 ? 'over' : st.low_count > 0 ? 'warn' : st.configured > 0 ? 'good' : undefined, to: '/reports/stock',
      })
    }
    return out
  }, [d])
  if (!tiles.length) return null
  return (
    <section aria-label="Key figures">
      <h2 className="aw-h2 aw-rise" style={delay(4)}>At a glance</h2>
      <ul className="aw-tiles">
        {tiles.map((t, i) => {
          const open = go(t.to)
          const inner = (
            <>
              <span className="aw-tile-head">
                <span className="aw-tile-icon" style={{ '--aw-hue': t.hue } as CSSProperties} aria-hidden="true"><t.icon className="size-[18px]" /></span>
                {open && <RiArrowRightUpLine className="size-4 text-white/40" aria-hidden="true" />}
              </span>
              <span className="aw-tile-label">{t.label}</span>
              <span className="aw-tile-value"><CountUp value={t.value} format={t.format} /></span>
              {t.note && <span className={cn('aw-tile-note', t.tone && `is-${t.tone}`)}>{t.note}</span>}
            </>
          )
          return (
            <li key={t.key} className="aw-rise" style={delay(5 + i)}>
              {open ? <button type="button" className="aw-glass aw-tile aw-tap" onClick={open}>{inner}</button> : <div className="aw-glass aw-tile">{inner}</div>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** 3,57,186 → "3.6 lakh"; smaller counts in full. */
function compact(n: number) {
  if (n >= 1e7) return `${(n / 1e7).toFixed(1).replace(/\.0$/, '')} crore`
  if (n >= 1e5) return `${(n / 1e5).toFixed(1).replace(/\.0$/, '')} lakh`
  return whole(n)
}

/* ------------------------------------------------------------- attention */

/** The three most pressing things, as sentences; a tap goes straight to the screen that deals with it. */
function Attention({ items, go }: { items: AttentionItem[]; go: (to?: string) => (() => void) | undefined }) {
  const top = items.slice(0, 3)
  const more = items.length - top.length
  return (
    <section aria-labelledby="aw-attention">
      <h2 id="aw-attention" className="aw-h2 aw-rise" style={delay(10)}>Needs attention <span className="aw-count">{whole(items.length)}</span></h2>
      <ul className="aw-glass aw-list aw-rise" style={delay(11)}>
        {top.map((item) => {
          const open = go(item.to)
          const Icon = item.tone === 'error' ? RiAlertFill : item.tone === 'warning' ? RiTimeFill : RiCheckboxCircleFill
          const inner = (
            <>
              <span className={cn('aw-dot', `is-${item.tone}`)} aria-hidden="true"><Icon className="size-4" /></span>
              <span className="min-w-0 flex-1">{attentionSentence(item)}</span>
              {open && <RiArrowRightLine className="size-4 shrink-0 text-white/40" aria-hidden="true" />}
            </>
          )
          return <li key={item.key}>{open ? <button type="button" className="aw-row aw-tap" onClick={open}>{inner}</button> : <div className="aw-row">{inner}</div>}</li>
        })}
        {more > 0 && <li className="aw-more">{plural(more, 'more thing', 'more things')} on the Home screen</li>}
      </ul>
    </section>
  )
}

/** Nothing pending: said once, calmly, in place of the list. */
function AllClear() {
  return (
    <section className="aw-glass aw-panel aw-rise" style={delay(10)}>
      <div className="flex items-center gap-3">
        <span className="aw-dot is-good" aria-hidden="true"><RiCheckboxCircleFill className="size-5" /></span>
        <span className="min-w-0">
          <span className="block text-[16px] font-semibold leading-6">All clear</span>
          <span className="aw-sub block">Nothing needs attention right now.</span>
        </span>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------- production */

/** The last 14 days in the plant as bars that grow in one after another; the rejected share sits on top in red. */
function Production({ d, onOpen }: { d: HomeData; onOpen?: () => void }) {
  const p = d.production!
  const days = p.series
  const max = Math.max(...days.map((x) => num(x.made)), 1)
  const best = days.reduce((a, b) => (num(b.made) > num(a.made) ? b : a), days[0]!)
  const unit = unitWord(p.unit, num(best?.made))
  const body = (
    <>
      <span className="block text-[16px] font-semibold leading-6">Last 14 days in the plant</span>
      {p.top_reason && <span className="aw-sub block">Top rejection reason: {p.top_reason}</span>}
      <div className="aw-bars" aria-hidden="true">
        {days.map((x, i) => {
          const made = num(x.made)
          const rej = num(x.rejected)
          return (
            <span key={x.date} className="aw-bar" style={{ '--h': `${Math.max((made / max) * 100, made ? 4 : 1.5)}%`, '--i': i } as CSSProperties}>
              {rej > 0 && <span className="aw-bar-rej" style={{ height: `${Math.max((rej / Math.max(made, 1)) * 100, 6)}%` }} />}
            </span>
          )
        })}
      </div>
      {best && num(best.made) > 0 && (
        <p className="aw-sub">Best day: {shortDate(best.date)}, {whole(num(best.made))}{unit ? ` ${unit}` : ''} · <span className="text-[#ff8b98]">red</span> is rejected</p>
      )}
    </>
  )
  return (
    <section className="aw-rise" style={delay(12)} aria-label="Production, last 14 days">
      {onOpen ? <button type="button" className="aw-glass aw-panel aw-tap" onClick={onOpen}>{body}</button> : <div className="aw-glass aw-panel">{body}</div>}
    </section>
  )
}
