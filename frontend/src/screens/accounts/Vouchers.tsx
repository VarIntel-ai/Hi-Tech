import {
  RiAddLine, RiArrowLeftLine, RiBankCardLine, RiBankLine, RiBookOpenLine, RiCloseCircleLine, RiDeleteBinLine, RiFileTextLine, RiLinksLine,
  RiMagicLine, RiSaveLine, RiSearchLine, RiSendPlaneLine, RiTimeLine, RiWallet3Line,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { AccountVoucher, AccountVoucherLine, Book, LedgerAccount, OpenBill, PartyBills } from '../../api/types'
import { useSession } from '../../auth/session'
import { Lookup } from '../../components/Lookup'
import { CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { AddLineButton, Sheet, SheetTotal, useLineSheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, Checkbox, cn, EmptyRow, ErrorBanner, Facts, Field, fieldError, FilterBar, FormGrid, IconButton, InlineField, Loading,
  Modal, Notice, PageHeader, Pager, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useDebounced, useParamState,
} from '../../components/ui'
import { date, dateTime, firstOfMonth, money, today } from '../../format'
import { useSeries } from '../purchase/common'

type Kind = 'C' | 'B' | 'J'

export const KINDS: Record<Kind, { title: string; code: string; path: string; series: 'CV' | 'BV' | 'JV'; noun: string; icon: typeof RiBankLine; description: string }> = {
  C: { title: 'Cash vouchers', code: 'S7003', path: '/accounts/cash', series: 'CV', noun: 'cash voucher', icon: RiWallet3Line,
    description: 'Money received or paid in cash. Enter who paid or what it was for; the cash account is added by itself.' },
  B: { title: 'Bank vouchers', code: 'S7004', path: '/accounts/bank', series: 'BV', noun: 'bank voucher', icon: RiBankLine,
    description: 'Cheques, NEFT/RTGS and UPI, in and out. Adjust customer and supplier payments against their bills.' },
  J: { title: 'Journal vouchers', code: 'S7002', path: '/accounts/journal', series: 'JV', noun: 'journal voucher', icon: RiBookOpenLine,
    description: 'Entries without cash or bank: write-offs, provisions, transfers between accounts. Debits must equal credits.' },
}

export const DOC_TYPES: Record<string, string> = { SI: 'Invoice', CN: 'Credit note', DN: 'Debit note', PB: 'Purchase bill', OA: 'On account' }

const STATUSES = [{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]
const MODES = [{ value: 'CHQ', label: 'Cheque' }, { value: 'NEFT', label: 'NEFT / RTGS' }, { value: 'UPI', label: 'UPI' }, { value: 'OTH', label: 'Other' }]

export function useBooks() {
  return useQuery({ queryKey: ['/accounts/books'], queryFn: () => api<Book[]>('/accounts/books/') })
}

export function AccountVoucherList({ kind }: { kind: Kind }) {
  const k = KINDS[kind]
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  const [pdc, setPdc] = useParamState('pdc')
  const [from, setFrom] = useState(firstOfMonth())
  const [to, setTo] = useState(today())
  const [page, setPage] = useState(1)
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<AccountVoucher>('/accounts/account-vouchers/', { kind, search: debounced, status, is_pdc: pdc ? 'true' : undefined, date_from: pdc ? undefined : from, date_to: pdc ? undefined : to, ordering: '-date' }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/accounts/account-vouchers', kind, debounced, status, from, to, page, pdc],
    queryFn: () => api<Page<AccountVoucher>>(`/accounts/account-vouchers/${qs({ kind, search: debounced, status, is_pdc: pdc ? 'true' : undefined, date_from: pdc ? undefined : from, date_to: pdc ? undefined : to, page, ordering: '-date' })}`),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []
  return (
    <div>
      <PageHeader title={k.title} code={k.code} icon={k.icon} description={k.description}>
        {can('accounts.add_accountvoucher') && <ButtonLink tone="primary" icon={RiAddLine} to={`${k.path}/new`}>New {k.noun}</ButtonLink>}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" aria-label="Search" placeholder="Number, narration, account, cheque" value={search} onChange={setSearch} />
            {!pdc && (
              <div className="grid grid-cols-2 gap-2">
                <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={setFrom} /></InlineField>
                <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={setTo} /></InlineField>
              </div>
            )}
            <Select aria-label="Status" className="w-full" value={status} placeholder="All statuses" options={STATUSES} onChange={setStatus} />
            {pdc && (
              <button type="button" onClick={() => setPdc('')} className="self-start rounded-lg bg-information-lighter px-2.5 py-1.5 text-label-xs text-information-base ring-1 ring-inset ring-information-light">
                Post-dated cheques only ×
              </button>
            )}
          </div>
          <CardList list={cards} noun="vouchers" getKey={(r) => r.id} empty={`No ${k.noun}s in this period.`}
            onOpen={(r) => navigate(`${k.path}/${r.id}`)}
            render={(r) => {
              const amt = Number(r.book_amount ?? 0)
              return (
                <ListCard
                  title={<>{r.number || <span className="font-normal text-text-sub-600">Draft #{r.id}</span>}{r.is_pdc && <span className="ml-1.5 rounded bg-warning-lighter px-1.5 py-0.5 text-[11px] font-medium text-warning-base">PDC</span>}</>}
                  right={kind === 'J' ? `₹${money(r.amount)}` : <span className={amt < 0 ? 'text-error-base' : 'text-success-base'}>{amt < 0 ? '−' : '+'}₹{money(Math.abs(amt))}</span>}
                  subtitle={r.lines.map((l) => l.account_name).join(', ') || r.narration}
                  meta={[date(r.date), kind !== 'J' ? r.book_name : '', r.cheque_no || r.utr_no].filter(Boolean).join(' · ')}
                  status={<StatusBadge status={r.status} label={r.status_display} />} />
              )
            }} />
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" aria-label="Search" placeholder="Number, narration, account, cheque" value={search} onChange={(v) => { setSearch(v); setPage(1) }} />
          <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={(v) => { setFrom(v); setPage(1) }} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-40" value={to} onChange={(v) => { setTo(v); setPage(1) }} /></InlineField>
          <Select aria-label="Status" className="w-40" value={status} placeholder="All statuses" options={STATUSES} onChange={(v) => { setStatus(v); setPage(1) }} />
          {pdc && (
            <button type="button" onClick={() => { setPdc(''); setPage(1) }} className="rounded-lg bg-information-lighter px-2.5 py-1.5 text-label-xs text-information-base ring-1 ring-inset ring-information-light" title="Remove this filter">
              Post-dated cheques only ×
            </button>
          )}
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr>
              <Th>Number</Th><Th>Date</Th>{kind !== 'J' && <Th>{kind === 'C' ? 'Cash account' : 'Bank'}</Th>}<Th>Accounts</Th><Th>Narration</Th>
              {kind === 'B' && <Th>Cheque / UTR</Th>}
              {kind === 'J' ? <Th align="right">Amount</Th> : <><Th align="right">Received</Th><Th align="right">Paid</Th></>}<Th>Status</Th>
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                const amt = Number(r.book_amount ?? 0)
                return (
                  <Tr key={r.id} onClick={() => navigate(`${k.path}/${r.id}`)}>
                    <Td strong className="whitespace-nowrap">{r.number || '—'}{r.is_pdc && <span className="ml-1.5 rounded bg-warning-lighter px-1.5 py-0.5 text-[11px] font-medium text-warning-base">PDC</span>}</Td>
                    <Td className="whitespace-nowrap">{date(r.date)}</Td>
                    {kind !== 'J' && <Td muted>{r.book_name}</Td>}
                    <Td>{r.lines.map((l) => l.account_name).join(', ')}</Td>
                    <Td muted className="max-w-[280px] truncate">{r.narration}</Td>
                    {kind === 'B' && <Td muted className="whitespace-nowrap">{r.cheque_no || r.utr_no}</Td>}
                    {kind === 'J'
                      ? <Td align="right" className="tabular-nums">{money(r.amount)}</Td>
                      : <><Td align="right" className="tabular-nums">{amt > 0 ? money(amt) : ''}</Td><Td align="right" className="tabular-nums">{amt < 0 ? money(-amt) : ''}</Td></>}
                    <Td><StatusBadge status={r.status} label={r.status_display} /></Td>
                  </Tr>
                )
              })}
              {!list.isLoading && rows.length === 0 && <EmptyRow colSpan={9} icon={k.icon}>No {k.noun}s in this period.</EmptyRow>}
            </tbody>
          </Table>
        </div>
        {list.data && <Pager page={page} count={list.data.count} hasPrev={Boolean(list.data.previous)} hasNext={Boolean(list.data.next)} onPage={setPage} noun="vouchers" />}
      </Card>
      )}
    </div>
  )
}

type Line = AccountVoucherLine & { key: string }
type Form = Omit<Partial<AccountVoucher>, 'lines'> & { lines: Line[] }

let seq = 0
const newLine = (): Line => ({ key: `n${++seq}`, account: null, debit: '', credit: '', narration: '', bill_side: '', allocations: [] })

const blank = (kind: Kind): Form => ({
  kind, date: today(), book: null, mode: kind === 'B' ? 'NEFT' : kind === 'C' ? 'CASH' : '', cheque_no: '', cheque_date: null, utr_no: '',
  is_pdc: false, narration: '', lines: [newLine()],
})

const num = (v: string | number | null | undefined) => Number(v || 0)

/** What a line settles, in the bills' own sign (+ settles bills, - settles advances / credit notes). */
function target(side: 'R' | 'P', l: Line) {
  const effect = num(l.debit) - num(l.credit)
  return side === 'R' ? -effect : effect
}

function toPayload(form: Form) {
  const { lines, ...rest } = form
  return {
    ...rest,
    cheque_date: rest.cheque_date || null,
    lines: lines.filter((l) => l.account).map((l) => ({
      account: l.account, debit: l.debit || '0', credit: l.credit || '0', narration: l.narration, bill_side: l.bill_side,
      allocations: l.allocations.filter((a) => num(a.amount)).map((a) => ({ open_item: a.open_item, amount: a.amount })),
    })),
  }
}

export function AccountVoucherEditor({ kind }: { kind: Kind }) {
  const k = KINDS[kind]
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>(() => blank(kind))
  const [notice, setNotice] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [billsFor, setBillsFor] = useState<number | null>(null)
  const isPhone = useIsPhone()

  const voucher = useQuery({ queryKey: ['/accounts/account-vouchers', id], queryFn: () => api<AccountVoucher>(`/accounts/account-vouchers/${id}/`), enabled: !isNew })
  const series = useSeries(k.series)
  const books = useBooks()
  const status = voucher.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('accounts.add_accountvoucher') : can('accounts.change_accountvoucher'))
  const bookOptions = (books.data ?? []).filter((b) => b.kind === kind)

  useEffect(() => {
    if (voucher.data) setForm({ ...voucher.data, lines: voucher.data.lines.map((l) => ({ ...l, key: `s${l.id}` })) })
  }, [voucher.data])
  useEffect(() => {
    if (isNew && series.data && !form.series) setForm((f) => ({ ...f, series: series.data.find((s) => s.is_default)?.id ?? series.data[0]?.id }))
  }, [isNew, series.data, form.series])
  useEffect(() => {
    if (isNew && kind !== 'J' && !form.book && bookOptions.length) setForm((f) => ({ ...f, book: bookOptions[0].id }))
  }, [isNew, kind, form.book, bookOptions])

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<Line>) => setForm((f) => ({ ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }))

  const save = useMutation({
    mutationFn: () => (isNew
      ? api<AccountVoucher>('/accounts/account-vouchers/', { method: 'POST', json: toPayload(form) })
      : api<AccountVoucher>(`/accounts/account-vouchers/${id}/`, { method: 'PUT', json: toPayload(form) })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/accounts/account-vouchers', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/accounts/account-vouchers'] })
      setNotice('Saved as a draft. Post it to make the accounting entry.')
      if (isNew) navigate(`${k.path}/${saved.id}`, { replace: true })
    },
  })
  const action = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'post' | 'cancel'; body?: unknown }) => {
      if (verb === 'post' && editable) await save.mutateAsync() // post what is on screen, not the last save
      return api<AccountVoucher>(`/accounts/account-vouchers/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (saved, { verb }) => {
      queryClient.setQueryData(['/accounts/account-vouchers', String(saved.id)], saved)
      for (const key of ['/accounts/account-vouchers', '/accounts/books', '/accounts/outstanding', '/accounts/party-bills']) void queryClient.invalidateQueries({ queryKey: [key] })
      setCancelling(false)
      setNotice(verb === 'post' ? `Posted as ${saved.number}.` : 'Voucher cancelled; its accounting entry and bill adjustments are reversed.')
    },
  })
  const remove = useMutation({
    mutationFn: () => api(`/accounts/account-vouchers/${id}/`, { method: 'DELETE' }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['/accounts/account-vouchers'] }); navigate(k.path) },
  })

  if (!isNew && voucher.isLoading) return <Loading />
  const err = save.error ?? action.error ?? remove.error
  const v = voucher.data
  const dr = form.lines.reduce((s, l) => s + num(l.debit), 0)
  const cr = form.lines.reduce((s, l) => s + num(l.credit), 0)
  const net = cr - dr // + money comes in to the book
  const book = (books.data ?? []).find((b) => b.id === form.book)
  const facts: [string, string][] = v && !isNew ? [
    ...(v.voucher_type ? [['Entry type', v.voucher_type] as [string, string]] : []),
    ...(v.posted_at ? [['Posted', dateTime(v.posted_at)] as [string, string]] : []),
    ...(v.cleared_on ? [['Cleared by bank', date(v.cleared_on)] as [string, string]] : []),
    ...(v.cancelled_at ? [['Cancelled', `${dateTime(v.cancelled_at)} · ${v.cancel_reason}`] as [string, string]] : []),
  ] : []

  return (
    <div>
      <PageHeader title={isNew ? `New ${k.noun}` : `${k.title.slice(0, -1)} ${v?.number || '(draft)'}`} code={k.code} icon={k.icon} description={k.description}
        badge={!isNew ? <StatusBadge status={status} label={v?.status_display} /> : undefined}>
        <ButtonLink icon={RiArrowLeftLine} to={k.path}>List</ButtonLink>
        {!isNew && status === 'D' && can('accounts.delete_accountvoucher') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => remove.mutate()} disabled={remove.isPending}>Delete draft</Button>}
        {status === 'P' && can('accounts.cancel_accountvoucher') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel voucher</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save draft'}</Button>}
        {!isNew && status === 'D' && can('accounts.post_accountvoucher') && (
          <Button tone="primary" icon={RiSendPlaneLine} onClick={() => { setNotice(''); action.mutate({ verb: 'post' }) }} disabled={action.isPending}>Post</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}

      <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <Card title="Voucher" icon={RiFileTextLine} description="The number is given when the voucher is posted">
            <FormGrid>
              <Field label="Series" error={fieldError(err, 'series')}>
                <Select value={form.series ?? ''} disabled={!isNew} onChange={(val) => set({ series: Number(val) })}
                  options={(series.data ?? []).map((s) => ({ value: s.id, label: isNew ? `${s.code} — next ${s.preview}` : s.code }))} />
              </Field>
              <Field label="Number"><TextInput readOnly value={form.number || '(on posting)'} /></Field>
              <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(val) => set({ date: val })} /></Field>
              {kind !== 'J' && (
                <Field label={kind === 'C' ? 'Cash account' : 'Bank account'} error={fieldError(err, 'book')}
                  hint={book ? `Balance today ₹ ${money(book.balance)}` : undefined}>
                  <Select value={form.book ?? ''} onChange={(val) => set({ book: Number(val) })} options={bookOptions.map((b) => ({ value: b.id, label: b.name }))} />
                </Field>
              )}
              {kind === 'B' && <>
                <Field label="Mode"><Select value={form.mode ?? ''} onChange={(val) => set({ mode: val as Form['mode'] })} options={MODES} /></Field>
                {form.mode === 'CHQ' ? <>
                  <Field label="Cheque no." error={fieldError(err, 'cheque_no')}><TextInput value={form.cheque_no} onChange={(val) => set({ cheque_no: val })} /></Field>
                  <Field label="Cheque date"><TextInput type="date" value={form.cheque_date ?? ''} onChange={(val) => set({ cheque_date: val || null })} /></Field>
                </> : <Field label="UTR / reference no."><TextInput value={form.utr_no} onChange={(val) => set({ utr_no: val })} /></Field>}
                <Checkbox label="Post-dated cheque (date after today)" checked={Boolean(form.is_pdc)} onChange={(val) => set({ is_pdc: val })} className="self-end pb-2" />
              </>}
              <Field label="Narration" wide error={fieldError(err, 'narration')}><TextInput value={form.narration} onChange={(val) => set({ narration: val })} /></Field>
            </FormGrid>
          </Card>
        </fieldset>

        <Card title="Accounts" icon={RiBankCardLine} bodyClassName="p-3"
          description={kind === 'J' ? 'Debits must equal credits.' : 'Credit the party who paid you (receipt); debit the party or expense you paid (payment).'}
          actions={editable && !isPhone ? <Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => set({ lines: [...form.lines, newLine()] })}>Add line</Button> : undefined}>
          {(fieldError(err, 'lines') || fieldError(err, 'non_field_errors')) && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines') ?? fieldError(err, 'non_field_errors')}</p>}
          {isPhone ? (
            <VoucherPhoneLines lines={form.lines} editable={editable} setLine={setLine} onBills={setBillsFor}
              removeLine={(i) => setForm((f) => ({ ...f, lines: f.lines.filter((_, j) => j !== i) }))}
              addLine={() => { set({ lines: [...form.lines, newLine()] }); return form.lines.length }}
              total={kind === 'J'
                ? <span className={cn(dr === cr ? 'text-success-base' : 'text-error-base')}>{dr === cr ? 'Balanced' : `Difference ₹${money(Math.abs(dr - cr))}`}</span>
                : net > 0 ? `Received ₹${money(net)}` : net < 0 ? `Paid ₹${money(-net)}` : '—'} />
          ) : (
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th><Th className="min-w-[280px]">Account</Th><Th align="right">Debit</Th><Th align="right">Credit</Th>
              <Th className="min-w-[180px]">Line narration</Th><Th>Bills adjusted</Th>{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const adjusted = l.allocations.reduce((s, a) => s + Math.abs(num(a.amount)), 0)
                return (
                  <Tr key={l.key}>
                    <Td muted>{i + 1}</Td>
                    <Td>{editable
                      ? <Lookup<LedgerAccount> endpoint="/accounts/ledgers/" value={l.account} size="xsmall" aria-label={`Account for line ${i + 1}`} params={{ is_active: 'true' }}
                          display={(a) => `${a.name} (${a.group_name})`} onChange={(aid, a) => setLine(i, { account: aid, account_name: a?.name, allocations: [] })} />
                      : <span><span className="font-medium">{l.account_name}</span> <span className="text-paragraph-xs text-text-sub-600">{l.account_code}</span></span>}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-32" type="number" step="any" aria-label={`Debit for line ${i + 1}`} value={l.debit}
                      onChange={(val) => setLine(i, { debit: val, credit: val ? '' : l.credit })} /> : (num(l.debit) ? money(l.debit) : '')}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-32" type="number" step="any" aria-label={`Credit for line ${i + 1}`} value={l.credit}
                      onChange={(val) => setLine(i, { credit: val, debit: val ? '' : l.debit })} /> : (num(l.credit) ? money(l.credit) : '')}</Td>
                    <Td>{editable ? <TextInput size="xsmall" aria-label={`Narration for line ${i + 1}`} value={l.narration} onChange={(val) => setLine(i, { narration: val })} /> : <span className="text-text-sub-600">{l.narration}</span>}</Td>
                    <Td className="whitespace-nowrap">
                      {l.account && (editable || l.allocations.length > 0) && (
                        <Button size="xsmall" tone={l.allocations.length ? 'soft' : 'ghost'} icon={RiLinksLine} onClick={() => setBillsFor(i)}>
                          {l.allocations.length ? `${l.allocations.length} bill${l.allocations.length > 1 ? 's' : ''} · ${money(adjusted)}` : 'Against bills'}
                        </Button>
                      )}
                      {l.on_account_amount && <div className="mt-1 text-paragraph-xs text-text-sub-600">On account: ₹ {money(Math.abs(num(l.on_account_amount)))}</div>}
                    </Td>
                    {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                  </Tr>
                )
              })}
              {form.lines.length === 0 && <EmptyRow colSpan={7} icon={RiBankCardLine}>Add a line.</EmptyRow>}
            </tbody>
            <tfoot>
              <tr>
                <Tf colSpan={2} align="right" className="font-normal text-text-sub-600">Total</Tf>
                <Tf align="right" className="tabular-nums">{money(dr)}</Tf>
                <Tf align="right" className="tabular-nums">{money(cr)}</Tf>
                <Tf colSpan={editable ? 3 : 2}>
                  {kind === 'J'
                    ? <span className={cn(dr === cr ? 'text-success-base' : 'text-error-base')}>{dr === cr ? 'Balanced' : `Difference ₹ ${money(Math.abs(dr - cr))}`}</span>
                    : net > 0 ? <span>Received into {book?.name ?? 'book'}: <b className="tabular-nums">₹ {money(net)}</b></span>
                    : net < 0 ? <span>Paid from {book?.name ?? 'book'}: <b className="tabular-nums">₹ {money(-net)}</b></span> : ''}
                </Tf>
              </tr>
            </tfoot>
          </Table>
          )}
        </Card>

        {v && v.gl_lines.length > 0 && (
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card title="Accounting entry" icon={RiBankCardLine} bodyClassName="p-3">
              <Table dense>
                <thead><tr><Th>Account</Th><Th align="right">Debit</Th><Th align="right">Credit</Th></tr></thead>
                <tbody>{v.gl_lines.map((g, i) => (
                  <Tr key={i}><Td>{g.account} <span className="text-paragraph-xs text-text-sub-600">{g.code}</span></Td>
                    <Td align="right" className="tabular-nums">{num(g.debit) ? money(g.debit) : ''}</Td>
                    <Td align="right" className="tabular-nums">{num(g.credit) ? money(g.credit) : ''}</Td></Tr>
                ))}</tbody>
              </Table>
            </Card>
            {facts.length > 0 && <Card title="History" icon={RiTimeLine}><Facts items={facts} /></Card>}
          </div>
        )}
      </div>
      {billsFor !== null && form.lines[billsFor] && (
        <BillPicker line={form.lines[billsFor]} editable={editable} onClose={() => setBillsFor(null)}
          onApply={(patch) => { setLine(billsFor, patch); setBillsFor(null) }} />
      )}
      {cancelling && <ReasonDialog title="Cancel this voucher?" busy={action.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
  )
}

/** Voucher lines on a phone: a card per account; a tap opens the line in a sheet. */
function VoucherPhoneLines({ lines, editable, setLine, removeLine, addLine, onBills, total }: {
  lines: Line[]; editable: boolean; setLine: (i: number, patch: Partial<Line>) => void; removeLine: (i: number) => void; addLine: () => number
  onBills: (i: number) => void; total: ReactNode
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.account, removeLine)
  const l = open ? lines[open.i] : undefined
  return (
    <div>
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ x }) => x.key} empty="Add a line."
        onOpen={({ i }) => setOpen({ i, isNew: false })}
        render={({ x }) => (
          <ListCard title={x.account_name || <span className="text-text-sub-600">Pick an account</span>}
            right={num(x.debit) ? `Dr ₹${money(x.debit)}` : num(x.credit) ? `Cr ₹${money(x.credit)}` : undefined}
            subtitle={x.narration || undefined}
            meta={x.allocations.length ? `${x.allocations.length} bill${x.allocations.length > 1 ? 's' : ''} adjusted` : undefined} />
        )} />
      <SheetTotal label="Total" value={total} />
      {editable && <AddLineButton onClick={() => setOpen({ i: addLine(), isNew: true })} />}
      <Sheet open={Boolean(l)} onClose={close} icon={RiBankCardLine} title={open?.isNew ? 'New line' : l?.account_name || `Line ${(open?.i ?? 0) + 1}`}
        footer={l && (
          <>
            {editable && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(open!.i); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && open && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Account">
              {editable ? (
                <Lookup<LedgerAccount> endpoint="/accounts/ledgers/" value={l.account} size="medium" aria-label="Account" params={{ is_active: 'true' }}
                  display={(a) => `${a.name} (${a.group_name})`} onChange={(aid, a) => setLine(open.i, { account: aid, account_name: a?.name, allocations: [] })} />
              ) : <p className="m-0 text-paragraph-md">{l.account_name} <span className="text-text-sub-600">{l.account_code}</span></p>}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Debit"><TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" disabled={!editable} value={l.debit}
                onChange={(val) => setLine(open.i, { debit: val, credit: val ? '' : l.credit })} /></Field>
              <Field label="Credit"><TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" disabled={!editable} value={l.credit}
                onChange={(val) => setLine(open.i, { credit: val, debit: val ? '' : l.debit })} /></Field>
            </div>
            <Field label="Line narration"><TextInput size="medium" disabled={!editable} value={l.narration} onChange={(val) => setLine(open.i, { narration: val })} /></Field>
            {l.account && (editable || l.allocations.length > 0) && (
              <Button tone={l.allocations.length ? 'soft' : 'neutral'} icon={RiLinksLine} onClick={() => { const i = open.i; setOpen(null); onBills(i) }}>
                {l.allocations.length ? `${l.allocations.length} bill${l.allocations.length > 1 ? 's' : ''} adjusted · change` : 'Adjust against bills'}
              </Button>
            )}
            {l.on_account_amount && <p className="m-0 text-paragraph-sm text-text-sub-600">On account: ₹ {money(Math.abs(num(l.on_account_amount)))}</p>}
          </div>
        )}
      </Sheet>
    </div>
  )
}

/** Legacy "Against Ref": choose which of the party's open bills this line settles. The rest stays on account. */
function BillPicker({ line, editable, onClose, onApply }: { line: Line; editable: boolean; onClose: () => void; onApply: (patch: Partial<Line>) => void }) {
  const data = useQuery({
    queryKey: ['/accounts/party-bills', line.account],
    queryFn: () => api<PartyBills>(`/accounts/party-bills/${qs({ ledger: line.account })}`),
  })
  const party = data.data?.party
  const isPhone = useIsPhone()
  const [side, setSide] = useState<'R' | 'P'>(line.bill_side || 'R')
  const [amounts, setAmounts] = useState<Record<number, string>>(() =>
    Object.fromEntries(line.allocations.map((a) => [a.open_item, String(Math.abs(num(a.amount)))])))
  useEffect(() => {
    if (party && !line.bill_side) setSide(party.party_type === 'S' ? 'P' : 'R')
  }, [party, line.bill_side])

  if (data.isLoading) return <Modal title="Bills" onClose={onClose}><Loading /></Modal>
  if (!party) {
    return (
      <Modal title="Not a party account" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
        <p className="text-paragraph-sm text-text-sub-600">Only customer and supplier accounts have bills to adjust.</p>
      </Modal>
    )
  }
  // Bills already allocated on this (unsaved) line show their full open balance again.
  const savedOn = Object.fromEntries(line.allocations.map((a) => [a.open_item, num(a.amount)]))
  const bills = (data.data?.bills ?? []).filter((b) => b.side === side)
  for (const a of line.allocations) {
    if (!bills.some((b) => b.id === a.open_item) && a.doc_number) {
      bills.push({ id: a.open_item, side, doc_type: a.doc_type ?? '', doc_number: a.doc_number, doc_date: a.doc_date ?? '', due_date: a.doc_date ?? '', amount: a.amount, settled: '0', outstanding: '0' })
    }
  }
  const open = (b: OpenBill) => num(b.outstanding) + (editable ? 0 : savedOn[b.id] ?? 0)
  const t = target(side, line)
  const signedTotal = bills.reduce((s, b) => s + Math.sign(open(b) || savedOn[b.id] || 1) * num(amounts[b.id]), 0)
  const left = t - signedTotal

  function autoFill() {
    let rest = Math.abs(t)
    const next: Record<number, string> = {}
    for (const b of [...bills].sort((x, y) => x.doc_date.localeCompare(y.doc_date))) {
      const o = open(b)
      if (rest <= 0 || Math.sign(o) !== Math.sign(t)) continue
      const take = Math.min(rest, Math.abs(o))
      next[b.id] = take.toFixed(2)
      rest -= take
    }
    setAmounts(next)
  }

  function apply() {
    onApply({
      bill_side: party?.party_type === 'B' ? side : line.bill_side,
      allocations: bills.filter((b) => num(amounts[b.id])).map((b) => ({
        open_item: b.id, doc_type: b.doc_type, doc_number: b.doc_number, doc_date: b.doc_date,
        amount: (Math.sign(open(b) || savedOn[b.id] || 1) * num(amounts[b.id])).toFixed(2),
      })),
    })
  }

  return (
    <Modal wide icon={RiLinksLine} title={`Bills of ${party.name}`} onClose={onClose}
      description={t === 0 ? 'Enter the debit or credit amount on the line first.' : `This line settles ₹ ${money(Math.abs(t))}. Whatever is not set against a bill stays on account (an advance).`}
      footer={editable ? <>
        <Button onClick={onClose}>Close</Button>
        <Button tone="primary" onClick={apply}>Use these amounts</Button>
      </> : <Button onClick={onClose}>Close</Button>}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {party.party_type === 'B' && editable && (
          <Select aria-label="Bills" className="w-56" value={side} onChange={(val) => { setSide(val as 'R' | 'P'); setAmounts({}) }}
            options={[{ value: 'R', label: 'Customer bills (sales)' }, { value: 'P', label: 'Supplier bills (purchase)' }]} />
        )}
        {editable && <Button size="xsmall" tone="soft" icon={RiMagicLine} onClick={autoFill} disabled={t === 0}>Oldest first</Button>}
        <span className="ml-auto text-paragraph-sm text-text-sub-600">Left on account: <b className="tabular-nums text-text-strong-950">₹ {money(Math.abs(left))}</b></span>
      </div>
      {isPhone ? (
        <Cards items={bills} getKey={(b) => b.id} empty="No open bills for this party." render={(b) => {
          const o = open(b)
          return (
            <span className="flex min-w-0 flex-col gap-2 text-left">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">{b.doc_number}</span>
                <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">Open ₹{money(Math.abs(o))}</span>
              </span>
              <span className="text-paragraph-sm text-text-sub-600">
                {DOC_TYPES[b.doc_type] ?? b.doc_type}{o < 0 ? ' (credit)' : ''}{b.doc_date ? ` · ${date(b.doc_date)}` : ''}{b.due_date ? ` · due ${date(b.due_date)}` : ''} · bill ₹{money(Math.abs(num(b.amount)))}
              </span>
              {editable ? (
                <InlineField label="Adjust now">
                  <TextInput size="medium" align="right" className="w-full" type="number" inputMode="decimal" step="any" min="0" aria-label={`Adjust against ${b.doc_number}`}
                    value={amounts[b.id] ?? ''} onChange={(val) => setAmounts((m) => ({ ...m, [b.id]: val }))} />
                </InlineField>
              ) : num(amounts[b.id]) ? <span className="text-label-sm text-text-strong-950">Adjusted ₹{money(amounts[b.id])}</span> : null}
            </span>
          )
        }} />
      ) : (
      <Table dense>
        <thead><tr><Th>Type</Th><Th>Number</Th><Th>Date</Th><Th>Due</Th><Th align="right">Bill amount</Th><Th align="right">Open</Th><Th align="right">Adjust now</Th></tr></thead>
        <tbody>
          {bills.map((b) => {
            const o = open(b)
            return (
              <Tr key={b.id}>
                <Td muted>{DOC_TYPES[b.doc_type] ?? b.doc_type}{o < 0 && <span className="ml-1 text-paragraph-xs">(credit)</span>}</Td>
                <Td strong>{b.doc_number}</Td>
                <Td className="whitespace-nowrap">{b.doc_date ? date(b.doc_date) : ''}</Td>
                <Td className="whitespace-nowrap">{b.due_date ? date(b.due_date) : ''}</Td>
                <Td align="right" className="tabular-nums">{money(Math.abs(num(b.amount)))}</Td>
                <Td align="right" className="tabular-nums">{money(Math.abs(o))}</Td>
                <Td align="right">{editable
                  ? <TextInput size="xsmall" align="right" className="w-32" type="number" step="any" min="0" aria-label={`Adjust against ${b.doc_number}`}
                      value={amounts[b.id] ?? ''} onChange={(val) => setAmounts((m) => ({ ...m, [b.id]: val }))} />
                  : money(amounts[b.id])}</Td>
              </Tr>
            )
          })}
          {bills.length === 0 && <EmptyRow colSpan={7} icon={RiLinksLine}>No open bills for this party.</EmptyRow>}
        </tbody>
      </Table>
      )}
    </Modal>
  )
}
