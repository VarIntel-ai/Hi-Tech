import {
  RiBankLine, RiBookletLine, RiCalendarCheckLine, RiPrinterLine, RiToolsLine, RiDownload2Line, RiFileExcel2Line, RiFundsLine, RiPercentLine, RiPieChartLine, RiScales2Line,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, downloadFile, qs } from '../../api/client'
import type { LedgerAccount } from '../../api/types'
import { useSession } from '../../auth/session'
import { Lookup } from '../../components/Lookup'
import {
  Button, Card, cn, EmptyRow, ErrorBanner, FilterBar, InlineField, Notice, PageHeader, Select, Table, Td, TextInput, Tf, Th, Tr, useFilters,
} from '../../components/ui'
import { date, money, today } from '../../format'
import { useBooks } from './Vouchers'
import { CardFigures, Cards } from '../../components/CardList'
import { useIsPhone } from '../../platform/screen'
import { useTdsSections } from '../purchase/Suppliers'

const num = (v: string | number | null | undefined) => Number(v || 0)
/** Debit-positive balance shown the accountant's way: 1,000.00 Dr / 500.00 Cr. */
const drcr = (v: string | number) => (num(v) === 0 ? '—' : `${money(Math.abs(num(v)))} ${num(v) > 0 ? 'Dr' : 'Cr'}`)
const fyStart = () => {
  const d = new Date()
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1
  return `${y}-04-01`
}

function toCsv(rows: Record<string, unknown>[], filename: string) {
  if (!rows.length) return
  const cols = Object.keys(rows[0])
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const url = URL.createObjectURL(new Blob([[cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n')], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function Period({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  return <>
    <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={setFrom} /></InlineField>
    <InlineField label="To"><TextInput type="date" className="w-40" value={to} onChange={setTo} /></InlineField>
  </>
}

// ---------------------------------------------------------------- ledger statement

interface Statement { account: string; opening: string; closing: string; rows: { date: string; voucher_type: string; number: string; particulars: string; narration: string; debit: string; credit: string; balance: string }[] }

export function LedgerStatement() {
  // ledger, from and to may come in the address (deep links from the trial balance and the dashboard).
  const f = useFilters({ ledger: '', from: fyStart(), to: today() })
  const { from, to } = f.applied
  const ledger = Number(f.applied.ledger) || null
  const st = useQuery({
    queryKey: ['/accounts/ledgers/statement', ledger, from, to],
    queryFn: () => api<Statement>(`/accounts/ledgers/${ledger}/statement/${qs({ from, to })}`),
    enabled: Boolean(ledger),
  })
  const rows = st.data?.rows ?? []
  const isPhone = useIsPhone()
  return (
    <div>
      <PageHeader title="Ledger statement" icon={RiBookletLine} description="Every entry on one account, with the running balance.">
        {!isPhone && <Button icon={RiPrinterLine} disabled={!st.data} onClick={() => window.print()}>Print</Button>}
        {!isPhone && <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows, `ledger-${ledger}-${from}-${to}.csv`)}>Export CSV</Button>}
      </PageHeader>
      {st.data && <h2 className="mb-2 hidden text-label-lg print:block">{st.data.account} · {date(from)} – {date(to)}</h2>}
      <ErrorBanner error={st.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <div className="w-96"><Lookup<LedgerAccount> endpoint="/accounts/ledgers/" value={Number(f.draft.ledger) || null} display={(a) => `${a.name} (${a.group_name})`} aria-label="Account" placeholder="Choose an account"
            onChange={(id) => f.set('ledger')(id ? String(id) : '')} /></div>
          <Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} />
        </FilterBar>
        {isPhone ? (
          <div className="p-2">
            {!ledger ? <p className="py-8 text-center text-paragraph-sm text-text-sub-600">Choose an account.</p> : st.data && <>
              <p className="mb-3 flex justify-between gap-3 px-1 text-label-md text-text-strong-950"><span className="text-text-sub-600">Opening balance</span><span className="tabular-nums">{drcr(st.data.opening)}</span></p>
              <Cards items={rows.map((r, i) => ({ r, i }))} getKey={({ i }) => i} empty="No entries in this period." render={({ r }) => (
                <span className="flex min-w-0 flex-col gap-1 text-left">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-label-md text-text-strong-950">{r.number}</span>
                  <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{num(r.debit) ? `Dr ${money(r.debit)}` : `Cr ${money(r.credit)}`}</span>
                </span>
                <span className="truncate text-paragraph-sm text-text-sub-600">{date(r.date)} · {r.voucher_type}{r.narration ? ` · ${r.narration}` : ''}</span>
                <span className="text-paragraph-xs text-text-sub-600">Balance <span className="tabular-nums text-text-strong-950">{drcr(r.balance)}</span></span>
                </span>
              )} />
              <p className="mt-3 flex justify-between gap-3 px-1 text-label-md text-text-strong-950"><span className="text-text-sub-600">Closing balance</span><span className="tabular-nums">{drcr(st.data.closing)}</span></p>
            </>}
          </div>
        ) : (
        <div className="p-2">
          <Table>
            <thead><tr><Th>Date</Th><Th>Type</Th><Th>Number</Th><Th>Particulars</Th><Th>Narration</Th><Th align="right">Debit</Th><Th align="right">Credit</Th><Th align="right">Balance</Th></tr></thead>
            <tbody>
              {st.data && <Tr><Td colSpan={7} muted>Opening balance</Td><Td align="right" strong className="tabular-nums">{drcr(st.data.opening)}</Td></Tr>}
              {rows.map((r, i) => (
                <Tr key={i}>
                  <Td className="whitespace-nowrap">{date(r.date)}</Td><Td muted>{r.voucher_type}</Td><Td strong className="whitespace-nowrap">{r.number}</Td>
                  <Td className="max-w-[260px] truncate" title={r.particulars}>{r.particulars}</Td>
                  <Td muted className="max-w-[300px] truncate">{r.narration}</Td>
                  <Td align="right" className="tabular-nums">{num(r.debit) ? money(r.debit) : ''}</Td>
                  <Td align="right" className="tabular-nums">{num(r.credit) ? money(r.credit) : ''}</Td>
                  <Td align="right" className="whitespace-nowrap tabular-nums">{drcr(r.balance)}</Td>
                </Tr>
              ))}
              {!ledger && <EmptyRow colSpan={8} icon={RiBookletLine}>Choose an account.</EmptyRow>}
              {st.data && rows.length === 0 && <EmptyRow colSpan={8} icon={RiBookletLine}>No entries in this period.</EmptyRow>}
            </tbody>
            {st.data && (
              <tfoot><tr>
                <Tf colSpan={5}>Closing balance</Tf>
                <Tf align="right" className="tabular-nums">{money(rows.reduce((s, r) => s + num(r.debit), 0))}</Tf>
                <Tf align="right" className="tabular-nums">{money(rows.reduce((s, r) => s + num(r.credit), 0))}</Tf>
                <Tf align="right" className="whitespace-nowrap tabular-nums">{drcr(st.data.closing)}</Tf>
              </tr></tfoot>
            )}
          </Table>
        </div>
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- day book + Tally export

interface DayVoucher { id: number; date: string; voucher_type: string; voucher_type_display: string; number: string; narration: string; is_cancelled: boolean; amount: string; lines: { account: string; code: string; debit: string; credit: string }[] }

const VOUCHER_TYPES = [
  { value: 'SAL', label: 'Sales' }, { value: 'PUR', label: 'Purchase' }, { value: 'CRN', label: 'Credit note' }, { value: 'DBN', label: 'Debit note' },
  { value: 'RCT', label: 'Receipt' }, { value: 'PMT', label: 'Payment' }, { value: 'CTR', label: 'Contra' }, { value: 'JRN', label: 'Journal' },
]

export function DayBook() {
  const f = useFilters({ from: today(), to: today(), type: '' })
  const { from, to, type } = f.applied
  const [fileError, setFileError] = useState<unknown>(null)
  const book = useQuery({
    queryKey: ['/accounts/reports/day-book', from, to, type],
    queryFn: () => api<DayVoucher[]>(`/accounts/reports/day-book/${qs({ from, to, voucher_type: type })}`),
  })
  const rows = book.data ?? []
  return (
    <div>
      <PageHeader title="Day book" code="S8015" icon={RiCalendarCheckLine} description="Every accounting entry in date order, with its debit and credit lines.">
        <Button icon={RiDownload2Line} onClick={() => void downloadFile(`/accounts/reports/tally-export/${qs({ from, to })}`, `tally-${from}-${to}.xml`).catch(setFileError)}>
          Tally XML
        </Button>
      </PageHeader>
      <ErrorBanner error={book.error ?? fileError} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}
          extra={<span className="text-paragraph-xs text-text-sub-600">Tally XML: import in Tally with Import Data → Vouchers. Ledger names must match Tally’s.</span>}>
          <Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} />
          <Select aria-label="Type" className="w-44" value={f.draft.type} placeholder="All types" options={VOUCHER_TYPES} onChange={f.set('type')} />
        </FilterBar>
        <div className="p-2">
          <Table dense>
            <thead><tr><Th>Date</Th><Th>Type</Th><Th>Number</Th><Th>Account</Th><Th align="right">Debit</Th><Th align="right">Credit</Th></tr></thead>
            <tbody>
              {rows.map((v) => (
                <Fragment key={v.id}>
                  <Tr className={cn(v.is_cancelled && 'opacity-50')}>
                    <Td className="whitespace-nowrap">{date(v.date)}</Td>
                    <Td muted>{v.voucher_type_display}</Td>
                    <Td strong className="whitespace-nowrap">{v.number}{v.is_cancelled && <span className="ml-1.5 text-paragraph-xs text-error-base">cancelled</span>}</Td>
                    <Td muted className="max-w-[420px] truncate">{v.narration}</Td><Td /><Td />
                  </Tr>
                  {v.lines.map((l, i) => (
                    <Tr key={`${v.id}-${i}`} className={cn(v.is_cancelled && 'opacity-50')}>
                      <Td /><Td /><Td />
                      <Td className={cn(num(l.credit) && 'pl-8')}>{l.account}</Td>
                      <Td align="right" className="tabular-nums">{num(l.debit) ? money(l.debit) : ''}</Td>
                      <Td align="right" className="tabular-nums">{num(l.credit) ? money(l.credit) : ''}</Td>
                    </Tr>
                  ))}
                </Fragment>
              ))}
              {!book.isLoading && rows.length === 0 && <EmptyRow colSpan={6} icon={RiCalendarCheckLine}>No entries in this period.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- trial balance

interface TbRow { account: number; code: string; name: string; group: string; nature: string; opening: string; debit: string; credit: string; closing: string }

export function TrialBalance() {
  const f = useFilters({ from: fyStart(), to: today() })
  const { from, to } = f.applied
  const tb = useQuery({
    queryKey: ['/accounts/reports/trial-balance', from, to],
    queryFn: () => api<{ rows: TbRow[] }>(`/accounts/reports/trial-balance/${qs({ from, to })}`),
  })
  const rows = tb.data?.rows ?? []
  const groups = [...new Set(rows.map((r) => r.group))]
  const sum = (k: keyof TbRow, sign?: 1 | -1) => rows.reduce((s, r) => s + (sign ? Math.max(0, sign * num(r[k])) : num(r[k])), 0)
  const link = (r: TbRow) => `/accounts/ledger?ledger=${r.account}`
  const isPhone = useIsPhone()
  const navigate = useNavigate()
  return (
    <div>
      <PageHeader title="Trial balance" code="S7036" icon={RiScales2Line} description="Opening balance, movement in the period and closing balance of every account. Total debit must equal total credit.">
        {!isPhone && <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows as unknown as Record<string, unknown>[], `trial-balance-${from}-${to}.csv`)}>Export CSV</Button>}
      </PageHeader>
      <ErrorBanner error={tb.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}><Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} /></FilterBar>
        {isPhone ? (
          <div className="p-2">
            {groups.map((g) => (
              <div key={g} className="mb-3">
                <p className="m-0 px-1 pb-1 pt-2 text-label-xs uppercase tracking-wide text-text-soft-400">{g}</p>
                <Cards items={rows.filter((r) => r.group === g)} getKey={(r) => r.account} onOpen={(r) => navigate(link(r))} render={(r) => (
                  <span className="flex min-w-0 flex-col gap-1 text-left">
                  <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-label-md text-text-strong-950">{r.name}</span>
                  <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{drcr(r.closing)}</span>
                </span>
                  <CardFigures items={[['Opening', drcr(r.opening)], ['Debit', num(r.debit) ? money(r.debit) : '–'], ['Credit', num(r.credit) ? money(r.credit) : '–']]} />
                  </span>
                )} />
              </div>
            ))}
            {!tb.isLoading && rows.length === 0 && <p className="py-8 text-center text-paragraph-sm text-text-sub-600">No balances.</p>}
            {rows.length > 0 && Math.abs(sum('closing')) > 0.005 && <Notice tone="warning" className="mt-3">Debit and credit differ by ₹ {money(Math.abs(sum('closing')))}.</Notice>}
            {rows.length > 0 && <p className="mt-3 flex justify-between gap-3 px-1 text-label-md text-text-strong-950"><span className="text-text-sub-600">Closing Dr / Cr</span><span className="tabular-nums">{money(sum('closing', 1))} / {money(sum('closing', -1))}</span></p>}
          </div>
        ) : (
        <div className="p-2">
          <Table dense>
            <thead><tr><Th>Account</Th><Th align="right">Opening</Th><Th align="right">Debit</Th><Th align="right">Credit</Th><Th align="right">Closing Dr</Th><Th align="right">Closing Cr</Th></tr></thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g}>
                  <tr><td colSpan={6} className="px-3 pb-1 pt-4 text-label-xs uppercase tracking-wide text-text-soft-400">{g}</td></tr>
                  {rows.filter((r) => r.group === g).map((r) => (
                    <Tr key={r.account}>
                      <Td><a className="hover:underline" href={link(r)}>{r.name}</a> <span className="text-paragraph-xs text-text-sub-600">{r.code}</span></Td>
                      <Td align="right" muted className="whitespace-nowrap tabular-nums">{drcr(r.opening)}</Td>
                      <Td align="right" className="tabular-nums">{num(r.debit) ? money(r.debit) : ''}</Td>
                      <Td align="right" className="tabular-nums">{num(r.credit) ? money(r.credit) : ''}</Td>
                      <Td align="right" strong className="tabular-nums">{num(r.closing) > 0 ? money(r.closing) : ''}</Td>
                      <Td align="right" strong className="tabular-nums">{num(r.closing) < 0 ? money(-num(r.closing)) : ''}</Td>
                    </Tr>
                  ))}
                </Fragment>
              ))}
              {!tb.isLoading && rows.length === 0 && <EmptyRow colSpan={6} icon={RiScales2Line}>No balances.</EmptyRow>}
            </tbody>
            {rows.length > 0 && (
              <tfoot><tr>
                <Tf>Total</Tf><Tf />
                <Tf align="right" className="tabular-nums">{money(sum('debit'))}</Tf>
                <Tf align="right" className="tabular-nums">{money(sum('credit'))}</Tf>
                <Tf align="right" className="tabular-nums">{money(sum('closing', 1))}</Tf>
                <Tf align="right" className="tabular-nums">{money(sum('closing', -1))}</Tf>
              </tr></tfoot>
            )}
          </Table>
          {rows.length > 0 && Math.abs(sum('closing')) > 0.005 && <Notice tone="warning" className="mt-3">Debit and credit differ by ₹ {money(Math.abs(sum('closing')))}. Check the opening balances in the ledger master.</Notice>}
        </div>
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- profit & loss, balance sheet

interface Group { group: string; total: string; ledgers: { code: string; name: string; amount: string; account: number | null }[] }

function GroupList({ groups, total, label }: { groups: Group[]; total: string; label: string }) {
  return (
    <Table dense>
      <tbody>
        {groups.map((g) => (
          <Fragment key={g.group}>
            <Tr><Td strong>{g.group}</Td><Td /><Td align="right" strong className="tabular-nums">{money(g.total)}</Td></Tr>
            {g.ledgers.map((l, i) => (
              <Tr key={`${g.group}-${i}`}>
                <Td className="pl-8">{l.account ? <a className="hover:underline" href={`/accounts/ledger?ledger=${l.account}`}>{l.name}</a> : l.name}</Td>
                <Td align="right" muted className="tabular-nums">{money(l.amount)}</Td><Td />
              </Tr>
            ))}
          </Fragment>
        ))}
        {groups.length === 0 && <EmptyRow colSpan={3}>Nothing in this period.</EmptyRow>}
      </tbody>
      <tfoot><tr><Tf colSpan={2}>{label}</Tf><Tf align="right" className="tabular-nums">{money(total)}</Tf></tr></tfoot>
    </Table>
  )
}

export function ProfitLoss() {
  const f = useFilters({ from: fyStart(), to: today() })
  const { from, to } = f.applied
  const pl = useQuery({
    queryKey: ['/accounts/reports/profit-loss', from, to],
    queryFn: () => api<{ income: Group[]; expense: Group[]; total_income: string; total_expense: string; net_profit: string }>(`/accounts/reports/profit-loss/${qs({ from, to })}`),
  })
  const d = pl.data
  const profit = num(d?.net_profit)
  return (
    <div>
      <PageHeader title="Profit & loss" code="S7016" icon={RiFundsLine} description="Income and expenses for the period, from the posted entries." />
      <ErrorBanner error={pl.error} />
      <Card flush className="mb-6"><FilterBar onSearch={() => f.apply()} dirty={f.dirty}
        extra={d && <span className={cn('text-label-md', profit >= 0 ? 'text-success-base' : 'text-error-base')}>{profit >= 0 ? 'Profit' : 'Loss'} ₹ {money(Math.abs(profit))}</span>}>
        <Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} />
      </FilterBar></Card>
      <Notice tone="information">Opening and closing stock are not in the books yet, so this is income minus expenses booked, not the final profit.</Notice>
      {d && (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="Expenses" icon={RiPieChartLine} bodyClassName="p-3"><GroupList groups={d.expense} total={d.total_expense} label="Total expenses" /></Card>
          <Card title="Income" icon={RiFundsLine} bodyClassName="p-3"><GroupList groups={d.income} total={d.total_income} label="Total income" /></Card>
        </div>
      )}
    </div>
  )
}

export function BalanceSheet() {
  const f = useFilters({ as_on: today() })
  const asOn = f.applied.as_on
  const bs = useQuery({
    queryKey: ['/accounts/reports/balance-sheet', asOn],
    queryFn: () => api<{ assets: Group[]; liabilities: Group[]; total_assets: string; total_liabilities: string; difference: string }>(`/accounts/reports/balance-sheet/${qs({ as_on: asOn })}`),
  })
  const d = bs.data
  return (
    <div>
      <PageHeader title="Balance sheet" code="S7015" icon={RiScales2Line} description="What the company owns and owes on a date. Profit to date is shown under liabilities." />
      <ErrorBanner error={bs.error} />
      <Card flush className="mb-6"><FilterBar onSearch={() => f.apply()} dirty={f.dirty}><InlineField label="As on"><TextInput type="date" className="w-40" value={f.draft.as_on} onChange={f.set('as_on')} /></InlineField></FilterBar></Card>
      {d && num(d.difference) !== 0 && <Notice tone="warning">Assets and liabilities differ by ₹ {money(Math.abs(num(d.difference)))}. Usually an opening balance is missing in the ledger master.</Notice>}
      {d && (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="Liabilities" icon={RiScales2Line} bodyClassName="p-3"><GroupList groups={d.liabilities} total={d.total_liabilities} label="Total" /></Card>
          <Card title="Assets" icon={RiScales2Line} bodyClassName="p-3"><GroupList groups={d.assets} total={d.total_assets} label="Total" /></Card>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- bank reconciliation

interface RecoRow { account_voucher: number | null; date: string; number: string; voucher_type: string; narration: string; cheque_no: string; cheque_date: string | null; debit: string; credit: string; cleared_on: string | null; pending: boolean }
interface Reco { book: string; book_balance: string; uncleared_deposits: string; uncleared_payments: string; bank_balance: string; rows: RecoRow[] }

export function BankReconciliation() {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const books = useBooks()
  const banks = (books.data ?? []).filter((b) => b.kind === 'B')
  const f = useFilters({ book: '', as_on: today(), pending: '1' })
  // Until a bank is picked, the first one is shown.
  const bookId = Number(f.applied.book) || banks[0]?.id || null
  const draftBookId = Number(f.draft.book) || banks[0]?.id || null
  const asOn = f.applied.as_on
  const pendingOnly = f.applied.pending === '1'
  const reco = useQuery({
    queryKey: ['/accounts/reports/bank-reco', bookId, asOn],
    queryFn: () => api<Reco>(`/accounts/reports/bank-reco/${qs({ book: bookId, as_on: asOn })}`),
    enabled: Boolean(bookId),
  })
  const clear = useMutation({
    mutationFn: ({ id, on }: { id: number; on: string }) => api(`/accounts/account-vouchers/${id}/clear/`, { method: 'POST', json: { cleared_on: on } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['/accounts/reports/bank-reco'] }),
  })
  const d = reco.data
  const rows = (d?.rows ?? []).filter((r) => !pendingOnly || r.pending)
  const editable = can('accounts.reconcile_accountvoucher')
  const isPhone = useIsPhone()
  return (
    <div>
      <PageHeader title="Bank reconciliation" icon={RiBankLine}
        description="Enter the date the bank cleared each cheque or transfer (from the bank statement). What is not cleared explains the difference between our books and the bank." />
      <ErrorBanner error={reco.error ?? clear.error} />
      {d && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {([
            ['Balance as per our books', drcr(d.book_balance), true],
            ['Less: deposits not yet cleared', money(d.uncleared_deposits), false],
            ['Add: cheques issued, not yet presented', money(d.uncleared_payments), false],
            ['Balance as per bank', drcr(d.bank_balance), true],
          ] as const).map(([label, value, strong]) => (
            <div key={label} className="rounded-xl bg-bg-white-0 px-4 py-3 ring-1 ring-inset ring-stroke-soft-200">
              <div className="text-paragraph-xs text-text-sub-600">{label}</div>
              <div className={cn('mt-1 tabular-nums text-text-strong-950', strong ? 'text-label-lg' : 'text-label-md')}>₹ {value}</div>
            </div>
          ))}
        </div>
      )}
      <Card flush>
          <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
            <Select aria-label="Bank" className="w-72" value={draftBookId ?? ''} onChange={f.set('book')} options={banks.map((b) => ({ value: b.id, label: b.name }))} />
            <InlineField label="As on"><TextInput type="date" className="w-40" value={f.draft.as_on} onChange={f.set('as_on')} /></InlineField>
            <Select aria-label="Show" className="w-44" value={f.draft.pending} onChange={f.set('pending')}
              options={[{ value: '1', label: 'Not cleared only' }, { value: '0', label: 'All entries' }]} />
          </FilterBar>
        {isPhone ? (
          <div className="p-2">
            {!bookId && !books.isLoading ? <p className="py-8 text-center text-paragraph-sm text-text-sub-600">No bank account. Add one in Ledger accounts under the group “Bank Accounts”.</p> : (
              <Cards items={rows.map((r, i) => ({ r, i }))} getKey={({ r, i }) => `${r.number}-${i}`}
                empty={pendingOnly ? 'Everything up to this date is cleared.' : 'No bank entries.'} render={({ r }) => (
                <span className="flex min-w-0 flex-col gap-1.5 text-left">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-label-md text-text-strong-950">{r.number}</span>
                  <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{num(r.debit) ? <span className="text-success-base">+{money(r.debit)}</span> : <span className="text-error-base">−{money(r.credit)}</span>}</span>
                </span>
                <span className="truncate text-paragraph-sm text-text-sub-600">{date(r.date)} · {r.voucher_type}{r.cheque_no ? ` · chq ${r.cheque_no}` : ''}{r.narration ? ` · ${r.narration}` : ''}</span>
                {r.account_voucher && editable ? (
                  <InlineField label="Cleared on">
                    <TextInput size="medium" type="date" className="w-full" aria-label={`Cleared date for ${r.number}`} value={r.cleared_on ?? ''}
                      onChange={(v) => clear.mutate({ id: r.account_voucher as number, on: v })} />
                  </InlineField>
                ) : <span className="text-paragraph-xs text-text-sub-600">{r.cleared_on ? `Cleared ${date(r.cleared_on)}` : r.account_voucher ? 'Not cleared' : ''}</span>}
                </span>
              )} />
            )}
          </div>
        ) : (
          <div className="p-2">
            <Table dense>
              <thead><tr><Th>Date</Th><Th>Number</Th><Th>Narration</Th><Th>Cheque</Th><Th align="right">Deposit</Th><Th align="right">Withdrawal</Th><Th>Cleared on</Th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <Tr key={`${r.number}-${i}`}>
                    <Td className="whitespace-nowrap">{date(r.date)}</Td>
                    <Td strong className="whitespace-nowrap">{r.number}<div className="text-paragraph-xs font-normal text-text-sub-600">{r.voucher_type}</div></Td>
                    <Td muted className="max-w-[260px] truncate">{r.narration}</Td>
                    <Td muted className="whitespace-nowrap">{r.cheque_no}{r.cheque_date ? ` · ${date(r.cheque_date)}` : ''}</Td>
                    <Td align="right" className="tabular-nums">{num(r.debit) ? money(r.debit) : ''}</Td>
                    <Td align="right" className="tabular-nums">{num(r.credit) ? money(r.credit) : ''}</Td>
                    <Td>{r.account_voucher && editable
                      ? <TextInput size="xsmall" type="date" className="w-36" aria-label={`Cleared date for ${r.number}`} value={r.cleared_on ?? ''}
                          onChange={(v) => clear.mutate({ id: r.account_voucher as number, on: v })} />
                      : r.cleared_on ? date(r.cleared_on) : <span className="text-text-soft-400">{r.account_voucher ? 'not cleared' : 'n/a'}</span>}</Td>
                  </Tr>
                ))}
                {d && rows.length === 0 && <EmptyRow colSpan={7} icon={RiBankLine}>{pendingOnly ? 'Everything up to this date is cleared.' : 'No bank entries.'}</EmptyRow>}
                {!bookId && !books.isLoading && <EmptyRow colSpan={7} icon={RiBankLine}>No bank account. Add one in Ledger accounts under the group “Bank Accounts”.</EmptyRow>}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- TDS register

interface TdsRow { bill: number; number: string; date: string; bill_no: string; bill_date: string; party_code: string; party_name: string; pan: string; deductee: string; section: string; base: string; rate: string; tds: string; bill_total: string }
interface TdsSum { section: string; month: string; deductee: string; bills: number; base: string; tds: string }

/** TDS deducted on supplier bills, by section and month: what goes into challan 281 each month and the quarterly 26Q. */
export function TdsRegister() {
  const f = useFilters({ from: fyStart(), to: today(), section: '' })
  const { from, to, section } = f.applied
  const sections = useTdsSections()
  const reg = useQuery({
    queryKey: ['/accounts/reports/tds-register', from, to, section],
    queryFn: () => api<{ rows: TdsRow[]; summary: TdsSum[]; total: string }>(`/accounts/reports/tds-register/${qs({ from, to, section })}`),
  })
  const rows = reg.data?.rows ?? []
  const summary = reg.data?.summary ?? []
  const sectionOptions = [...(sections.data ?? []).map((s) => ({ value: String(s.id), label: `${s.code} - ${s.name}` })), { value: 'none', label: 'No section' }]
  return (
    <div>
      <PageHeader title="TDS register" code="TDS" icon={RiPercentLine}
        description="TDS deducted on purchase bills, by section and month. Pay each month's total by challan 281 and file the quarter in 26Q." />
      <ErrorBanner error={reg.error} />
      <div className="flex flex-col gap-6">
        <Card flush>
          <FilterBar onSearch={() => f.apply()} dirty={f.dirty}
            extra={<span className="text-paragraph-sm text-text-sub-600">Total TDS: <b className="tabular-nums text-text-strong-950">₹ {money(reg.data?.total ?? 0)}</b></span>}>
            <Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} />
            <Select aria-label="Section" className="w-56" value={f.draft.section} placeholder="All sections" options={sectionOptions} onChange={f.set('section')} />
          </FilterBar>
          <div className="p-2">
            <Table dense>
              <thead><tr><Th>Section</Th><Th>Month</Th><Th>Deductee</Th><Th align="right">Bills</Th><Th align="right">Amount paid / credited</Th><Th align="right">TDS</Th></tr></thead>
              <tbody>
                {summary.map((s) => (
                  <Tr key={`${s.section}-${s.month}-${s.deductee}`}>
                    <Td strong>{s.section || '—'}</Td><Td>{s.month}</Td><Td muted>{s.deductee}</Td><Td align="right">{s.bills}</Td>
                    <Td align="right" className="tabular-nums">{money(s.base)}</Td><Td align="right" className="tabular-nums font-medium">{money(s.tds)}</Td>
                  </Tr>
                ))}
                {!reg.isLoading && summary.length === 0 && <EmptyRow colSpan={6} icon={RiPercentLine}>No TDS deducted in this period.</EmptyRow>}
              </tbody>
            </Table>
          </div>
        </Card>
        {rows.length > 0 && (
          <Card title="Bills" icon={RiPercentLine} bodyClassName="p-3">
            <Table dense>
              <thead><tr><Th>Voucher</Th><Th>Date</Th><Th>Supplier</Th><Th>PAN</Th><Th>Their bill</Th><Th>Section</Th><Th align="right">On amount</Th><Th align="right">Rate %</Th><Th align="right">TDS</Th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <Tr key={r.bill}>
                    <Td strong><a className="hover:underline" href={`/purchase/bills/${r.bill}`}>{r.number}</a></Td>
                    <Td className="whitespace-nowrap">{date(r.date)}</Td>
                    <Td>{r.party_name} <span className="text-paragraph-xs text-text-sub-600">{r.party_code}</span></Td>
                    <Td muted>{r.pan || '—'}</Td>
                    <Td muted className="whitespace-nowrap">{r.bill_no} · {date(r.bill_date)}</Td>
                    <Td>{r.section || '—'}</Td>
                    <Td align="right" className="tabular-nums">{money(r.base)}</Td>
                    <Td align="right">{Number(r.rate)}</Td>
                    <Td align="right" className="tabular-nums font-medium">{money(r.tds)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Card>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- depreciation schedule (fixed assets, written-down value)

interface DepRow { account: number; code: string; name: string; rate: string; opening: string; additions_full: string; additions_half: string; disposals: string; depreciation: string; closing: string }
interface DepSchedule {
  year: string; from: string; to: string; half_rate_days: number; rows: DepRow[]; totals: Record<string, string>
  journal: { id: number; number: string; status: 'D' | 'P' | 'X' } | null
}

export function Depreciation() {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const years = useQuery({ queryKey: ['/financial-years'], queryFn: () => api<{ id: number; name: string } []>('/financial-years/') })
  const [year, setYear] = useState('')
  const data = useQuery({
    queryKey: ['/accounts/reports/depreciation', year],
    queryFn: () => api<DepSchedule>(`/accounts/reports/depreciation/${qs({ year })}`),
  })
  const make = useMutation({
    mutationFn: () => api<{ id: number }>('/accounts/reports/depreciation/journal/', { method: 'POST', json: { year: year || undefined } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['/accounts/reports/depreciation'] }),
  })
  const d = data.data
  const rows = d?.rows ?? []
  const yearList = Array.isArray(years.data) ? years.data : ((years.data as unknown as { results?: { id: number; name: string }[] })?.results ?? [])
  return (
    <div>
      <PageHeader title="Depreciation schedule" icon={RiToolsLine}
        description={`Fixed assets on the written-down value. Additions in use less than ${d?.half_rate_days ?? 180} days of the year get half the rate.`}>
        <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows as unknown as Record<string, unknown>[], `depreciation-${d?.year}.csv`)}>Export CSV</Button>
        {can('accounts.add_accountvoucher') && !d?.journal && (
          <Button tone="primary" disabled={!rows.length || make.isPending} onClick={() => make.mutate()}>Make journal</Button>
        )}
      </PageHeader>
      <ErrorBanner error={data.error ?? make.error} />
      {d?.journal && (
        <Notice tone="information">
          The {d.year} depreciation journal is {d.journal.status === 'P' ? `posted as ${d.journal.number}` : 'drafted'}.{' '}
          <a className="font-medium text-primary-base underline" href={`/accounts/journal/${d.journal.id}`}>Open it</a>
        </Notice>
      )}
      <Card flush>
        <FilterBar onSearch={() => void data.refetch()}>
          <InlineField label="Year">
            <Select className="w-40" aria-label="Year" value={year} placeholder={d?.year ?? 'This year'} options={yearList.map((y) => ({ value: String(y.id), label: y.name }))} onChange={setYear} />
          </InlineField>
        </FilterBar>
        <div className="p-2">
          <Table dense>
            <thead><tr>
              <Th>Asset</Th><Th align="right">Rate %</Th><Th align="right">Opening WDV</Th><Th align="right">Additions (full rate)</Th>
              <Th align="right">Additions (half rate)</Th><Th align="right">Sold / written off</Th><Th align="right">Depreciation</Th><Th align="right">Closing WDV</Th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.account}>
                  <Td><a className="hover:underline" href={`/accounts/ledger?ledger=${r.account}`}>{r.name}</a> <span className="text-paragraph-xs text-text-sub-600">{r.code}</span></Td>
                  <Td align="right" className="tabular-nums">{num(r.rate)}</Td>
                  {(['opening', 'additions_full', 'additions_half', 'disposals', 'depreciation', 'closing'] as const).map((k) => (
                    <Td key={k} align="right" strong={k === 'depreciation'} className="tabular-nums">{num(r[k]) ? money(r[k]) : ''}</Td>
                  ))}
                </Tr>
              ))}
              {d && rows.length === 0 && <EmptyRow colSpan={8} icon={RiToolsLine}>No ledger is marked as a depreciable fixed asset. Mark it in the ledger master.</EmptyRow>}
            </tbody>
            {d && rows.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={2}>Total</Tf>
                {(['opening', 'additions_full', 'additions_half', 'disposals', 'depreciation', 'closing'] as const).map((k) => (
                  <Tf key={k} align="right" className="tabular-nums">{money(d.totals[k])}</Tf>
                ))}
              </tr></tfoot>
            )}
          </Table>
        </div>
      </Card>
    </div>
  )
}
