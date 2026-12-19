import { ShareMenu } from '../../components/ShareMenu'
import {
  RiAddLine, RiArrowLeftLine, RiBankCardLine, RiCalculatorLine, RiCloseCircleLine, RiDeleteBinLine, RiFileList3Line, RiFileTextLine,
  RiReceiptLine, RiSaveLine, RiSendPlaneLine, RiTimeLine, RiTruckLine, RiUser3Line,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page, fromThisUnit } from '../../api/client'
import type { Item, LedgerAccount, Party, PendingMrnLine, PurchaseBill, PurchaseBillLine, PurchaseBillType, PurchaseCalc } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import { Sheet, SheetTotal } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, Checkbox, EmptyRow, ErrorBanner, Facts, Field, fieldError, FilterBar, FormGrid, IconButton, InlineField, Loading,
  Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useDebounced } from '../../components/ui'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { PhoneFilters, SupplierStrip, sumTax, TotalsList, useParty, useSeries } from './common'
import { UnitTag } from '../../components/UnitTag'
import { SeriesSelect, useDocSeries } from '../../series'
import { useTdsSections } from './Suppliers'

const STATUSES = [
  { value: 'D', label: 'Draft' },
  { value: 'P', label: 'Posted' },
  { value: 'X', label: 'Cancelled' },
]

const BILL_COLUMNS: GridColumn<PurchaseBill>[] = [
  { key: 'number', label: 'Voucher no.', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number || '—'}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
  { key: 'party', label: 'Supplier', width: 240, filter: 'text', text: (r) => r.party_name,
    cell: (r) => <span title={r.party_name}>{r.party_name} <span className="text-paragraph-xs text-text-sub-600">{r.party_code}</span></span> },
  { key: 'bill', label: 'Supplier bill', width: 180, filter: 'text', text: (r) => `${r.bill_no} · ${date(r.bill_date)}`,
    cell: (r) => <span className="text-text-sub-600">{r.bill_no} · {date(r.bill_date)}</span> },
  { key: 'taxable', label: 'Taxable', width: 120, align: 'right', filter: 'number', text: (r) => r.taxable_value, cell: (r) => money(r.taxable_value) },
  { key: 'gst', label: 'GST', width: 110, align: 'right', filter: 'number', text: (r) => sumTax(r).toFixed(2), cell: (r) => money(sumTax(r)) },
  { key: 'total', label: 'Bill total', width: 120, align: 'right', filter: 'number', text: (r) => r.grand_total, cell: (r) => money(r.grand_total) },
  { key: 'net', label: 'Net payable', width: 120, align: 'right', filter: 'number', text: (r) => r.net_payable,
    cell: (r) => <span className="font-medium text-text-strong-950">{money(r.net_payable)}</span> },
  { key: 'status', label: 'Status', width: 120, filter: { options: STATUSES }, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
  { key: 'over_receipt', label: 'Over receipt', width: 110, filter: { options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] },
    text: (r) => (r.over_receipt_ok ? 'Yes' : 'No'), cell: (r) => (r.over_receipt_ok ? <span className="text-warning-base" title={r.over_receipt_reason}>Yes</span> : '') },
]

export function PurchaseBillList() {
  return useIsPhone() ? <PurchaseBillListPhone /> : <PurchaseBillListGrid />
}

function PurchaseBillListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(BILL_COLUMNS, { status: '', from: firstOfMonth(), to: today() })
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<PurchaseBill>>(`/purchase/bills/${qs({ ...grid.params, from: undefined, to: undefined, date_from: from, date_to: to, status, page: p, page_size: n, ordering: '-date' })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/purchase/bills', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('purchase.add_purchasebill')
    ? [{ label: 'New bill', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/purchase/bills/new') }] : []
  return (
    <div>
      <PageHeader title="Purchase bills" code="S7048" icon={RiReceiptLine}
        description="Supplier invoices passed against material receipts. Posting a bill makes the accounting entry and the amount payable to the supplier." />
      <DataGrid listKey="purchase-bills" title="Purchase bills" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/bills/${r.id}`)} actions={actions} noun="bills"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty="No bills match. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-48" value={f.draft.status} placeholder="Any status" onChange={(v) => f.apply({ status: v })} options={STATUSES} />
        </>} />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function PurchaseBillListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState(firstOfMonth())
  const [to, setTo] = useState(today())
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<PurchaseBill>('/purchase/bills/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader title="Purchase bills" code="S7048" icon={RiReceiptLine}
        description="Supplier invoices passed against material receipts. Posting a bill makes the accounting entry and the amount payable to the supplier.">
        {can('purchase.add_purchasebill') && <ButtonLink tone="primary" icon={RiAddLine} to="/purchase/bills/new">New bill</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="Voucher, supplier bill no., supplier"
        from={from} to={to} onFrom={setFrom} onTo={setTo} status={status} onStatus={setStatus} statuses={STATUSES} />
      <CardList list={cards} noun="bills" getKey={(r) => r.id} empty="No bills in this period." onOpen={(r) => navigate(`/purchase/bills/${r.id}`)}
        render={(r) => (
          <ListCard title={r.number || 'Draft'} right={`₹${money(r.net_payable)}`} subtitle={r.party_name}
            meta={`${date(r.date)} · their bill ${r.bill_no}`}
            status={<StatusBadge status={r.status} label={r.status_display} />} />
        )} />
    </div>
  )
}

type Form = Omit<Partial<PurchaseBill>, 'lines'> & { lines: PurchaseBillLine[] }

const CHARGES = ['packing_forwarding', 'freight', 'insurance', 'other_add', 'other_less', 'tcs_amount', 'round_off', 'tds_rate', 'tds_basic'] as const

const BILL_TYPES: { value: PurchaseBillType; label: string }[] = [
  { value: 'M', label: 'Material (against receipts)' }, { value: 'S', label: 'Service' }, { value: 'E', label: 'Expense / fixed asset' },
]
const GST_RATES = ['0', '5', '12', '18', '28'].map((r) => ({ value: r, label: `${r}%` }))

const blank = (): Form => ({
  date: today(), bill_no: '', bill_date: today(), rrgr_no: '', rrgr_date: null, transporter: '', vehicle_no: '', eway_bill_no: '',
  bill_type: 'M', non_gst: false, purchase_account: null, tds_section: null,
  itc_eligible: true, packing_forwarding: '0', freight: '0', insurance: '0', other_add: '0', other_less: '0', tcs_amount: '0',
  round_off: '0', tds_rate: '0', tds_basic: '0', rate_difference_ok: false, over_receipt_ok: false, over_receipt_reason: '', remarks: '', lines: [],
})

function toPayload(form: Form) {
  const { lines, ...rest } = form
  const charges = Object.fromEntries(CHARGES.map((k) => [k, rest[k] || '0']))
  return {
    ...rest, ...charges,
    lines: lines.map((l) => ({
      mrn_line: l.mrn_line, item: l.item, description: l.description, gstr2_ref: l.gstr2_ref ?? '', qty: l.qty || '0', rate: l.rate || '0', discount_pct: l.discount_pct || '0',
      account: l.account || null, typed_gst_rate: rest.bill_type !== 'M' && l.typed_gst_rate !== '' && l.typed_gst_rate != null ? l.typed_gst_rate : null,
    })),
  }
}

export function PurchaseBillEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>(() => ({ ...blank(), party: Number(params.get('party')) || undefined }))
  const [notice, setNotice] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [fileError, setFileError] = useState<unknown>(null)
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)

  const bill = useQuery({ queryKey: ['/purchase/bills', id], queryFn: () => api<PurchaseBill>(`/purchase/bills/${id}/`), enabled: !isNew })
  const series = useSeries('PB')
  const party = useParty(form.party)
  const sections = useTdsSections()
  const material = (form.bill_type ?? 'M') === 'M'
  // A new bill starts with the supplier's TDS profile (section and rate); the user can change or clear it.
  useEffect(() => {
    const p = party.data
    if (!isNew || !p || p.id !== form.party) return
    setForm((f) => ({ ...f, tds_section: p.tds_default_rate ? p.tds_section ?? null : null, tds_rate: p.tds_default_rate || '0' }))
  }, [isNew, party.data, form.party])
  const status = bill.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('purchase.add_purchasebill') : can('purchase.change_purchasebill'))
  const pending = useQuery({
    queryKey: ['/purchase/pending-mrn', form.party],
    queryFn: () => api<PendingMrnLine[]>(`/purchase/pending-mrn/${qs({ party: form.party })}`),
    enabled: editable && Boolean(form.party) && material,
  })

  useEffect(() => { if (bill.data) setForm({ ...bill.data }) }, [bill.data])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<PurchaseBillLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  function addMrn(p: PendingMrnLine) {
    set({
      lines: [...form.lines, {
        mrn_line: p.mrn_line, mrn_number: p.receipt_number, mrn_date: p.receipt_date, po_number: p.po_number, po_date: p.po_date,
        item: p.item, item_code: p.item_code, item_name: p.item_name, description: p.item_name, qty: p.balance_qty, rate: p.rate, discount_pct: p.discount_pct,
      }],
      bill_no: form.bill_no || p.supplier_bill_no,
      bill_date: (!form.bill_no && p.supplier_bill_date) || form.bill_date,
    })
  }
  function addAllFrom(receipt: number) {
    const used = new Set(form.lines.map((l) => l.mrn_line))
    const add = (pending.data ?? []).filter((p) => p.receipt === receipt && !used.has(p.mrn_line))
    const first = add[0]
    set({
      lines: [...form.lines, ...add.map((p) => ({
        mrn_line: p.mrn_line, mrn_number: p.receipt_number, mrn_date: p.receipt_date, po_number: p.po_number, po_date: p.po_date,
        item: p.item, item_code: p.item_code, item_name: p.item_name, description: p.item_name, qty: p.balance_qty, rate: p.rate, discount_pct: p.discount_pct,
      }))],
      bill_no: form.bill_no || first?.supplier_bill_no,
      bill_date: (!form.bill_no && first?.supplier_bill_date) || form.bill_date,
    })
  }

  const calcInput = useDebounced(
    editable && form.party && form.lines.some((l) => l.item)
      ? {
          date: form.date, party: form.party,
          lines: form.lines.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty || '0', rate: l.rate || '0', discount_pct: l.discount_pct || '0',
            gst_rate: !material && l.typed_gst_rate !== '' && l.typed_gst_rate != null ? l.typed_gst_rate : null })),
          non_gst: Boolean(form.non_gst),
          ...Object.fromEntries(CHARGES.map((k) => [k, form[k] || '0'])),
        }
      : null,
    350,
  )
  const calc = useQuery({
    queryKey: ['purchase-calc', calcInput],
    queryFn: () => api<PurchaseCalc>('/purchase/calculate/', { method: 'POST', json: calcInput }),
    enabled: Boolean(calcInput),
    retry: false,
  })
  const computed = useMemo(() => (editable && calc.data ? calc.data.lines : undefined), [editable, calc.data])

  const save = useMutation({
    mutationFn: () => (isNew
      ? api<PurchaseBill>('/purchase/bills/', { method: 'POST', json: toPayload(form) })
      : api<PurchaseBill>(`/purchase/bills/${id}/`, { method: 'PUT', json: toPayload(form) })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/purchase/bills', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/purchase/bills'] })
      void queryClient.invalidateQueries({ queryKey: ['/purchase/pending-mrn'] })
      setNotice('Bill saved as a draft. Check the totals and post it to make the accounting entry.')
      if (isNew) navigate(`/purchase/bills/${saved.id}`, { replace: true })
      else setForm({ ...saved })
    },
  })
  const action = useMutation({
    mutationFn: ({ verb, body }: { verb: 'post' | 'cancel'; body?: unknown }) =>
      api<PurchaseBill>(`/purchase/bills/${id}/${verb}/`, { method: 'POST', json: body ?? {} }),
    onSuccess: (saved, { verb }) => {
      queryClient.setQueryData(['/purchase/bills', String(saved.id)], saved)
      for (const key of ['/purchase/bills', '/purchase/pending-mrn', '/accounts/outstanding']) void queryClient.invalidateQueries({ queryKey: [key] })
      setCancelling(false)
      setNotice(verb === 'post' ? `Bill posted as voucher ${saved.number}. ₹ ${money(saved.net_payable)} is now payable to the supplier.` : 'Bill cancelled and its accounting entry reversed.')
    },
  })

  if (!isNew && bill.isLoading) return <Loading />
  const err = save.error ?? action.error
  const b = bill.data
  const used = new Set(form.lines.map((l) => l.mrn_line))
  const available = (pending.data ?? []).filter((p) => !used.has(p.mrn_line))
  const receipts = [...new Map(available.map((p) => [p.receipt, p])).values()]
  const t = editable && calc.data ? calc.data : b
  const kind = calc.data?.supply_kind ?? b?.supply_kind
  const diffs = b?.rate_differences ?? []
  const excess = b?.over_receipt ?? []
  const money0 = (k: (typeof CHARGES)[number], label: string, hint?: string) => (
    <Field label={label} hint={hint} error={fieldError(err, k)}>
      <TextInput type="number" step="any" align="right" value={form[k]} onChange={(v) => set({ [k]: v } as Partial<Form>)} />
    </Field>
  )
  const facts: [string, string][] = b && !isNew ? [
    ...(b.posted_at ? [['Posted', dateTime(b.posted_at)] as [string, string]] : []),
    ...(b.due_date ? [['Payment due', date(b.due_date)] as [string, string]] : []),
    ...(b.cancelled_at ? [['Cancelled', `${dateTime(b.cancelled_at)} · ${b.cancel_reason}`] as [string, string]] : []),
  ] : []

  return (
    <div>
      <PageHeader title={isNew ? 'New purchase bill' : `Purchase bill ${b?.number || '(draft)'}`} code="S7048" icon={RiReceiptLine}
        description="Enter the supplier's invoice against material receipts. Totals must match the paper bill before posting."
        badge={!isNew ? <StatusBadge status={status} label={b?.status_display} /> : undefined}>
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/bills">List</ButtonLink>
        {!isNew && <ShareMenu pdf={`/purchase/bills/${id}/pdf/`} fileName={`Purchase bill ${b?.number || id}`} onError={setFileError} />}
        {status === 'P' && can('purchase.cancel_purchasebill') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel bill</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save draft'}</Button>}
        {!isNew && status === 'D' && can('purchase.post_purchasebill') && (
          <Button tone="primary" icon={RiSendPlaneLine} onClick={() => { setNotice(''); action.mutate({ verb: 'post' }) }} disabled={action.isPending}>Post bill</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err ?? fileError} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {calc.error && editable && <Notice tone="warning">Totals preview: {(calc.error as Error).message}</Notice>}
      {status === 'D' && diffs.length > 0 && (
        <Notice tone="warning">
          <b>Rate differs from the purchase order:</b>{' '}
          {diffs.map((d) => `line ${d.line_no} ${d.item_code}: bill ${money(d.bill_rate)} vs order ${money(d.po_rate)}`).join('; ')}.
          {' '}Tick “Rate difference accepted” below to post anyway.
        </Notice>
      )}
      {excess.length > 0 && (
        <Notice tone="warning">
          <b>Billed more than was received:</b>{' '}
          {excess.map((x) => `line ${x.line_no} ${x.item_code}: ${qty(x.billed)} billed, ${qty(x.balance)} left on ${x.receipt} (${qty(x.excess)} over)`).join('; ')}.
          {' '}Stock stays at what was received.{b?.over_receipt_reason ? ` Reason: ${b.over_receipt_reason}` : ''}
        </Notice>
      )}

      <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card title="Supplier" icon={RiUser3Line} description="Supplier and their invoice number">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Supplier" error={fieldError(err, 'party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} disabled={!isNew || form.lines.length > 0}
                    display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => set({ party: pid ?? undefined })} aria-label="Supplier" />
                </Field>
                <SupplierStrip party={party.data} kind={kind} />
                <Field label="Supplier bill no." error={fieldError(err, 'bill_no')}><TextInput value={form.bill_no} onChange={(v) => set({ bill_no: v })} /></Field>
                <Field label="Supplier bill date" error={fieldError(err, 'bill_date')}><TextInput type="date" value={form.bill_date} onChange={(v) => set({ bill_date: v })} /></Field>
              </FormGrid>
            </Card>
            <Card title="Voucher" icon={RiFileTextLine} description="The voucher number is given when the bill is posted">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Series" error={fieldError(err, 'series')}>
                  <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
                </Field>
                <Field label="Voucher no."><TextInput readOnly value={form.number || '(on posting)'} /></Field>
                <Field label="Voucher date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
                <Field label="Remarks"><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
                <Field label="Bill type" error={fieldError(err, 'bill_type')} hint={material ? 'Lines come from material receipts' : 'Type each line: ledger, GST rate and amount'}>
                  <Select value={form.bill_type ?? 'M'} options={BILL_TYPES} disabled={form.lines.length > 0}
                    onChange={(v) => set({ bill_type: v as PurchaseBillType })} />
                </Field>
                <Field label="Purchase ledger" error={fieldError(err, 'purchase_account')} hint="For lines without a ledger; blank = Purchase">
                  <Lookup<LedgerAccount> endpoint="/accounts/ledgers/" value={form.purchase_account ?? null} params={{ is_active: 'true' }} placeholder="Purchase (default)"
                    display={(a) => `${a.name} (${a.group_name})`} onChange={(aid) => set({ purchase_account: aid })} aria-label="Purchase ledger" />
                </Field>
                <Checkbox label="GST input credit can be claimed (ITC)" checked={Boolean(form.itc_eligible)} onChange={(v) => set({ itc_eligible: v })} />
                <Checkbox label="Non-GST supply (no GST on this bill)" checked={Boolean(form.non_gst)} onChange={(v) => set({ non_gst: v })} />
              </FormGrid>
            </Card>
          </div>
          <Card title="Transport" icon={RiTruckLine}>
            <FormGrid>
              <Field label="RR / GR no."><TextInput value={form.rrgr_no} onChange={(v) => set({ rrgr_no: v })} /></Field>
              <Field label="RR / GR date"><TextInput type="date" value={form.rrgr_date} onChange={(v) => set({ rrgr_date: v || null })} /></Field>
              <Field label="Transporter"><TextInput value={form.transporter} onChange={(v) => set({ transporter: v })} /></Field>
              <Field label="Vehicle no."><TextInput value={form.vehicle_no} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
              <Field label="E-way bill no."><TextInput value={form.eway_bill_no} onChange={(v) => set({ eway_bill_no: v })} /></Field>
            </FormGrid>
          </Card>
        </fieldset>

        {editable && form.party && material && (
          <Card title="Pending receipts (MRN) to bill" icon={RiFileList3Line} description="Authorised receipts from this supplier that are not billed yet." bodyClassName="p-3"
            actions={receipts.length > 0 ? <div className="flex flex-wrap gap-2">{receipts.map((r) => <Button key={r.receipt} size="xsmall" tone="soft" icon={RiAddLine} onClick={() => addAllFrom(r.receipt)}>All of {r.receipt_number}</Button>)}</div> : undefined}>
            {isPhone ? (
              <Cards items={available} getKey={(p) => p.mrn_line} empty="No unbilled receipts for this supplier."
                onOpen={(p) => { addMrn(p); setOpenLine(form.lines.length) }}
                render={(p) => (
                  <span className="flex min-w-0 flex-col gap-0.5 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">{p.item_code}</span>
                      <span className="flex shrink-0 items-center gap-1 text-label-sm text-primary-base"><RiAddLine className="size-4" aria-hidden />Add</span>
                    </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600">{p.item_name}</span>
                    <CardFigures items={[
                      ['To bill', `${qty(p.balance_qty)} ${p.uom ?? ''}`],
                      ['Order rate', `₹${money(p.rate)}`],
                      ['Received', date(p.receipt_date)],
                    ]} />
                    <span className="text-paragraph-xs text-text-sub-600">{p.receipt_number}{p.supplier_bill_no ? ` · their bill ${p.supplier_bill_no}` : ''}</span>
                  </span>
                )} />
            ) : (
            <Table dense>
              <thead><tr><Th>MRN</Th><Th>Date</Th><Th>Their bill</Th><Th>Order</Th><Th>Item</Th><Th align="right">To bill</Th><Th>Unit</Th><Th align="right">Order rate</Th><Th /></tr></thead>
              <tbody>
                {available.map((p) => (
                  <Tr key={p.mrn_line}>
                    <Td strong>{p.receipt_number}</Td><Td>{date(p.receipt_date)}</Td><Td muted>{p.supplier_bill_no}</Td><Td muted>{p.po_number}</Td>
                    <Td><span className="font-medium">{p.item_code}</span> <span className="text-text-sub-600">{p.item_name}</span></Td>
                    <Td align="right" strong>{qty(p.balance_qty)}</Td><Td muted>{p.uom}</Td><Td align="right">{money(p.rate)}</Td>
                    <Td><Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => addMrn(p)}>Add</Button></Td>
                  </Tr>
                ))}
                {!pending.isLoading && available.length === 0 && <EmptyRow colSpan={9} icon={RiFileList3Line}>No unbilled receipts for this supplier.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </Card>
        )}

        <Card title="Bill lines" icon={RiReceiptLine} bodyClassName="p-3"
          actions={editable && !material && form.party ? <Button size="xsmall" tone="soft" icon={RiAddLine}
            onClick={() => set({ lines: [...form.lines, { mrn_line: null, item: form.lines.at(-1)?.item ?? null, item_code: form.lines.at(-1)?.item_code, item_name: form.lines.at(-1)?.item_name,
              description: '', qty: '1', rate: '', discount_pct: '0', account: form.lines.at(-1)?.account ?? null, typed_gst_rate: form.lines.at(-1)?.typed_gst_rate ?? '18' }] })}>Add line</Button> : undefined}>
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {isPhone ? (
            <div>
              <Cards items={form.lines.map((l, i) => ({ l, i }))} getKey={({ l, i }) => l.id ?? `n${l.mrn_line}-${i}`}
                empty={form.party ? 'Tap a pending receipt above to add it.' : 'Pick the supplier first.'}
                onOpen={editable ? ({ i }) => setOpenLine(i) : undefined}
                render={({ l, i }) => {
                  const c = computed?.[i] ?? l
                  return (
                    <span className="flex min-w-0 flex-col gap-0.5 text-left">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                        {c?.line_total != null && <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(c.line_total)}</span>}
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                      <span className="text-paragraph-sm tabular-nums text-text-sub-600">
                        {qty(l.qty)} × ₹{money(l.rate)}{Number(l.discount_pct) ? ` · ${Number(l.discount_pct)}% off` : ''}{c?.gst_rate != null ? ` · GST ${Number(c.gst_rate)}%` : ''}
                      </span>
                      <span className="text-paragraph-xs text-text-sub-600">{l.mrn_number}{l.po_number ? ` · order ${l.po_number}` : ''}</span>
                    </span>
                  )
                }} />
              {form.lines.length > 0 && t && <SheetTotal label="Bill total" value={`₹${money(t.grand_total)}`} />}
              <BillLineSheet line={openLine != null ? form.lines[openLine] : undefined} calc={openLine != null ? computed?.[openLine] : undefined}
                onChange={(patch) => openLine != null && setLine(openLine, patch)} onClose={() => setOpenLine(null)}
                onRemove={() => { if (openLine != null) set({ lines: form.lines.filter((_, j) => j !== openLine) }); setOpenLine(null) }} />
            </div>
          ) : (
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th>{material ? <Th>MRN / order</Th> : <Th className="min-w-[220px]">Ledger</Th>}<Th className="min-w-[200px]">Item</Th><Th align="right">Qty</Th><Th align="right">Rate</Th><Th align="right">Disc. %</Th>
              <Th>HSN</Th><Th align="right">GST %</Th><Th align="right">Taxable</Th><Th align="right">GST</Th><Th align="right">Total</Th>{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const c = computed?.[i] ?? l
                return (
                  <Tr key={l.id ?? `n${l.mrn_line}-${i}`}>
                    <Td muted>{i + 1}</Td>
                    {material
                      ? <Td className="whitespace-nowrap">{l.mrn_number}<div className="text-paragraph-xs text-text-sub-600">{l.po_number}</div>{!editable && l.account_name ? <div className="text-paragraph-xs text-text-sub-600">{l.account_name}</div> : null}</Td>
                      : <Td>{editable
                        ? <Lookup<LedgerAccount> endpoint="/accounts/ledgers/" value={l.account ?? null} size="xsmall" params={{ is_active: 'true' }} placeholder={form.bill_type === 'S' ? 'Purchase (default)' : 'Pick the ledger'}
                            display={(a) => `${a.name} (${a.group_name})`} onChange={(aid, a) => setLine(i, { account: aid, account_name: a?.name })} aria-label={`Ledger for line ${i + 1}`} />
                        : <span>{l.account_name || <span className="text-text-sub-600">{b?.purchase_account_name || 'Purchase'}</span>}</span>}</Td>}
                    <Td>{editable && !material
                      ? <Lookup<Item> endpoint="/masters/items/" value={l.item ?? null} size="xsmall" display={(it) => `${it.code} - ${it.name}`}
                          onChange={(iid, it) => setLine(i, { item: iid, item_code: it?.code, item_name: it?.name })} aria-label={`Item for line ${i + 1}`} />
                      : <><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></>}
                      {editable
                        ? <TextInput size="xsmall" className="mt-1 w-44" maxLength={40} placeholder="GSTR-2A/2B ref." aria-label={`GSTR-2A/2B reference for line ${i + 1}`}
                            value={l.gstr2_ref ?? ''} onChange={(v) => setLine(i, { gstr2_ref: v })} />
                        : l.gstr2_ref && <div className="text-paragraph-xs text-text-sub-600">GSTR-2A/2B: {l.gstr2_ref}</div>}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-24" type="number" step="any" aria-label={`Quantity for line ${i + 1}`} value={l.qty} onChange={(v) => setLine(i, { qty: v })} /> : qty(l.qty)}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-28" type="number" step="any" aria-label={`Rate for line ${i + 1}`} value={l.rate} onChange={(v) => setLine(i, { rate: v })} /> : money(l.rate)}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-16" type="number" step="any" aria-label={`Discount for line ${i + 1}`} value={l.discount_pct} onChange={(v) => setLine(i, { discount_pct: v })} /> : Number(l.discount_pct) || ''}</Td>
                    <Td muted>{c?.hsn_code}</Td>
                    <Td align="right" muted>{editable && !material
                      ? <Select size="xsmall" className="w-24" aria-label={`GST rate for line ${i + 1}`} value={l.typed_gst_rate ?? ''} placeholder="Item's" options={GST_RATES}
                          onChange={(v) => setLine(i, { typed_gst_rate: v || null })} />
                      : c?.gst_rate != null ? Number(c.gst_rate) : ''}</Td>
                    <Td align="right" className="tabular-nums">{c?.taxable_value != null ? money(c.taxable_value) : ''}</Td>
                    <Td align="right" className="tabular-nums">{c?.taxable_value != null ? money(sumTax(c)) : ''}</Td>
                    <Td align="right" className="tabular-nums">{c?.line_total != null ? money(c.line_total) : ''}</Td>
                    {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                  </Tr>
                )
              })}
              {form.lines.length === 0 && <EmptyRow colSpan={12} icon={RiReceiptLine}>{!form.party ? 'Pick the supplier first.' : material ? 'Add lines from the pending receipts above.' : 'Press Add line and type the bill: ledger, GST rate and amount.'}</EmptyRow>}
            </tbody>
            {form.lines.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={3} align="right" className="font-normal text-text-sub-600">Total quantity</Tf>
                <Tf align="right" className="tabular-nums">{qty(form.lines.reduce((s, l) => s + Number(l.qty || 0), 0))}</Tf>
                <Tf colSpan={8} />
              </tr></tfoot>
            )}
          </Table>
          )}
        </Card>

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-6">
            <Card title="Charges, TDS & TCS" icon={RiCalculatorLine} description="Freight, packing and insurance carry GST at the highest rate on the bill.">
              <FormGrid as="fieldset" disabled={!editable} className="lg:grid-cols-3 xl:grid-cols-3">
                {money0('packing_forwarding', 'Packing & forwarding')}
                {money0('freight', 'Freight')}
                {money0('insurance', 'Insurance')}
                {money0('other_add', 'Other (add)')}
                {money0('other_less', 'Other (less)')}
                {money0('tcs_amount', 'TCS collected by supplier')}
                <Field label="TDS section" error={fieldError(err, 'tds_section')}>
                  <Select value={form.tds_section ?? ''} placeholder="No section" onChange={(v) => {
                    const sec = (sections.data ?? []).find((x) => x.id === Number(v))
                    const deductee = party.data?.tds_deductee || ((party.data?.pan ?? '')[3]?.toUpperCase() === 'C' ? 'C' : 'N')
                    set({ tds_section: v ? Number(v) : null, tds_rate: sec ? (deductee === 'C' ? sec.rate_company : sec.rate_other) : '0' })
                  }} options={(sections.data ?? []).filter((x) => x.is_active || x.id === form.tds_section).map((x) => ({ value: x.id, label: `${x.code} - ${x.name}` }))} />
                </Field>
                {money0('tds_rate', 'TDS rate %', 'e.g. 1 for 194C, 0.1 for 194Q')}
                {money0('tds_basic', 'TDS on amount', 'Blank or 0 = taxable value')}
                {money0('round_off', 'Round off', 'Under ₹1, + or −')}
                <Checkbox label="Rate difference accepted" checked={Boolean(form.rate_difference_ok)} onChange={(v) => set({ rate_difference_ok: v })} className="self-end pb-2" />
                {material && (can('purchase.bill_over_receipt') || form.over_receipt_ok) && (
                  <Checkbox label="Bill more than received" checked={Boolean(form.over_receipt_ok)} className="self-end pb-2"
                    onChange={(v) => set(v ? { over_receipt_ok: true } : { over_receipt_ok: false, over_receipt_reason: '' })} />
                )}
                {form.over_receipt_ok && (
                  <Field label="Why more than received" error={fieldError(err, 'over_receipt_reason') || fieldError(err, 'over_receipt_ok')} wide>
                    <TextInput value={form.over_receipt_reason ?? ''} maxLength={200} placeholder="e.g. supplier billed by weight; short receipt to be taken up"
                      onChange={(v) => set({ over_receipt_reason: v })} />
                  </Field>
                )}
              </FormGrid>
            </Card>
            {b && b.voucher_lines.length > 0 && (
              <Card title="Accounting entry" icon={RiBankCardLine} bodyClassName="p-3">
                <Table dense>
                  <thead><tr><Th>Account</Th><Th align="right">Debit</Th><Th align="right">Credit</Th></tr></thead>
                  <tbody>{b.voucher_lines.map((v, i) => (
                    <Tr key={i}><Td>{v.account} <span className="text-paragraph-xs text-text-sub-600">{v.code}</span></Td>
                      <Td align="right" className="tabular-nums">{Number(v.debit) ? money(v.debit) : ''}</Td>
                      <Td align="right" className="tabular-nums">{Number(v.credit) ? money(v.credit) : ''}</Td></Tr>
                  ))}</tbody>
                </Table>
              </Card>
            )}
            {facts.length > 0 && <Card title="History" icon={RiTimeLine}><Facts items={facts} /></Card>}
          </div>
          <Card title="Totals" icon={RiCalculatorLine} description={editable && calc.data ? 'Live preview' : undefined}>
            <TotalsList rows={t ? [
              ['Taxable value', t.taxable_value], ['CGST', t.cgst_amount], ['SGST', t.sgst_amount], ['IGST', t.igst_amount], ['Cess', t.cess_amount],
              ['Bill total', t.grand_total, true], ['Less TDS', t.tds_amount ? -Number(t.tds_amount) : 0], ['Net payable', t.net_payable, true],
            ] : undefined} />
          </Card>
        </div>
      </div>
      {cancelling && <ReasonDialog title="Cancel this bill?" busy={action.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
  )
}

/** One bill line on a phone: the quantity, rate and discount as on the supplier's paper bill. */
function BillLineSheet({ line: l, calc, onChange, onClose, onRemove }: {
  line?: PurchaseBillLine; calc?: PurchaseCalc['lines'][number]; onChange: (patch: Partial<PurchaseBillLine>) => void; onClose: () => void; onRemove: () => void
}) {
  const c = calc ?? l
  return (
    <Sheet open={Boolean(l)} onClose={onClose} icon={RiReceiptLine} title={l?.item_code ?? ''}
      footer={l && (
        <>
          <Button tone="danger" icon={RiDeleteBinLine} onClick={onRemove}>Remove</Button>
          <Button tone="primary" onClick={onClose}>Done</Button>
        </>
      )}>
      {l && c && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{l.item_name}<br />{l.mrn_number}{l.po_number ? ` · order ${l.po_number}` : ''}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Quantity">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.qty} onChange={(v) => onChange({ qty: v })} />
            </Field>
            <Field label="Rate (₹)">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rate} onChange={(v) => onChange({ rate: v })} />
            </Field>
            <Field label="Discount %">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.discount_pct} onChange={(v) => onChange({ discount_pct: v })} />
            </Field>
          </div>
          <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 rounded-2xl bg-bg-white-0 p-4 text-paragraph-md ring-1 ring-inset ring-stroke-soft-200">
            <dt className="text-text-sub-600">HSN · GST</dt>
            <dd className="m-0 text-right tabular-nums">{c.hsn_code ? `${c.hsn_code}${c.gst_rate != null ? ` · ${Number(c.gst_rate)}%` : ''}` : '–'}</dd>
            <dt className="text-text-sub-600">Taxable</dt>
            <dd className="m-0 text-right tabular-nums">{c.taxable_value != null ? `₹${money(c.taxable_value)}` : '–'}</dd>
            <dt className="text-text-sub-600">GST</dt>
            <dd className="m-0 text-right tabular-nums">{c.taxable_value != null ? `₹${money(sumTax(c))}` : '–'}</dd>
            <dt className="text-label-md text-text-strong-950">Line total</dt>
            <dd className="m-0 text-right text-label-md tabular-nums text-text-strong-950">{c.line_total != null ? `₹${money(c.line_total)}` : '–'}</dd>
          </dl>
        </div>
      )}
    </Sheet>
  )
}

/** Legacy S7051 "Pending MRN for Bill Pass": authorised receipts not yet billed, oldest first. */
export function PendingMrn() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [partyId, setPartyId] = useState<number | null>(null)
  const list = useQuery({
    queryKey: ['/purchase/pending-mrn', partyId],
    queryFn: () => api<PendingMrnLine[]>(`/purchase/pending-mrn/${qs({ party: partyId })}`, { oneUnit: true }),
  })
  const rows = list.data ?? []
  const total = rows.reduce((s, r) => s + Number(r.balance_qty) * Number(r.net_rate), 0)
  const isPhone = useIsPhone()
  if (isPhone) return (
    <div>
      <PageHeader title="Pending MRN for bill pass" code="S7051" icon={RiFileList3Line}
        description="Goods that came in and were accepted, but whose supplier bill is not entered yet. Tap one to pass its bill." />
      <ErrorBanner error={list.error} />
      <div className="mb-3 flex flex-col gap-2">
        <Lookup<Party> endpoint="/masters/parties/" value={partyId} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => setPartyId(pid)} aria-label="Supplier" placeholder="All suppliers" />
        <p className="m-0 text-paragraph-sm text-text-sub-600">Approx. value pending: <b className="text-text-strong-950">₹ {money(total)}</b></p>
      </div>
      {list.isLoading ? <Loading /> : (
        <Cards items={rows} getKey={(r) => r.mrn_line} empty="Every receipt has been billed."
          onOpen={(r) => navigate(can('purchase.add_purchasebill') ? `/purchase/bills/new?party=${r.party}` : `/purchase/receipts/${r.receipt}`)}
          render={(r) => (
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">{r.party_name}</span>
                <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(Number(r.balance_qty) * Number(r.net_rate))}</span>
              </span>
              <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_code} {r.item_name}</span>
              <CardFigures items={[
                ['Received', date(r.receipt_date)],
                ['To bill', `${qty(r.balance_qty)} ${r.uom ?? ''}`],
                ['Waiting', <span key="v" className={r.age_days > 30 ? 'text-warning-base' : ''}>{r.age_days} day{r.age_days === 1 ? '' : 's'}</span>],
              ]} />
              <span className="text-paragraph-xs text-text-sub-600">{r.receipt_number}{r.supplier_bill_no ? ` · their bill ${r.supplier_bill_no}` : ''}</span>
            </span>
          )} />
      )}
    </div>
  )
  return (
    <div>
      <PageHeader title="Pending MRN for bill pass" code="S7051" icon={RiFileList3Line}
        description="Goods that came in and were accepted, but whose supplier bill is not entered yet." />
      <ErrorBanner error={list.error} />
      <Card flush>
        <FilterBar>
          <div className="w-80"><Lookup<Party> endpoint="/masters/parties/" value={partyId} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => setPartyId(pid)} aria-label="Supplier" placeholder="All suppliers" /></div>
          <span className="ml-auto text-paragraph-sm text-text-sub-600">Approx. value pending: <b className="text-text-strong-950">₹ {money(total)}</b></span>
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>MRN</Th><Th>Date</Th><Th align="right">Age (days)</Th><Th>Supplier</Th><Th>Their bill</Th><Th>Order</Th><Th>Item</Th><Th align="right">To bill</Th><Th>Unit</Th><Th align="right">Value</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.mrn_line}>
                  <Td strong><a className="hover:underline" href={`/purchase/receipts/${r.receipt}`} onClick={(e) => { e.preventDefault(); navigate(`/purchase/receipts/${r.receipt}`) }}>{r.receipt_number}</a><UnitTag row={r} className="ml-1.5" /></Td>
                  <Td className="whitespace-nowrap">{date(r.receipt_date)}</Td>
                  <Td align="right" className={r.age_days > 30 ? 'font-medium text-warning-base' : ''}>{r.age_days}</Td>
                  <Td>{r.party_name}</Td>
                  <Td muted>{r.supplier_bill_no}{r.supplier_bill_date ? ` · ${date(r.supplier_bill_date)}` : ''}</Td>
                  <Td muted>{r.po_number}</Td>
                  <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                  <Td align="right" strong>{qty(r.balance_qty)}</Td>
                  <Td muted>{r.uom}</Td>
                  <Td align="right" className="tabular-nums">{money(Number(r.balance_qty) * Number(r.net_rate))}</Td>
                  <Td>{can('purchase.add_purchasebill') && <ButtonLink size="xsmall" tone="soft" icon={RiReceiptLine} to={(r as { _unit?: number })._unit ? `/purchase/bills/new?party=${r.party}&unit=${(r as { _unit?: number })._unit}` : fromThisUnit(`/purchase/bills/new?party=${r.party}`)}>Pass bill</ButtonLink>}</Td>
                </Tr>
              ))}
              {!list.isLoading && rows.length === 0 && <EmptyRow colSpan={11} icon={RiFileList3Line}>Every receipt has been billed.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
    </div>
  )
}
