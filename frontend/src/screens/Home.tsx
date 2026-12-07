import {
  RiAddLine, RiBuilding2Line, RiCalendarLine, RiDraftLine, RiErrorWarningLine, RiEyeLine, RiEyeOffLine, RiFileList3Line,
  RiHistoryLine, RiLock2Line, RiLoginBoxLine, RiMoneyRupeeCircleLine, RiQrCodeLine, RiSearchLine, RiShoppingCart2Line, RiUser3Line,
  RiWallet3Line,
} from '@remixicon/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { AuditEntry, Company, Dashboard as DashboardData, SalesInvoice } from '../api/types'
import { useSession } from '../auth/session'
import { useStates } from '../components/MasterScreen'
import {
  Button, ButtonLink, Card, Checkbox, cn, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, Notice, PageHeader, Select, StatCard,
  StatusBadge, Table, Td, TextArea, TextInput, Th, Tr, useDebounced,
} from '../components/ui'
import { date as fmtDate, dateTime, money, today } from '../format'

/* ------------------------------------------------------------------- login */

export function Login() {
  const { user, login } = useSession()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  if (user) return <Navigate to="/" replace />

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await login(username, password)
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-bg-weak-50 p-4">
      <form onSubmit={submit} className="w-full max-w-[440px] rounded-20 bg-bg-white-0 p-7 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 sm:p-8">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <div className="mb-2 flex size-16 items-center justify-center rounded-full bg-gradient-to-b from-primary-alpha-16 to-transparent">
            <div className="flex size-12 items-center justify-center rounded-full bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
              <RiUser3Line className="size-6 text-text-sub-600" />
            </div>
          </div>
          <h1 className="text-title-h5 text-text-strong-950">Welcome back</h1>
          <p className="text-paragraph-md text-text-sub-600">Sign in to billing and stores</p>
        </div>
        <div className="mb-6 h-px bg-stroke-soft-200" />
        {Boolean(error) && <ErrorBanner error={error} />}
        <div className="flex flex-col gap-3">
          <Field label="Username">
            <TextInput size="medium" icon={RiUser3Line} autoFocus autoComplete="username" placeholder="Your username" value={username} onChange={setUsername} />
          </Field>
          <Field label="Password">
            <div className="relative">
              <TextInput
                size="medium"
                icon={RiLock2Line}
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="••••••••••"
                value={password}
                onChange={setPassword}
                inputClassName="pr-8"
              />
              <button
                type="button"
                onClick={() => setShow((s) => !s)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-soft-400 hover:text-text-sub-600"
                aria-label={show ? 'Hide password' : 'Show password'}
              >
                {show ? <RiEyeOffLine className="size-5" /> : <RiEyeLine className="size-5" />}
              </button>
            </div>
          </Field>
        </div>
        <Button tone="primary" size="medium" type="submit" icon={RiLoginBoxLine} className="mt-6 w-full" disabled={busy || !username || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <p className="mt-5 text-center text-paragraph-xs text-text-soft-400">Forgot your password? Ask your administrator to reset it.</p>
      </form>
    </div>
  )
}

/* --------------------------------------------------------------- dashboard */

interface RegisterRow {
  kind: 'invoice' | 'note'
  date: string
  grand_total: string
}

interface AgeingRow {
  party: number
  party_name: string
  not_due: string
  total: string
}

function daysAgo(n: number) {
  const d = new Date()
  d.setDate(d.getDate() - n)
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** ₹12.3L / ₹4.5Cr style short amounts for axis labels and tiles. */
function shortInr(n: number) {
  const abs = Math.abs(n)
  if (abs >= 1e7) return `₹${(n / 1e7).toFixed(abs >= 1e8 ? 0 : 1)}Cr`
  if (abs >= 1e5) return `₹${(n / 1e5).toFixed(abs >= 1e6 ? 0 : 1)}L`
  if (abs >= 1e3) return `₹${(n / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}K`
  return `₹${Math.round(n)}`
}

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function Dashboard() {
  const { company, user, can } = useSession()
  const data = useQuery({ queryKey: ['dashboard'], queryFn: () => api<DashboardData>('/sales/dashboard/'), refetchInterval: 60_000 })
  const d = data.data
  const canInvoices = can('sales.view_salesinvoice')
  const canAgeing = can('accounts.view_openitem')

  return (
    <div>
      <PageHeader
        title={`${greeting()}, ${user?.first_name || user?.username}`}
        description={`${company?.name} · ${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`}
      >
        {can('sales.add_customerorder') && <ButtonLink to="/sales/orders/new" icon={RiShoppingCart2Line}>New order</ButtonLink>}
        {can('sales.add_salesinvoice') && <ButtonLink tone="primary" to="/sales/invoices/new" icon={RiAddLine}>New invoice</ButtonLink>}
      </PageHeader>
      <ErrorBanner error={data.error} />
      {d && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
          <StatCard label="Sales today" icon={RiMoneyRupeeCircleLine} value={`₹${money(d.sales_today)}`} sub="Posted invoices, incl. GST" />
          <StatCard label="Sales this month" icon={RiCalendarLine} tone="feature" value={`₹${money(d.sales_month)}`} sub={`${d.invoices_month} invoices`} />
          <StatCard
            label="Receivable"
            icon={RiWallet3Line}
            tone="success"
            to="/reports/outstanding"
            value={`₹${money(d.receivable)}`}
            sub={<span className={cn(Number(d.overdue) > 0 && 'text-error-base')}>₹{money(d.overdue)} overdue</span>}
          />
          <StatCard label="Draft invoices" icon={RiDraftLine} tone="warning" to="/sales/invoices" value={d.drafts} sub="Not yet posted" />
          <StatCard
            label="E-invoices waiting"
            icon={RiQrCodeLine}
            tone="information"
            to="/gst/einvoices"
            value={d.einvoice_pending}
            sub={<span className={cn(d.einvoice_failed > 0 && 'text-error-base')}>{d.einvoice_failed} failed</span>}
          />
          <StatCard label="Open orders" icon={RiShoppingCart2Line} tone="primary" to="/sales/orders" value={d.open_orders} sub="Waiting to be invoiced" />
        </div>
      )}
      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        {canInvoices && <SalesTrend />}
        {canAgeing && <TopReceivables />}
      </div>
      {canInvoices && <RecentInvoices />}
    </div>
  )
}

function SalesTrend() {
  const from = daysAgo(29)
  const to = today()
  const report = useQuery({
    queryKey: ['sales-register', from, to],
    queryFn: () => api<{ rows: RegisterRow[] }>(`/sales/sales-register/${qs({ from, to })}`),
  })
  const days = Array.from({ length: 30 }, (_, i) => daysAgo(29 - i))
  const totals = new Map(days.map((d) => [d, 0]))
  for (const r of report.data?.rows ?? []) {
    if (r.kind === 'invoice' && totals.has(r.date)) totals.set(r.date, totals.get(r.date)! + Number(r.grand_total))
  }
  const series = days.map((d) => ({ date: d, value: totals.get(d)! }))
  const sum = series.reduce((s, p) => s + p.value, 0)
  return (
    <Card
      title="Sales, last 30 days"
      description="Posted invoice value per day, including GST"
      icon={RiFileList3Line}
      actions={<ButtonLink size="xxsmall" to="/reports/sales-register">Sales register</ButtonLink>}
    >
      <div className="mb-4 flex items-baseline gap-2">
        <span className="text-title-h5 tabular-nums text-text-strong-950">₹{money(sum)}</span>
        <span className="text-paragraph-sm text-text-sub-600">in 30 days</span>
      </div>
      <ErrorBanner error={report.error} />
      <BarChart data={series} loading={report.isLoading} />
    </Card>
  )
}

/** Single-series daily bar chart with hover tooltip. Inline SVG, themed by CSS variables. */
function BarChart({ data, loading }: { data: { date: string; value: number }[]; loading?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  const [hover, setHover] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const height = 220
  const pad = { top: 8, right: 0, bottom: 24, left: 52 }
  const plotW = Math.max(width - pad.left - pad.right, 10)
  const plotH = height - pad.top - pad.bottom
  const rawMax = Math.max(...data.map((p) => p.value), 0)
  // A "nice" top for the axis: 1, 2 or 5 × 10^n
  const mag = rawMax > 0 ? 10 ** Math.floor(Math.log10(rawMax)) : 1
  const top = rawMax > 0 ? ([1, 2, 5, 10].map((m) => m * mag).find((v) => v >= rawMax) ?? 10 * mag) : 1
  const ticks = rawMax > 0 ? [0, top / 2, top] : [0]
  const slot = plotW / data.length
  const gap = 2
  const barW = Math.max(slot - gap, 1)
  const y = (v: number) => pad.top + plotH - (v / top) * plotH
  const label = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

  return (
    <div ref={wrap} className="relative w-full" onMouseLeave={() => setHover(null)}>
      <svg width={width} height={height} role="img" aria-label="Daily sales for the last 30 days" className="block overflow-visible">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} className="stroke-stroke-soft-200" strokeDasharray={t === 0 ? undefined : '3 3'} />
            <text x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-text-soft-400 text-[11px]">
              {shortInr(t)}
            </text>
          </g>
        ))}
        {data.map((p, i) => {
          const x = pad.left + i * slot + gap / 2
          const h = Math.max(y(0) - y(p.value), p.value > 0 ? 2 : 0)
          const r = Math.min(4, barW / 2, h)
          const yTop = y(0) - h
          // Rounded top corners, square at the baseline
          const path = h > 0 ? `M${x},${y(0)} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${y(0)} Z` : ''
          return (
            <g key={p.date}>
              {path && <path d={path} className={cn('fill-primary-base transition-opacity', hover !== null && hover !== i && 'opacity-40')} />}
              {/* Hit target: the whole column, taller than the bar */}
              <rect x={pad.left + i * slot} y={pad.top} width={slot} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
              {(i % 5 === 4 || i === 0) && (
                <text x={x + barW / 2} y={height - 6} textAnchor="middle" className="fill-text-soft-400 text-[11px]">
                  {label(p.date)}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {hover !== null && data[hover] && (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg bg-bg-strong-950 px-2.5 py-1.5 text-paragraph-xs text-text-white-0 shadow-regular-md"
          style={{ left: pad.left + hover * slot + slot / 2, top: Math.min(y(data[hover].value), y(0) - 2) - 6 }}
        >
          <div className="text-label-xs">{label(data[hover].date)}</div>
          <div className="tabular-nums">₹{money(data[hover].value)}</div>
        </div>
      )}
      {(loading || rawMax === 0) && (
        <div className="absolute inset-0 flex items-center justify-center bg-bg-white-0/60 text-paragraph-sm text-text-sub-600">
          {loading ? 'Loading…' : 'No posted invoices in the last 30 days.'}
        </div>
      )}
      <table className="sr-only">
        <caption>Daily sales, last 30 days</caption>
        <tbody>
          {data.map((p) => (
            <tr key={p.date}>
              <th>{p.date}</th>
              <td>{money(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function TopReceivables() {
  const asOn = today()
  const ageing = useQuery({ queryKey: ['ageing', asOn], queryFn: () => api<AgeingRow[]>(`/accounts/outstanding/ageing/${qs({ as_on: asOn })}`) })
  const rows = [...(ageing.data ?? [])].sort((a, b) => Number(b.total) - Number(a.total)).slice(0, 6)
  const max = Math.max(...rows.map((r) => Number(r.total)), 1)
  return (
    <Card
      title="Top receivables"
      description="Largest customer balances today"
      icon={RiWallet3Line}
      actions={<ButtonLink size="xxsmall" to="/reports/outstanding">Ageing</ButtonLink>}
    >
      <ErrorBanner error={ageing.error} />
      {!ageing.isLoading && rows.length === 0 && <p className="py-8 text-center text-paragraph-sm text-text-sub-600">Nothing outstanding.</p>}
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {rows.map((r) => {
          const total = Number(r.total)
          const overdue = Math.max(total - Number(r.not_due), 0)
          return (
            <li key={r.party}>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="truncate text-label-sm text-text-strong-950">{r.party_name}</span>
                <span className="shrink-0 text-label-sm tabular-nums text-text-strong-950">₹{money(total)}</span>
              </div>
              <div className="flex h-1.5 overflow-hidden rounded-full bg-bg-soft-200" style={{ width: `${Math.max((total / max) * 100, 4)}%` }}>
                <div className="h-full bg-primary-base" style={{ width: `${total > 0 ? ((total - overdue) / total) * 100 : 0}%` }} />
                <div className="h-full bg-error-base" style={{ width: `${total > 0 ? (overdue / total) * 100 : 0}%`, marginLeft: overdue > 0 && total > overdue ? 2 : 0 }} />
              </div>
              {overdue > 0 && (
                <div className="mt-1 flex items-center gap-1 text-paragraph-xs text-error-base">
                  <RiErrorWarningLine className="size-3.5" /> ₹{money(overdue)} overdue
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {rows.length > 0 && (
        <div className="mt-5 flex gap-4 border-t border-stroke-soft-200 pt-4 text-paragraph-xs text-text-sub-600">
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-primary-base" /> Not yet due</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-error-base" /> Overdue</span>
        </div>
      )}
    </Card>
  )
}

function RecentInvoices() {
  const list = useQuery({
    queryKey: ['/sales/invoices', 'recent'],
    queryFn: () => api<Page<SalesInvoice>>(`/sales/invoices/${qs({ ordering: '-date', page_size: 6 })}`),
  })
  const rows = list.data?.results ?? []
  return (
    <Card
      className="mt-6"
      title="Recent invoices"
      icon={RiFileList3Line}
      actions={<ButtonLink size="xxsmall" to="/sales/invoices">View all</ButtonLink>}
      flush
      bodyClassName="p-2"
    >
      <ErrorBanner error={list.error} />
      <Table>
        <thead>
          <tr>
            <Th>Number</Th>
            <Th>Date</Th>
            <Th>Customer</Th>
            <Th align="right">Total</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Tr key={r.id}>
              <Td strong>
                <Link to={`/sales/invoices/${r.id}`}>{r.number || `Draft #${r.id}`}</Link>
              </Td>
              <Td muted>{fmtDate(r.date)}</Td>
              <Td>{r.party_name}</Td>
              <Td align="right" strong>₹{money(r.grand_total)}</Td>
              <Td><StatusBadge status={r.status} label={r.status_display} /></Td>
            </Tr>
          ))}
          {!list.isLoading && rows.length === 0 && <EmptyRow colSpan={5}>No invoices yet.</EmptyRow>}
        </tbody>
      </Table>
    </Card>
  )
}

/* -------------------------------------------------------- company settings */

export function CompanySettings() {
  const { company, refresh, can } = useSession()
  const states = useStates()
  const [form, setForm] = useState<Partial<Company>>({})
  useEffect(() => { if (company) setForm(company) }, [company])
  const save = useMutation({
    mutationFn: () => api<Company>(`/companies/${company!.id}/`, { method: 'PATCH', json: { ...form, financial_years: undefined } }),
    onSuccess: () => void refresh(),
  })
  const editable = can('core.change_company')
  const set = (patch: Partial<Company>) => setForm((f) => ({ ...f, ...patch }))
  const text = (name: keyof Company, label: string, extra: { wide?: boolean; hint?: string; maxLength?: number } = {}) => (
    <Field label={label} error={fieldError(save.error, name)} wide={extra.wide} hint={extra.hint}>
      <TextInput value={form[name] as string} maxLength={extra.maxLength} onChange={(v) => set({ [name]: v } as Partial<Company>)} />
    </Field>
  )
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <PageHeader title="Company settings" code="S9001" icon={RiBuilding2Line} description="Printed on invoices and used for GST returns.">
        {editable && <Button tone="primary" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>}
      </PageHeader>
      <ErrorBanner error={save.error} />
      {save.isSuccess && <Notice tone="success">Saved.</Notice>}
      <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
        <Card title="Identity" description="Names and registrations">
          <FormGrid>
            {text('code', 'Code', { maxLength: 10 })}
            {text('name', 'Trade name', { wide: true })}
            {text('legal_name', 'Legal name', { wide: true, hint: 'As registered for GST; printed on invoices' })}
            {text('gstin', 'GSTIN', { maxLength: 15 })}
            {text('pan', 'PAN', { maxLength: 10 })}
            {text('cin', 'CIN')}
          </FormGrid>
        </Card>
        <Card title="Address and contact">
          <FormGrid>
            {text('address1', 'Address line 1', { wide: true })}
            {text('address2', 'Address line 2', { wide: true })}
            {text('city', 'City')}
            <Field label="State" error={fieldError(save.error, 'state')}>
              <Select value={form.state ?? ''} onChange={(v) => set({ state: Number(v) })} options={(states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))} />
            </Field>
            {text('pincode', 'PIN code', { maxLength: 6 })}
            {text('phone', 'Phone')}
            {text('email', 'Email')}
          </FormGrid>
        </Card>
        <Card title="Bank details" description="Printed on invoices for payment">
          <FormGrid>
            {text('bank_name', 'Bank name')}
            {text('bank_account_no', 'Bank account no.')}
            {text('bank_ifsc', 'IFSC', { maxLength: 11 })}
            {text('bank_branch', 'Bank branch')}
          </FormGrid>
        </Card>
        <Card title="Invoicing">
          <FormGrid>
            <Field label="Lines under the company name" full hint="For example: An IATF 16949:2016 certified company, what you do, head office address">
              <TextArea rows={3} value={form.invoice_tagline ?? ''} onChange={(v) => set({ invoice_tagline: v })} />
            </Field>
            <Field label="Invoice terms & conditions" full>
              <TextArea rows={3} value={form.invoice_terms ?? ''} onChange={(v) => set({ invoice_terms: v })} />
            </Field>
            <div className="col-span-full flex flex-col gap-1">
              <Checkbox label="E-invoicing applies (queue IRN for B2B, SEZ and export invoices)" checked={Boolean(form.einvoice_enabled)} onChange={(v) => set({ einvoice_enabled: v })} />
              <Checkbox label="Round invoice totals to the nearest rupee" checked={Boolean(form.round_off_invoice)} onChange={(v) => set({ round_off_invoice: v })} />
              <Checkbox label="Allow invoicing without enough stock" checked={Boolean(form.allow_negative_stock)} onChange={(v) => set({ allow_negative_stock: v })} />
            </div>
          </FormGrid>
        </Card>
      </fieldset>
    </form>
  )
}

/* --------------------------------------------------------------- audit log */

export function AuditLog() {
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('')
  const debounced = useDebounced(search, 300)
  const log = useQuery({ queryKey: ['/audit-logs', debounced, action], queryFn: () => api<Page<AuditEntry>>(`/audit-logs/${qs({ search: debounced, action })}`) })
  const rows = log.data?.results ?? []
  return (
    <div>
      <PageHeader title="Audit log" code="S8016" icon={RiHistoryLine} description="Every change, posting, e-invoice and sign-in, newest first." />
      <ErrorBanner error={log.error} />
      <Card flush>
        <div className="flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 px-5 py-3">
          <TextInput icon={RiSearchLine} className="w-72" placeholder="User, record, model" aria-label="Search" value={search} onChange={setSearch} />
          <Select aria-label="Action" className="w-44" value={action} placeholder="All actions" onChange={setAction}
            options={['CREATE', 'UPDATE', 'DELETE', 'POST', 'CANCEL', 'EINVOICE', 'EMAIL', 'LOGIN'].map((a) => ({ value: a, label: a[0] + a.slice(1).toLowerCase() }))} />
        </div>
        <div className="p-2">
          <Table>
            <thead><tr><Th>When</Th><Th>User</Th><Th>Action</Th><Th>Record</Th><Th>Details</Th><Th>IP</Th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <Tr key={e.id}>
                  <Td className="whitespace-nowrap" muted>{dateTime(e.created_at)}</Td>
                  <Td strong>{e.user_name || 'system'}</Td>
                  <Td className="capitalize">{e.action.toLowerCase()}</Td>
                  <Td>{e.object_repr} <span className="text-paragraph-xs text-text-soft-400">{e.model}</span></Td>
                  <Td className="max-w-[420px] truncate font-mono text-paragraph-xs" muted title={Object.keys(e.changes).length ? JSON.stringify(e.changes) : undefined}>
                    {Object.keys(e.changes).length ? JSON.stringify(e.changes) : ''}
                  </Td>
                  <Td muted className="text-paragraph-xs">{e.ip_address}</Td>
                </Tr>
              ))}
              {!log.isLoading && rows.length === 0 && <EmptyRow colSpan={6} icon={RiHistoryLine}>No entries.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
    </div>
  )
}
