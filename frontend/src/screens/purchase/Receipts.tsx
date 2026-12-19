import {
  RiAddLine, RiArrowLeftLine, RiCheckDoubleLine, RiCloseCircleLine, RiDeleteBinLine, RiFileList3Line, RiFileTextLine,
  RiInboxArchiveLine, RiSaveLine, RiTimeLine, RiTruckLine, RiUser3Line,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { GateEntry, Location, MaterialReceipt, MaterialReceiptLine, Party, PendingPoLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import { Sheet, SheetTotal } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Facts, Field, fieldError, FormGrid, IconButton, InlineField, Loading,
  Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useParamState, useDebounced,
} from '../../components/ui'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { PhoneFilters, SupplierStrip, useParty, useSeries } from './common'
import { UnitTag } from '../../components/UnitTag'
import { ProcessChain } from '../../components/ProcessChain'
import { SeriesSelect, useDocSeries } from '../../series'

const STATUSES = [
  { value: 'D', label: 'Awaiting authorisation' },
  { value: 'A', label: 'Authorised' },
  { value: 'X', label: 'Cancelled' },
]

const RECEIPT_COLUMNS: GridColumn<MaterialReceipt>[] = [
  { key: 'number', label: 'MRN no.', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
  { key: 'party', label: 'Supplier', width: 240, filter: 'text', text: (r) => r.party_name,
    cell: (r) => <span title={r.party_name}>{r.party_name} <span className="text-paragraph-xs text-text-sub-600">{r.party_code}</span></span> },
  { key: 'gate_entry', label: 'Gate entry', width: 130, filter: 'text', text: (r) => r.gate_entry_number, cell: (r) => <span className="text-text-sub-600">{r.gate_entry_number}</span> },
  { key: 'challan', label: 'Challan', width: 130, filter: 'text', text: (r) => r.challan_no, cell: (r) => <span className="text-text-sub-600">{r.challan_no}</span> },
  { key: 'bill', label: 'Supplier bill', width: 170, filter: 'text', text: (r) => `${r.bill_no}${r.bill_date ? ` · ${date(r.bill_date)}` : ''}`,
    cell: (r) => <span className="text-text-sub-600">{r.bill_no}{r.bill_date ? ` · ${date(r.bill_date)}` : ''}</span> },
  { key: 'value', label: 'Value', width: 120, align: 'right', filter: 'number', text: (r) => r.total_value, cell: (r) => money(r.total_value) },
  { key: 'status', label: 'Status', width: 170, filter: { options: STATUSES }, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

export function MaterialReceiptList() {
  return useIsPhone() ? <MaterialReceiptListPhone /> : <MaterialReceiptListGrid />
}

function MaterialReceiptListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [params] = useSearchParams()
  const anyDate = params.has('status') || params.has('f_status')
  const grid = useGrid(RECEIPT_COLUMNS, { status: '', from: anyDate ? '' : firstOfMonth(), to: anyDate ? '' : today() })
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<MaterialReceipt>>(`/purchase/receipts/${qs({ ...grid.params, from: undefined, to: undefined, date_from: from, date_to: to, status, page: p, page_size: n, ordering: '-date' })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/purchase/receipts', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('purchase.add_materialreceipt')
    ? [{ label: 'New receipt', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/purchase/receipts/new') }] : []
  return (
    <div>
      <PageHeader title="Material receipts (MRN)" code="S3003" icon={RiInboxArchiveLine}
        description="Goods received against authorised purchase orders. Authorising a receipt adds the accepted quantity to stock." />
      <DataGrid listKey="purchase-receipts" title="Material receipts" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/receipts/${r.id}`)} actions={actions} noun="receipts"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty="No receipts match. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-48" value={f.draft.status} placeholder="Any status" onChange={(v) => f.apply({ status: v })} options={STATUSES} />
        </>} />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function MaterialReceiptListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status ? '' : firstOfMonth())
  const [to, setTo] = useState(status ? '' : today())
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<MaterialReceipt>('/purchase/receipts/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader title="Material receipts (MRN)" code="S3003" icon={RiInboxArchiveLine}
        description="Goods received against authorised purchase orders. Authorising a receipt adds the accepted quantity to stock.">
        {can('purchase.add_materialreceipt') && <ButtonLink tone="primary" icon={RiAddLine} to="/purchase/receipts/new">New receipt</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="MRN, supplier, challan, bill"
        from={from} to={to} onFrom={setFrom} onTo={setTo} status={status} onStatus={setStatus} statuses={STATUSES} />
      <CardList list={cards} noun="receipts" getKey={(r) => r.id} empty="No receipts in this period." onOpen={(r) => navigate(`/purchase/receipts/${r.id}`)}
        render={(r) => (
          <ListCard title={r.number} right={`₹${money(r.total_value)}`} subtitle={r.party_name}
            meta={[date(r.date), r.challan_no && `challan ${r.challan_no}`, r.bill_no && `bill ${r.bill_no}`].filter(Boolean).join(' · ')}
            status={<StatusBadge status={r.status} label={r.status_display} />} />
        )} />
    </div>
  )
}

type Form = Omit<Partial<MaterialReceipt>, 'lines'> & { lines: MaterialReceiptLine[] }

const RECEIPT_TYPES = [{ value: 'N', label: 'Normal (purchase)' }, { value: 'R', label: 'Returnable (back from a returnable issue)' }]

/** Goods out on returnable issues to this party, still to come back (pending RGP). */
interface PendingReturn {
  issue_line: number; issue: number; number: string; date: string; item: number; item_code: string; item_name: string; uom: string
  qty: string; returned_qty: string; balance_qty: string; rate: string; purpose: string; expected_return_date: string | null; overdue: boolean
}

const blank = (): Form => ({
  receipt_type: 'N', date: today(), gate_entry: null, challan_no: '', challan_date: null, bill_no: '', bill_date: null, eway_bill_no: '',
  transporter: '', vehicle_no: '', remarks: '', lines: [],
})

function toPayload(form: Form) {
  const { lines, ...rest } = form
  return {
    ...rest,
    lines: lines.map((l) => ({
      po_line: l.po_line, returnable_issue_line: l.returnable_issue_line ?? null, item: l.item, received_qty: l.received_qty || '0',
      rejected_qty: l.rejected_qty || '0', assessable_rate: l.assessable_rate || '0', location: l.location, rack: l.rack, remarks: l.remarks,
    })),
  }
}

export function MaterialReceiptEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>(blank)
  const [notice, setNotice] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)

  const receipt = useQuery({ queryKey: ['/purchase/receipts', id], queryFn: () => api<MaterialReceipt>(`/purchase/receipts/${id}/`), enabled: !isNew })
  const series = useSeries('MR')
  const party = useParty(form.party)
  const locations = useQuery({ queryKey: ['/masters/locations', 'all'], queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200') })
  const status = receipt.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('purchase.add_materialreceipt') : can('purchase.change_materialreceipt'))
  const pending = useQuery({
    queryKey: ['/purchase/orders/pending-lines', form.party],
    queryFn: () => api<PendingPoLine[]>(`/purchase/orders/pending-lines/${qs({ party: form.party })}`),
    enabled: editable && Boolean(form.party),
  })
  const returnable = form.receipt_type === 'R'
  const pendingReturns = useQuery({
    queryKey: ['/inventory/returnable-issues/pending-returns', form.party],
    queryFn: () => api<PendingReturn[]>(`/inventory/returnable-issues/pending-returns/${qs({ party: form.party })}`),
    enabled: editable && returnable && Boolean(form.party),
  })

  useEffect(() => { if (receipt.data) setForm({ ...receipt.data }) }, [receipt.data])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<MaterialReceiptLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const defaultLoc = locations.data?.results.find((l) => l.code === 'RM')?.id ?? locations.data?.results[0]?.id ?? null

  function addPoLine(p: PendingPoLine) {
    set({
      lines: [...form.lines, {
        po_line: p.po_line, po_number: p.order_number, po_date: p.order_date, po_qty: p.ordered_qty, item: p.item, item_code: p.item_code,
        item_name: p.item_name, uom: p.uom, received_qty: p.balance_qty, rejected_qty: '0', rate: p.net_rate, location: defaultLoc, rack: '', remarks: '',
      }],
    })
  }

  function addReturn(p: PendingReturn) {
    set({
      lines: [...form.lines, {
        po_line: null, returnable_issue_line: p.issue_line, issue_number: p.number, issue_date: p.date, issue_qty: p.qty, item: p.item,
        item_code: p.item_code, item_name: p.item_name, uom: p.uom, received_qty: p.balance_qty, rejected_qty: '0', rate: p.rate,
        location: defaultLoc, rack: '', remarks: '',
      }],
    })
  }

  async function pickGate(gid: number | null, rec: GateEntry | null) {
    if (!gid || !rec) return set({ gate_entry: null })
    set({
      gate_entry: gid, party: rec.party, challan_no: rec.challan_no || form.challan_no, challan_date: rec.challan_date || form.challan_date,
      bill_no: rec.bill_no || form.bill_no, bill_date: rec.bill_date || form.bill_date, vehicle_no: rec.vehicle_no || form.vehicle_no,
      eway_bill_no: rec.eway_bill_no || form.eway_bill_no, transporter: rec.transporter_name || form.transporter,
    })
    // As CMC's MRN from a gate entry: its order lines come in with the challan quantity, the order's rate and the
    // item's own store and rack. Lines already on the receipt are kept; each can still be changed or removed.
    const [entry, open] = await Promise.all([
      api<GateEntry>(`/gate/entries/${gid}/`),
      api<PendingPoLine[]>(`/purchase/orders/pending-lines/${qs({ party: rec.party })}`),
    ])
    const byLine = new Map(open.map((p) => [p.po_line, p]))
    const fromGate = (entry.lines ?? []).filter((g) => g.po_line && byLine.has(g.po_line)).map((g): MaterialReceiptLine => {
      const p = byLine.get(g.po_line!)!
      return {
        po_line: p.po_line, po_number: p.order_number, po_date: p.order_date, po_qty: p.ordered_qty, item: p.item, item_code: p.item_code,
        item_name: p.item_name, uom: p.uom, received_qty: String(g.challan_qty), rejected_qty: '0', rate: p.net_rate,
        assessable_rate: Number(p.net_rate || 0) ? undefined : (g.assessable_rate ? String(g.assessable_rate) : undefined),
        location: g.store_location ?? defaultLoc, rack: g.store_rack ?? '', remarks: '',
      }
    })
    if (fromGate.length) setForm((f) => ({ ...f, lines: [...f.lines.filter((l) => !fromGate.some((n) => n.po_line === l.po_line)), ...fromGate] }))
  }

  const save = useMutation({
    mutationFn: () => (isNew
      ? api<MaterialReceipt>('/purchase/receipts/', { method: 'POST', json: toPayload(form) })
      : api<MaterialReceipt>(`/purchase/receipts/${id}/`, { method: 'PUT', json: toPayload(form) })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/purchase/receipts', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/purchase/receipts'] })
      setNotice(`Receipt ${saved.number} saved. Stock is updated when it is authorised.`)
      if (isNew) navigate(`/purchase/receipts/${saved.id}`, { replace: true })
      else setForm({ ...saved })
    },
  })
  const action = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'authorise' | 'cancel'; body?: unknown }) => {
      if (verb === 'authorise' && editable) await save.mutateAsync() // authorise what is on screen, not the last save
      return api<MaterialReceipt>(`/purchase/receipts/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (saved, { verb }) => {
      queryClient.setQueryData(['/purchase/receipts', String(saved.id)], saved)
      for (const key of ['/purchase/receipts', '/purchase/orders', '/purchase/pending-mrn', '/gate/entries']) void queryClient.invalidateQueries({ queryKey: [key] })
      setCancelling(false)
      setNotice(verb === 'authorise' ? 'Receipt authorised. The accepted quantity is now in stock and the bill can be passed.' : 'Receipt cancelled and the stock reversed.')
    },
  })

  if (!isNew && receipt.isLoading) return <Loading />
  const err = save.error ?? action.error
  const r = receipt.data
  const used = new Set(form.lines.map((l) => l.po_line))
  const available = (pending.data ?? []).filter((p) => !used.has(p.po_line))
  const usedReturns = new Set(form.lines.map((l) => l.returnable_issue_line))
  const availableReturns = (pendingReturns.data ?? []).filter((p) => !usedReturns.has(p.issue_line))
  // Free-supply lines (rate 0) are valued at their assessable rate (CMC LD_RATE), so their stock isn't worth nothing.
  const lineRate = (l: MaterialReceiptLine) => Number(l.rate || 0) || Number(l.assessable_rate || 0)
  const totalValue = form.lines.reduce((s, l) => s + (Number(l.received_qty || 0) - Number(l.rejected_qty || 0)) * lineRate(l), 0)
  const facts: [string, string][] = r && !isNew ? [
    ...(r.authorised_at ? [['Authorised', `${r.authorised_by_name} · ${dateTime(r.authorised_at)}`] as [string, string]] : []),
    ...(r.cancel_reason ? [['Cancelled', r.cancel_reason] as [string, string]] : []),
  ] : []

  return (
    <div>
      <PageHeader title={isNew ? 'New material receipt' : `MRN ${r?.number}`} code="S3003" icon={RiInboxArchiveLine}
        description="Record what arrived against purchase orders. Only the accepted quantity (received − rejected) goes into stock."
        badge={!isNew ? <StatusBadge status={status} label={r?.status_display} /> : undefined}>
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/receipts">List</ButtonLink>
        {status === 'A' && can('purchase.cancel_materialreceipt') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel receipt</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
        {!isNew && status === 'D' && can('purchase.authorise_materialreceipt') && (
          <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => { setNotice(''); action.mutate({ verb: 'authorise' }) }} disabled={action.isPending}>Authorise</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}

      <div className="flex flex-col gap-6">
        {!isNew && r?.gate_entry && <ProcessChain kind="purchase_receipt" id={r.id} />}
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card title="Supplier" icon={RiUser3Line} description="Pick the gate entry if the vehicle was logged at the gate">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Gate entry (optional)" error={fieldError(err, 'gate_entry')} wide>
                  <Lookup<GateEntry> endpoint="/gate/entries/" value={form.gate_entry ?? null} disabled={!isNew} params={{ pending: 'true', entry_type: 'PUR' }}
                    display={(g) => `${g.number} - ${g.party_name}`} onChange={pickGate} aria-label="Gate entry" />
                </Field>
                <Field label="Receipt type" error={fieldError(err, 'receipt_type')} wide
                  hint={returnable ? 'Our goods coming back from a supplier they were sent to on a returnable issue (RGP)' : undefined}>
                  <Select value={form.receipt_type ?? 'N'} disabled={!isNew || form.lines.length > 0} onChange={(v) => set({ receipt_type: v as 'N' | 'R' })} options={RECEIPT_TYPES} />
                </Field>
                <Field label="Supplier" error={fieldError(err, 'party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} disabled={!isNew || form.lines.length > 0}
                    display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => set({ party: pid ?? undefined })} aria-label="Supplier" />
                </Field>
                <SupplierStrip party={party.data} />
              </FormGrid>
            </Card>
            <Card title="Receipt details" icon={RiFileTextLine}>
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Series" error={fieldError(err, 'series')}>
                  <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
                </Field>
                <Field label="MRN no."><TextInput readOnly value={form.number || '(on saving)'} /></Field>
                <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
                <Field label="Remarks"><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
              </FormGrid>
            </Card>
          </div>
          <Card title="Documents & transport" icon={RiTruckLine}>
            <FormGrid>
              <Field label="Challan no."><TextInput value={form.challan_no} onChange={(v) => set({ challan_no: v })} /></Field>
              <Field label="Challan date"><TextInput type="date" value={form.challan_date} onChange={(v) => set({ challan_date: v || null })} /></Field>
              <Field label="Supplier bill no."><TextInput value={form.bill_no} onChange={(v) => set({ bill_no: v })} /></Field>
              <Field label="Supplier bill date"><TextInput type="date" value={form.bill_date} onChange={(v) => set({ bill_date: v || null })} /></Field>
              <Field label="E-way bill no."><TextInput value={form.eway_bill_no} onChange={(v) => set({ eway_bill_no: v })} /></Field>
              <Field label="Transporter"><TextInput value={form.transporter} onChange={(v) => set({ transporter: v })} /></Field>
              <Field label="Vehicle no."><TextInput value={form.vehicle_no} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
            </FormGrid>
          </Card>
        </fieldset>

        {editable && form.party && returnable && (
          <Card title="Goods out with this supplier" icon={RiFileList3Line} description="Returnable issues to this supplier with quantity still to come back. Click Add to receive a line." bodyClassName="p-3">
            <Table dense>
              <thead><tr><Th>Returnable issue</Th><Th>Date</Th><Th>Item</Th><Th align="right">Sent</Th><Th align="right">Back</Th><Th align="right">Still out</Th><Th>Unit</Th><Th>Purpose</Th><Th>Expected back</Th><Th /></tr></thead>
              <tbody>
                {availableReturns.map((p) => (
                  <Tr key={p.issue_line}>
                    <Td strong>{p.number}</Td><Td>{date(p.date)}</Td>
                    <Td><span className="font-medium">{p.item_code}</span> <span className="text-text-sub-600">{p.item_name}</span></Td>
                    <Td align="right">{qty(p.qty)}</Td><Td align="right">{qty(p.returned_qty)}</Td><Td align="right" strong>{qty(p.balance_qty)}</Td><Td muted>{p.uom}</Td>
                    <Td muted>{p.purpose}</Td>
                    <Td>{p.expected_return_date ? <span className={p.overdue ? 'text-error-base' : ''}>{date(p.expected_return_date)}</span> : ''}</Td>
                    <Td><Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => addReturn(p)}>Add</Button></Td>
                  </Tr>
                ))}
                {!pendingReturns.isLoading && availableReturns.length === 0 && <EmptyRow colSpan={10} icon={RiFileList3Line}>Nothing is out with this supplier on a returnable issue.</EmptyRow>}
              </tbody>
            </Table>
          </Card>
        )}

        {editable && form.party && !returnable && (
          <Card title="Pending order lines" icon={RiFileList3Line} description={`Authorised orders from this supplier with quantity still to come. ${isPhone ? 'Tap a line' : 'Click Add'} to receive it.`} bodyClassName="p-3">
            {isPhone ? (
              <Cards items={available} getKey={(p) => p.po_line} empty="No authorised order lines are pending for this supplier."
                onOpen={(p) => { addPoLine(p); setOpenLine(form.lines.length) }}
                render={(p) => (
                  <span className="flex min-w-0 flex-col gap-0.5 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">{p.item_code}</span>
                      <span className="flex shrink-0 items-center gap-1 text-label-sm text-primary-base"><RiAddLine className="size-4" aria-hidden />Add</span>
                    </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600">{p.item_name}</span>
                    <CardFigures items={[
                      ['Still to come', `${qty(p.balance_qty)} ${p.uom ?? ''}`],
                      ['Net rate', `₹${money(p.net_rate)}`],
                      ['Expected', p.eta ? date(p.eta) : '–'],
                    ]} />
                    <span className="text-paragraph-xs text-text-sub-600">Order {p.order_number} · {date(p.order_date)}</span>
                  </span>
                )} />
            ) : (
            <Table dense>
              <thead><tr><Th>Order</Th><Th>Date</Th><Th>Item</Th><Th align="right">Ordered</Th><Th align="right">Balance</Th><Th>Unit</Th><Th align="right">Net rate</Th><Th>ETA</Th><Th /></tr></thead>
              <tbody>
                {available.map((p) => (
                  <Tr key={p.po_line}>
                    <Td strong>{p.order_number}</Td><Td>{date(p.order_date)}</Td>
                    <Td><span className="font-medium">{p.item_code}</span> <span className="text-text-sub-600">{p.item_name}</span></Td>
                    <Td align="right">{qty(p.ordered_qty)}</Td><Td align="right" strong>{qty(p.balance_qty)}</Td><Td muted>{p.uom}</Td>
                    <Td align="right">{money(p.net_rate)}</Td><Td muted>{date(p.eta)}</Td>
                    <Td><Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => addPoLine(p)}>Add</Button></Td>
                  </Tr>
                ))}
                {!pending.isLoading && available.length === 0 && <EmptyRow colSpan={9} icon={RiFileList3Line}>No authorised order lines are pending for this supplier.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </Card>
        )}

        <Card title="Received items" icon={RiInboxArchiveLine} bodyClassName="p-3">
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {isPhone ? (
            <div>
              <Cards items={form.lines.map((l, i) => ({ l, i }))} getKey={({ l, i }) => l.id ?? `n${l.po_line}-${i}`}
                empty={form.party ? 'Tap a pending order line above to add it.' : 'Pick the supplier (or a gate entry) first.'}
                onOpen={editable ? ({ i }) => setOpenLine(i) : undefined}
                render={({ l }) => {
                  const accepted = Number(l.received_qty || 0) - Number(l.rejected_qty || 0)
                  return (
                    <span className="flex min-w-0 flex-col gap-0.5 text-left">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                        <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(accepted * Number(l.rate || 0))}</span>
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                      <CardFigures items={[
                        ['Received', `${qty(l.received_qty)} ${l.uom ?? ''}`],
                        ['Rejected', <span key="v" className={Number(l.rejected_qty) ? 'text-warning-base' : ''}>{qty(l.rejected_qty || 0)}</span>],
                        ['Store', `${locations.data?.results.find((x) => x.id === l.location)?.code ?? l.location_code ?? '–'}${l.rack ? ` / ${l.rack}` : ''}`],
                      ]} />
                      <span className="text-paragraph-xs text-text-sub-600">Order {l.po_number}{!isNew && status !== 'D' ? ` · billed ${qty(l.billed_qty)}` : ''}</span>
                    </span>
                  )
                }} />
              {form.lines.length > 0 && <SheetTotal label="Total value" value={`₹${money(totalValue)}`} />}
              <MrnLineSheet line={openLine != null ? form.lines[openLine] : undefined} locations={locations.data?.results ?? []}
                onChange={(patch) => openLine != null && setLine(openLine, patch)} onClose={() => setOpenLine(null)}
                onRemove={() => { if (openLine != null) set({ lines: form.lines.filter((_, j) => j !== openLine) }); setOpenLine(null) }} />
            </div>
          ) : (
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th><Th>{returnable ? 'Order / issue' : 'Order'}</Th><Th className="min-w-[220px]">Item</Th><Th align="right">Challan qty</Th>
              <Th align="right">Received</Th><Th align="right">Rejected</Th>
              <Th align="right">Accepted</Th><Th>Unit</Th><Th align="right">Rate</Th><Th align="right" title="Free-supply lines: what the material is worth, for stock value">Assessable rate</Th>
              <Th align="right">Value</Th><Th>Location</Th><Th>Rack</Th>
              {!isNew && status !== 'D' && <Th align="right">Billed</Th>}{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const accepted = Number(l.received_qty || 0) - Number(l.rejected_qty || 0)
                return (
                  <Tr key={l.id ?? `n${l.po_line}-${i}`}>
                    <Td muted>{i + 1}</Td>
                    <Td className="whitespace-nowrap">{editable && returnable
                      ? <Select size="xsmall" className="w-36" aria-label={`Job order for line ${i + 1}`} placeholder="No order" value={l.po_line ?? ''}
                          onChange={(v) => { const po = (pending.data ?? []).find((x) => x.po_line === Number(v)); setLine(i, { po_line: po ? po.po_line : null, po_number: po?.order_number ?? '', po_date: po?.order_date ?? null, rate: po ? po.net_rate : l.rate }) }}
                          options={(pending.data ?? []).filter((x) => x.item === l.item).map((x) => ({ value: x.po_line, label: `${x.order_number} @ ${money(x.net_rate)}` }))} />
                      : <>{l.po_number}<div className="text-paragraph-xs text-text-sub-600">{date(l.po_date)}</div></>}
                      {l.issue_number && <div className="text-paragraph-xs text-text-sub-600">Back on {l.issue_number} · {date(l.issue_date)}</div>}</Td>
                    <Td><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></Td>
                    <Td align="right" muted className="tabular-nums">{l.challan_qty != null ? qty(l.challan_qty) : ''}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-24" type="number" step="any" aria-label={`Received quantity for line ${i + 1}`} value={l.received_qty} onChange={(v) => setLine(i, { received_qty: v })} /> : qty(l.received_qty)}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-20" type="number" step="any" aria-label={`Rejected quantity for line ${i + 1}`} value={l.rejected_qty} onChange={(v) => setLine(i, { rejected_qty: v })} /> : Number(l.rejected_qty) ? qty(l.rejected_qty) : ''}</Td>
                    <Td align="right" strong className="tabular-nums">{qty(accepted)}</Td>
                    <Td muted>{l.uom}</Td>
                    <Td align="right" className="tabular-nums">{money(l.rate)}</Td>
                    <Td align="right">{editable && !Number(l.rate || 0)
                      ? <TextInput size="xsmall" align="right" className="w-24" type="number" step="any" aria-label={`Assessable rate for line ${i + 1}`} value={l.assessable_rate ?? ''} onChange={(v) => setLine(i, { assessable_rate: v })} />
                      : Number(l.assessable_rate || 0) ? money(l.assessable_rate) : ''}</Td>
                    <Td align="right" className="tabular-nums">{money(accepted * lineRate(l))}</Td>
                    <Td>{editable ? <Select size="xsmall" className="w-24" aria-label={`Location for line ${i + 1}`} value={l.location ?? ''} onChange={(v) => setLine(i, { location: Number(v) })}
                      options={(locations.data?.results ?? []).map((loc) => ({ value: loc.id, label: loc.code }))} /> : l.location_code}</Td>
                    <Td>{editable ? <TextInput size="xsmall" className="w-20" aria-label={`Rack for line ${i + 1}`} value={l.rack} onChange={(v) => setLine(i, { rack: v })} /> : l.rack}</Td>
                    {!isNew && status !== 'D' && <Td align="right">{qty(l.billed_qty)}</Td>}
                    {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                  </Tr>
                )
              })}
              {form.lines.length === 0 && <EmptyRow colSpan={15} icon={RiInboxArchiveLine}>{form.party ? (returnable ? 'Add lines from the goods out with this supplier above.' : 'Add lines from the pending order lines above.') : 'Pick the supplier (or a gate entry) first.'}</EmptyRow>}
            </tbody>
            {form.lines.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={10} align="right" className="font-normal text-text-sub-600">Total value</Tf>
                <Tf align="right" className="tabular-nums">{money(totalValue)}</Tf>
                <Tf colSpan={4} />
              </tr></tfoot>
            )}
          </Table>
          )}
        </Card>
        {facts.length > 0 && <Card title="Authorisation" icon={RiTimeLine}><Facts items={facts} /></Card>}
      </div>
      {cancelling && <ReasonDialog title="Cancel this receipt?" busy={action.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
  )
}

/** One received item on a phone: how many came, how many were rejected, and where it is stored. Accepted = received − rejected. */
function MrnLineSheet({ line: l, locations, onChange, onClose, onRemove }: {
  line?: MaterialReceiptLine; locations: Location[]; onChange: (patch: Partial<MaterialReceiptLine>) => void; onClose: () => void; onRemove: () => void
}) {
  const accepted = l ? Number(l.received_qty || 0) - Number(l.rejected_qty || 0) : 0
  return (
    <Sheet open={Boolean(l)} onClose={onClose} icon={RiInboxArchiveLine} title={l?.item_code ?? ''}
      footer={l && (
        <>
          <Button tone="danger" icon={RiDeleteBinLine} onClick={onRemove}>Remove</Button>
          <Button tone="primary" onClick={onClose}>Done</Button>
        </>
      )}>
      {l && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{l.item_name}<br />Order {l.po_number}{l.po_qty ? `, ordered ${qty(l.po_qty)} ${l.uom ?? ''}` : ''}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label={l.uom ? `Received (${l.uom})` : 'Received'}>
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.received_qty} onChange={(v) => onChange({ received_qty: v })} />
            </Field>
            <Field label="Rejected">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rejected_qty} onChange={(v) => onChange({ rejected_qty: v })} />
            </Field>
            <Field label="Store">
              <Select value={l.location ?? ''} placeholder="Select" onChange={(v) => onChange({ location: Number(v) })}
                options={locations.map((loc) => ({ value: loc.id, label: `${loc.code} - ${loc.name}` }))} />
            </Field>
            <Field label="Rack"><TextInput size="medium" value={l.rack} onChange={(v) => onChange({ rack: v })} /></Field>
          </div>
          <Field label="Remarks"><TextInput size="medium" value={l.remarks ?? ''} onChange={(v) => onChange({ remarks: v })} /></Field>
          {accepted < 0 && <p className="m-0 text-paragraph-md text-error-base">More rejected than received. Check the count.</p>}
          <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 rounded-2xl bg-bg-white-0 p-4 text-paragraph-md ring-1 ring-inset ring-stroke-soft-200">
            <dt className="text-text-sub-600">Accepted (goes into stock)</dt>
            <dd className="m-0 text-right tabular-nums">{qty(accepted)} {l.uom}</dd>
            <dt className="text-text-sub-600">Rate</dt>
            <dd className="m-0 text-right tabular-nums">₹{money(l.rate)}</dd>
            <dt className="text-label-md text-text-strong-950">Value</dt>
            <dd className="m-0 text-right text-label-md tabular-nums text-text-strong-950">₹{money(accepted * Number(l.rate || 0))}</dd>
          </dl>
        </div>
      )}
    </Sheet>
  )
}
