import {
  RiAddLine, RiArrowLeftLine, RiCheckLine, RiCloseCircleLine, RiDeleteBinLine, RiPrinterLine, RiSaveLine, RiSearchLine, RiTruckLine,
  RiPencilLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { NumberSeries, Party } from '../api/types'
import { useSession } from '../auth/session'
import { DocThroughField } from '../components/DocThrough'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../components/DataGrid'
import { Lookup } from '../components/Lookup'
import { ProcessChain } from '../components/ProcessChain'
import {
  Button, ButtonLink, Card, ErrorBanner, Field, fieldError, FormGrid, HintText, IconButton, Loading, Notice, PageHeader, ReasonDialog,
  Select, StatusBadge, Table, Td, TextInput, Th,
} from '../components/ui'
import { UnitTag } from '../components/UnitTag'
import { date, dateTime, money, qty, today } from '../format'
import { defaultSeriesId, SeriesSelect, useDocSeries } from '../series'

/** NRGP challan (CMC S5050, series NG): the customer's own goods going back without a bill, mostly empty bins and
 *  rework / rejected parts. Each line knocks a quantity off one of their job work challans. */

const STATUS = [{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]
const REASONS = [
  { value: 'BIN', label: 'Empty bins return' }, { value: 'RWK', label: 'Re-work return' }, { value: 'REJ', label: 'Rejection return' },
  { value: 'ASIS', label: 'As-is return' }, { value: 'OTH', label: 'Other' },
]
const BASE = '/gate/nrgp'
const PATH = '/sales/nrgp'

interface NrgpLine {
  /** Empty only on lines loaded from CMC whose receipt is older than the app's data; they keep the challan no. below. */
  receipt_line: number | null; receipt?: number | null; receipt_number: string; receipt_date: string | null; challan_no: string; location_code: string
  source_challan_no?: string; source_challan_date?: string | null
  item?: number; item_code: string; item_name: string; uom: string; hsn_code?: string; qty: string; rate: string; value?: string; balance?: string; receipt_rate?: string | null
  /** GST % shown for this part: its HSN rate on the challan date unless changed here (CMC takes it per line). */
  gst_rate?: string | null; cgst_amount?: string; sgst_amount?: string; igst_amount?: string
}
interface Nrgp {
  id: number; series: number | null; number: string; date: string; party: number | null; party_code: string; party_name: string
  party_gstin: string; consignee: number | null; invoice: number | null; invoice_number: string; reason: string; reason_display: string
  vehicle_no: string; driver_name: string; packages: number; removal_at: string | null; vendor_code?: string; created_at?: string; doc_through?: string; packing_note?: string; gross_weight_kg?: string; gst_rate: string; value: string
  cgst_amount: string; sgst_amount: string; igst_amount: string; total_with_tax: string; remarks: string; status: string
  status_display: string; cancel_reason: string; total_qty: string; eway_bill_limit: number; lines: NrgpLine[]
}
interface Pending {
  receipt_line: number; receipt: number; receipt_number: string; receipt_date: string; challan_no: string; item: number
  item_code: string; item_name: string; uom: string; hsn_code?: string; location_code: string; received_qty: string; balance: string; rate: string
  gst_rate?: string
}
interface PartyDetail {
  id: number; code: string; name: string; gstin: string; state: number | null; address1: string; address2: string; city: string; pincode: string
  addresses?: { id: number; name: string; address1: string; city: string; gstin: string }[]
}

const num = (v: string | number | null | undefined) => Number(v || 0)
const round2 = (v: number) => Math.round(v * 100) / 100
/** A line's GST, as CMC works it: CGST and SGST each at half the rate, or IGST at the rate, rounded per line. */
const lineTax = (value: number, rate: number, inter: boolean) => (inter ? round2((value * rate) / 100) : 2 * round2((value * rate) / 200))
/** Lines' tax added up per rate, for the totals and the print: [[rate, value, tax]]. */
function taxByRate(lines: { value: number; rate: number }[], inter: boolean): [number, number, number][] {
  const out = new Map<number, [number, number, number]>()
  for (const l of lines) {
    const row = out.get(l.rate) ?? [l.rate, 0, 0]
    row[1] = round2(row[1] + l.value)
    row[2] = round2(row[2] + lineTax(l.value, l.rate, inter))
    out.set(l.rate, row)
  }
  return [...out.values()].sort((a, b) => a[0] - b[0])
}
/** A rate as CMC keeps it on an NRGP: up to 5 decimals (29 bins worth Rs 1.00 are 0.03448 each). */
const rate5 = (v: string | number | null | undefined) => Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 5 })
/** Line values as the server works them (recalculate_nrgp): the lines of one part at one GST rate are added up and
 *  rounded once, then split back over the lines by their share, the last line taking what is left. */
function partValues(lines: { item?: number; qty: string; rate: string; gst_rate?: string | null }[], fallbackGst: string | undefined) {
  const exact = lines.map((l) => num(l.qty) * num(l.rate))
  const key = (l: (typeof lines)[number]) => `${l.item ?? ''}|${num(l.gst_rate ?? fallbackGst)}`
  const groups = new Map<string, number[]>()
  lines.forEach((l, i) => groups.set(key(l), [...(groups.get(key(l)) ?? []), i]))
  const values = new Array<number>(lines.length).fill(0)
  const parts: { value: number; rate: number }[] = []
  for (const idx of groups.values()) {
    const total = round2(idx.reduce((t, i) => t + exact[i], 0))
    const weight = idx.reduce((t, i) => t + exact[i], 0)
    let left = total
    idx.forEach((i, n) => {
      const v = n === idx.length - 1 ? round2(left) : round2(weight ? (total * exact[i]) / weight : 0)
      values[i] = v
      left -= v
    })
    parts.push({ value: total, rate: num(lines[idx[0]].gst_rate ?? fallbackGst) })
  }
  return { values, parts }
}
const challanOf = (l: NrgpLine) => l.challan_no || l.receipt_number || l.source_challan_no || ''

// ---------------------------------------------------------------- list

const COLUMNS: GridColumn<Nrgp>[] = [
  { key: 'number', label: 'Number', width: 140, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="text-text-sub-600">{date(r.date)}</span> },
  { key: 'party', label: 'Customer', width: 240, filter: 'text', text: (r) => r.party_name, cell: (r) => r.party_name },
  { key: 'reason', label: 'Reason', width: 170, filter: { options: REASONS }, text: (r) => r.reason_display, cell: (r) => r.reason_display },
  { key: 'invoice', label: 'With bill', width: 140, filter: 'text', text: (r) => r.invoice_number,
    cell: (r) => (r.invoice ? <Link to={`/sales/invoices/${r.invoice}`} onClick={(e) => e.stopPropagation()} className="text-primary-base hover:underline">{r.invoice_number}</Link> : <span className="text-text-soft-400">—</span>) },
  { key: 'vehicle_no', label: 'Vehicle', width: 120, filter: 'text', text: (r) => r.vehicle_no, cell: (r) => r.vehicle_no },
  { key: 'qty', label: 'Quantity', width: 100, align: 'right', filter: 'number', text: (r) => r.total_qty, cell: (r) => qty(r.total_qty) },
  { key: 'value', label: 'Value (₹)', width: 120, align: 'right', filter: 'number', text: (r) => r.value, cell: (r) => money(r.value) },
  { key: 'status', label: 'Status', width: 110, filter: { options: STATUS }, text: (r) => r.status_display,
    cell: (r) => <StatusBadge status={r.status} label={r.status_display.toLowerCase()} /> },
]

export function NrgpList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(COLUMNS, { status: '' })
  const { f, page, size } = grid
  const fetchPage = (p: number, n: number) => api<Page<Nrgp>>(`${BASE}/${qs({ ...grid.params, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({ queryKey: [BASE, grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  const actions: GridAction[] = can('gate.add_nrgpchallan')
    ? [{ label: 'New NRGP', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate(`${PATH}/new`) }] : []
  const status = f.applied.status
  return (
    <div>
      <PageHeader title="NRGP challan" code="S5050" icon={RiTruckLine}
        description="Non-returnable gate pass: the customer's empty bins and rework or rejected parts going back against their challans." />
      <DataGrid listKey="nrgp" title="NRGP challan" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`${PATH}/${r.id}`)} actions={actions} noun="challans" onRefresh={() => void list.refetch()}
        summary={status ? <b className="font-medium text-text-strong-950">{STATUS.find((x) => x.value === status)?.label}</b> : 'Every status'}
        empty="No NRGP challans match. Clear a filter."
        toolbar={<Select aria-label="Status" className="w-40" value={f.draft.status} placeholder="Any status" onChange={(v) => f.apply({ status: v })} options={STATUS} />} />
    </div>
  )
}

// ---------------------------------------------------------------- editor

const blank = (): Partial<Nrgp> => ({
  date: today(), reason: 'BIN', vehicle_no: '', driver_name: '', packages: 0, removal_at: null, gst_rate: '18', remarks: '',
  party: null, consignee: null, invoice: null, lines: [],
})

export function NrgpEditor() {
  const { id } = useParams()
  const [search] = useSearchParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can, company } = useSession()
  // A new challan starts with the company's usual reason (Settings), e.g. rejection returns at High Tech.
  const [form, setForm] = useState<Partial<Nrgp>>(() => ({ ...blank(), reason: company?.nrgp_default_reason || 'BIN' }))
  const [picking, setPicking] = useState(false)
  // A line's rate is the receipt's and locked; Edit opens it for that line (the challan paper may differ).
  const [rateOpen, setRateOpen] = useState<Set<number>>(() => new Set())
  const [filter, setFilter] = useState('')
  const [cancelling, setCancelling] = useState(false)

  const series = useQuery({ queryKey: ['/number-series', 'NG'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=NG&is_active=true') })
  const doc = useQuery({ queryKey: [BASE, id], queryFn: () => api<Nrgp>(`${BASE}/${id}/`), enabled: !isNew })
  useEffect(() => { if (doc.data) setForm({ ...doc.data }) }, [doc.data])

  // From a bill: "Make NRGP" on a job work invoice opens this with ?invoice=ID — same customer, truck and consignee.
  const fromInvoice = isNew ? search.get('invoice') : null
  const invoice = useQuery({
    queryKey: ['/sales/invoices', fromInvoice], enabled: Boolean(fromInvoice),
    queryFn: () => api<{ id: number; number: string; party: number; vehicle_no: string; driver_name: string; ship_to: number | null; packages: number }>(`/sales/invoices/${fromInvoice}/`),
  })
  useEffect(() => {
    const inv = invoice.data
    if (inv) setForm((f) => ({ ...f, party: inv.party, invoice: inv.id, invoice_number: inv.number, vehicle_no: inv.vehicle_no, driver_name: inv.driver_name, consignee: inv.ship_to }))
  }, [invoice.data])

  const status = isNew ? 'D' : doc.data?.status ?? 'D'
  const editable = status === 'D' && can(isNew ? 'gate.add_nrgpchallan' : 'gate.change_nrgpchallan')
  const set = (patch: Partial<Nrgp>) => setForm((f) => ({ ...f, ...patch }))
  const lines = form.lines ?? []
  const setLine = (i: number, patch: Partial<NrgpLine>) => set({ lines: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  const party = useQuery({ queryKey: ['/masters/parties', form.party], queryFn: () => api<PartyDetail>(`/masters/parties/${form.party}/`), enabled: Boolean(form.party) })
  const pending = useQuery({
    queryKey: [BASE, 'pending', form.party, isNew ? null : id, form.date],
    queryFn: () => api<Pending[]>(`${BASE}/pending-lines/${qs({ party: form.party ?? undefined, exclude: isNew ? undefined : id, date: form.date })}`),
    enabled: Boolean(form.party) && editable,
  })
  const invoices = useQuery({
    queryKey: ['/sales/invoices', 'nrgp-pick', form.party],
    queryFn: () => api<Page<{ id: number; number: string; date: string }>>(`/sales/invoices/${qs({ party: form.party ?? undefined, job_work: 'true', status: 'P', page_size: 20, ordering: '-date' })}`),
    enabled: Boolean(form.party) && editable,
  })

  const done = (d: Nrgp) => { queryClient.invalidateQueries({ queryKey: [BASE] }); queryClient.setQueryData([BASE, String(d.id)], d); setForm({ ...d }) }
  const save = useMutation({
    mutationFn: (body: unknown) => api<Nrgp>(isNew ? `${BASE}/` : `${BASE}/${id}/`, { method: isNew ? 'POST' : 'PATCH', json: body }),
    onSuccess: (d) => { done(d); if (isNew) navigate(`${PATH}/${d.id}`, { replace: true }) },
  })
  const act = useMutation({
    mutationFn: ({ action, body }: { action: string; body?: unknown }) => api<Nrgp>(`${BASE}/${id}/${action}/`, { method: 'POST', json: body ?? {} }),
    onSuccess: done,
  })
  const remove = useMutation({
    mutationFn: () => api(`${BASE}/${id}/`, { method: 'DELETE' }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: [BASE] }); navigate(PATH) },
  })
  const err = (name: string) => fieldError(save.error, name)
  const seriesId = form.series ?? defaultSeriesId(series.data, form.date) ?? null
  // A second NRGP series (CMC NJ: rejected goods going back) is picked here; with one series it is just shown.
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (sid) => setForm((f) => ({ ...f, series: sid })))

  // Live totals: value at the challan rate, GST shown (not charged) per line at its own rate — CGST + SGST in our
  // state, IGST outside it.
  const lineValues = useMemo(() => partValues(lines, form.gst_rate).values, [lines, form.gst_rate])
  const totals = useMemo(() => {
    const inter = Boolean(party.data?.state && company?.state && party.data.state !== company.state)
    const { parts } = partValues(lines, form.gst_rate)
    const rates = taxByRate(parts, inter)
    const value = round2(parts.reduce((t, l) => t + l.value, 0))
    const tax = round2(rates.reduce((t, r) => t + r[2], 0))
    return { qty: lines.reduce((t, l) => t + num(l.qty), 0), value, tax, inter, rates }
  }, [lines, form.gst_rate, party.data, company])

  const chosen = new Set(lines.map((l) => l.receipt_line))
  const pickable = (pending.data ?? []).filter((p) => !chosen.has(p.receipt_line)
    && (!filter || `${p.item_code} ${p.item_name} ${p.receipt_number} ${p.challan_no}`.toLowerCase().includes(filter.toLowerCase())))
  const balanceOf = (rl: number) => pending.data?.find((p) => p.receipt_line === rl)?.balance
  const add = (p: Pending) => set({
    lines: [...lines, { receipt_line: p.receipt_line, receipt: p.receipt, receipt_number: p.receipt_number, receipt_date: p.receipt_date,
      challan_no: p.challan_no, location_code: p.location_code, item: p.item, item_code: p.item_code, item_name: p.item_name, uom: p.uom, hsn_code: p.hsn_code,
      qty: p.balance, rate: p.rate, receipt_rate: p.rate, gst_rate: p.gst_rate ?? null }],
  })

  if (!isNew && doc.isLoading) return <Loading />
  const body = () => ({
    series: seriesId, date: form.date, party: form.party, consignee: form.consignee || null, invoice: form.invoice || null, reason: form.reason,
    vehicle_no: form.vehicle_no, driver_name: form.driver_name, packages: form.packages || 0, removal_at: form.removal_at || null,
    doc_through: form.doc_through ?? '', packing_note: form.packing_note ?? '', gross_weight_kg: form.gross_weight_kg || '0', gst_rate: form.gst_rate || '0', remarks: form.remarks,
    lines: lines.map((l) => ({ receipt_line: l.receipt_line, qty: l.qty || '0', rate: l.rate || '0', gst_rate: l.gst_rate === '' || l.gst_rate == null ? null : l.gst_rate })),
  })
  const error = save.error ?? act.error ?? remove.error ?? doc.error

  return (
    <div>
      <div className="no-print">
        <PageHeader title={isNew ? 'New NRGP challan' : `NRGP challan ${form.number ?? ''}`} code="S5050" icon={RiTruckLine}
          badge={!isNew && <StatusBadge status={status} label={(form.status_display ?? '').toLowerCase()} />}>
          <ButtonLink icon={RiArrowLeftLine} to={PATH}>List</ButtonLink>
          {status !== 'D' && <Button icon={RiPrinterLine} onClick={() => window.print()}>Print</Button>}
          {editable && <Button icon={RiSaveLine} tone={isNew ? 'primary' : 'neutral'} disabled={save.isPending} onClick={() => save.mutate(body())}>Save</Button>}
          {!isNew && status === 'D' && can('gate.post_nrgpchallan') && (
            <Button tone="primary" icon={RiCheckLine} disabled={act.isPending || save.isPending}
              onClick={async () => { await save.mutateAsync(body()); act.mutate({ action: 'post' }) }}>Post</Button>
          )}
          {!isNew && status === 'D' && can('gate.delete_nrgpchallan') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => confirm('Delete this draft?') && remove.mutate()}>Delete</Button>}
          {status === 'P' && can('gate.cancel_nrgpchallan') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel</Button>}
        </PageHeader>
        {!isNew && form.id && <ProcessChain kind="nrgp" id={form.id} className="mb-4" />}
        <ErrorBanner error={error} />
        {status === 'X' && <Notice tone="error">Cancelled: {form.cancel_reason}. The goods are back on the customer's pending challans.</Notice>}
        {status === 'P' && <Notice tone="success">Posted. These quantities are off the customer's pending challans and out of stock.</Notice>}

        <Card title="Challan">
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Customer" required error={err('party')}>
              <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`}
                onChange={(pid) => set({ party: pid, consignee: null, invoice: null, lines: [] })} disabled={!editable || (!isNew && Boolean(form.party))} />
            </Field>
            <Field label="Series" error={err('series')}>
              <SeriesSelect list={seriesList} value={seriesId} disabled={status !== 'D' || !editable} onChange={(sid) => set({ series: sid })} aria-label="Series" />
            </Field>
            <Field label="Date" required error={err('date')}><TextInput type="date" value={form.date ?? ''} onChange={(v) => set({ date: v })} /></Field>
            <Field label="Goes with bill" hint="The job work bill on the same truck" error={err('invoice')}>
              <Select value={form.invoice ? String(form.invoice) : ''} placeholder="Not with a bill"
                onChange={(v) => set({ invoice: v ? Number(v) : null })}
                options={[
                  ...(form.invoice && !(invoices.data?.results ?? []).some((i) => i.id === form.invoice) ? [{ value: String(form.invoice), label: form.invoice_number || `#${form.invoice}` }] : []),
                  ...(invoices.data?.results ?? []).map((i) => ({ value: String(i.id), label: `${i.number} · ${date(i.date)}` })),
                ]} />
            </Field>
            <Field label="Consignee" error={err('consignee')}>
              <Select value={form.consignee ? String(form.consignee) : ''} placeholder="Same as customer" onChange={(v) => set({ consignee: v ? Number(v) : null })}
                options={(party.data?.addresses ?? []).map((a) => ({ value: String(a.id), label: `${a.name} · ${a.city}` }))} />
            </Field>
            <Field label="Reason" required>
              <Select value={form.reason ?? 'BIN'} onChange={(v) => set({ reason: v })} options={REASONS} />
            </Field>
            <Field label="Vehicle no."><TextInput value={form.vehicle_no ?? ''} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} maxLength={15} /></Field>
            <Field label="Driver"><TextInput value={form.driver_name ?? ''} onChange={(v) => set({ driver_name: v })} maxLength={60} /></Field>
            <Field label="Packages"><TextInput inputMode="numeric" value={String(form.packages ?? 0)} onChange={(v) => set({ packages: Number(v.replace(/\D/g, '')) || 0 })} /></Field>
            <Field label="Packing" hint="Printed with the packages, e.g. 13 BIN" error={err('packing_note')}>
              <TextInput value={form.packing_note ?? ''} maxLength={40} onChange={(v) => set({ packing_note: v })} />
            </Field>
            <Field label="Gross weight (kg)" error={err('gross_weight_kg')}>
              <TextInput inputMode="decimal" value={form.gross_weight_kg && Number(form.gross_weight_kg) ? form.gross_weight_kg : ''} placeholder="0"
                onChange={(v) => set({ gross_weight_kg: v.replace(/[^\d.]/g, '') })} />
            </Field>
            <DocThroughField base={BASE} isNew={isNew} kind="NRGP" value={form.doc_through} error={err('doc_through')}
              onChange={(v) => set({ doc_through: v })} />
            <Field label="Removal" hint="Empty: the time it is posted">
              <TextInput type="datetime-local" value={form.removal_at ? form.removal_at.slice(0, 16) : ''} onChange={(v) => set({ removal_at: v || null })} />
            </Field>
            <Field label="GST % if the item has none" hint="Each line takes its item's HSN rate; shown, not charged"><TextInput inputMode="decimal" value={form.gst_rate ?? '18'} onChange={(v) => set({ gst_rate: v })} /></Field>
            <Field label="Remarks" wide><TextInput value={form.remarks ?? ''} onChange={(v) => set({ remarks: v })} maxLength={300} placeholder="Re-work material processing and return" /></Field>
          </FormGrid>
        </Card>

        <Card title="Lines going back" className="mt-4" flush
          description={form.party ? 'Each line knocks its quantity off the customer challan it came in on.' : 'Choose the customer first.'}
          actions={editable && form.party && <Button icon={RiAddLine} onClick={() => setPicking((v) => !v)}>{picking ? 'Done picking' : 'Pick pending lines'}</Button>}>
          <div className="p-2">
            {err('lines') && <Notice tone="error" className="m-2">{err('lines')}</Notice>}
            <Table dense>
              <thead><tr><Th>Item</Th><Th>Against challan</Th><Th>Store</Th><Th align="right">Pending</Th><Th align="right">Send</Th><Th align="right">Rate</Th><Th align="right">Value</Th><Th align="right">GST %</Th><Th /></tr></thead>
              <tbody>
                {lines.length === 0 && <tr><Td colSpan={9} className="py-6 text-center text-text-soft-400">No lines yet. Pick from the customer's pending challans.</Td></tr>}
                {lines.map((l, i) => (
                  <tr key={l.receipt_line ?? `old${i}`}>
                    <Td><span className="font-medium text-text-strong-950">{l.item_code}</span><span className="block text-paragraph-xs text-text-sub-600">{l.item_name}{l.hsn_code ? ` · HSN ${l.hsn_code}` : ''}</span></Td>
                    <Td>{l.receipt
                      ? <><Link to={`/gate/receipts/${l.receipt}`} className="text-primary-base hover:underline">{l.receipt_number}</Link>
                        <span className="block text-paragraph-xs text-text-sub-600">{date(l.receipt_date)} · ch. {l.challan_no || '—'}</span></>
                      : <><span>ch. {l.source_challan_no || '—'}</span>
                        <span className="block text-paragraph-xs text-text-sub-600">{date(l.source_challan_date)} · received before this system</span></>}</Td>
                    <Td>{l.location_code}</Td>
                    <Td align="right">{editable && l.receipt_line ? qty(balanceOf(l.receipt_line)) : '—'}</Td>
                    <Td align="right">{editable
                      ? <TextInput className="w-24" align="right" inputMode="decimal" value={l.qty} onChange={(v) => setLine(i, { qty: v })} aria-label="Quantity" />
                      : `${qty(l.qty)} ${l.uom}`}</Td>
                    <Td align="right">{editable && (rateOpen.has(i) || !l.receipt_line)
                      ? <TextInput className="w-24" align="right" inputMode="decimal" value={l.rate} onChange={(v) => setLine(i, { rate: v.replace(/-/g, '') })} aria-label="Rate" />
                      : <div className="flex items-center justify-end gap-1">
                          <span className="tabular-nums" aria-label={`Rate of line ${i + 1}`}>{rate5(l.rate)}</span>
                          {editable && <button type="button" className="rounded p-0.5 text-text-sub-600 hover:bg-bg-weak-50 hover:text-text-strong-950"
                            aria-label={`Edit rate of line ${i + 1}`} title="Change the rate taken from the receipt"
                            onClick={() => setRateOpen((o) => new Set(o).add(i))}><RiPencilLine size={14} /></button>}
                        </div>}
                      {l.receipt_rate != null && num(l.rate) !== num(l.receipt_rate) && (
                        <div className="text-paragraph-xs text-warning-base">Edited · receipt {rate5(l.receipt_rate)}</div>)}</Td>
                    <Td align="right">{money(lineValues[i])}</Td>
                    <Td align="right">{editable
                      ? <TextInput className="w-16" align="right" inputMode="decimal" value={l.gst_rate ?? ''} placeholder={form.gst_rate}
                          onChange={(v) => setLine(i, { gst_rate: v })} aria-label="GST rate" />
                      : `${num(l.gst_rate)}%`}</Td>
                    <Td>{editable && <IconButton icon={RiDeleteBinLine} label="Remove line" onClick={() => set({ lines: lines.filter((_, j) => j !== i) })} />}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
          {picking && editable && (
            <div className="border-t border-stroke-soft-200 p-3">
              <div className="mb-2 flex items-center gap-2">
                <span className="text-label-sm text-text-strong-950">Pending challan lines</span>
                <span className="text-paragraph-xs text-text-sub-600">oldest first · {pending.data?.length ?? 0} with goods still here</span>
                <div className="ml-auto w-64"><TextInput icon={RiSearchLine} value={filter} onChange={setFilter} placeholder="MV BINS" aria-label="Filter pending lines" /></div>
              </div>
              {pending.isLoading ? <Loading /> : (
                <div className="max-h-80 overflow-auto">
                  <Table dense>
                    <thead><tr><Th>Item</Th><Th>Challan</Th><Th>Store</Th><Th align="right">Received</Th><Th align="right">Pending</Th><Th align="right">Rate</Th><Th /></tr></thead>
                    <tbody>
                      {pickable.length === 0 && <tr><Td colSpan={7} className="py-4 text-center text-text-soft-400">Nothing pending{filter ? ' matches' : ''}.</Td></tr>}
                      {pickable.slice(0, 200).map((p) => (
                        <tr key={p.receipt_line}>
                          <Td><span className="font-medium">{p.item_code}</span><span className="block text-paragraph-xs text-text-sub-600">{p.item_name}</span></Td>
                          <Td>{p.receipt_number}<span className="block text-paragraph-xs text-text-sub-600">{date(p.receipt_date)} · ch. {p.challan_no || '—'}</span></Td>
                          <Td>{p.location_code}</Td>
                          <Td align="right">{qty(p.received_qty)}</Td>
                          <Td align="right" className="font-medium">{qty(p.balance)} {p.uom}</Td>
                          <Td align="right">{rate5(p.rate)}</Td>
                          <Td align="right"><Button icon={RiAddLine} onClick={() => add(p)}>Add</Button></Td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              )}
            </div>
          )}
        </Card>

        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Quantity" value={qty(totals.qty)} />
          <Stat label="Value of goods" value={`₹${money(totals.value)}`} />
          <Stat label="GST shown, not charged" value={`₹${money(totals.tax)}`}
            sub={totals.rates.length === 0 ? (totals.inter ? 'IGST' : 'CGST + SGST')
              : totals.rates.map(([r]) => (totals.inter ? `IGST ${r}%` : `CGST ${r / 2}% + SGST ${r / 2}%`)).join(' · ')} />
          <Stat label="E-way bill" warn={totals.value + totals.tax >= (form.eway_bill_limit ?? 50000)}
            value={totals.value + totals.tax >= (form.eway_bill_limit ?? 50000) ? 'Needed' : 'Not needed'}
            sub={totals.value + totals.tax >= (form.eway_bill_limit ?? 50000) ? 'Value with tax is ₹50,000 or more' : 'Under ₹50,000'} />
        </div>
        <HintText className="mt-3">Posting takes the goods out of stock and off the customer's pending challans. Cancel it to put them back.</HintText>
      </div>

      {!isNew && status !== 'D' && doc.data && <NrgpPrint n={doc.data} party={party.data} />}
      {cancelling && <ReasonDialog title={`Cancel NRGP ${form.number}`} busy={act.isPending} onClose={() => setCancelling(false)}
        onSubmit={(reason) => act.mutate({ action: 'cancel', body: { reason } }, { onSuccess: () => setCancelling(false) })} />}
    </div>
  )
}

function Stat({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className={warn ? 'rounded-xl bg-warning-lighter px-4 py-3 text-warning-dark' : 'rounded-xl bg-bg-weak-50 px-4 py-3'}>
      <div className={warn ? 'text-paragraph-xs' : 'text-paragraph-xs text-text-sub-600'}>{label}</div>
      <div className="text-title-h6">{value}</div>
      {sub && <div className={warn ? 'text-paragraph-xs' : 'text-paragraph-xs text-text-soft-400'}>{sub}</div>}
    </div>
  )
}

/** The paper challan: only shown when printing. */
function NrgpPrint({ n, party }: { n: Nrgp; party?: PartyDetail }) {
  const { company } = useSession()
  const consignee = party?.addresses?.find((a) => a.id === n.consignee)
  // Per rate, from the lines' own stored tax (as CMC prints a challan that mixes 12% and 18% parts).
  const inter = num(n.igst_amount) > 0
  const rates = [...n.lines.reduce((m, l) => {
    const rate = num(l.gst_rate)
    const tax = num(l.cgst_amount) + num(l.sgst_amount) + num(l.igst_amount)
    m.set(rate, round2((m.get(rate) ?? 0) + tax))
    return m
  }, new Map<number, number>())].sort((a, b) => a[0] - b[0]).map(([rate, tax]) => [rate, 0, tax] as const)
  return (
    <div className="print-only text-[11pt] text-black">
      <div className="border-b border-black pb-2 text-center">
        <div className="text-[15pt] font-bold">{company?.legal_name || company?.name}</div>
        <div>{[company?.address1, company?.address2, company?.city, company?.pincode].filter(Boolean).join(', ')}</div>
        <div>GSTIN {company?.gstin}</div>
        <div className="mt-1 text-[13pt] font-bold">NON-RETURNABLE GATE PASS (NRGP) — {(n.reason_display ?? '').toUpperCase()}</div>
      </div>
      <div className="grid grid-cols-2 gap-4 border-b border-black py-2">
        <div>
          <div className="font-bold">To</div>
          <div>{n.party_name}</div>
          <div>{[party?.address1, party?.address2, party?.city, party?.pincode].filter(Boolean).join(', ')}</div>
          <div>GSTIN {n.party_gstin || '—'}</div>
          {consignee && <div className="mt-1"><b>Consignee:</b> {consignee.name}, {consignee.address1}, {consignee.city}</div>}
        </div>
        <div>
          <div><b>NRGP no.:</b> {n.number}</div>
          <div><b>Date:</b> {date(n.date)}</div>
          {n.invoice_number && <div><b>With bill:</b> {n.invoice_number}</div>}
          <div><b>Vehicle:</b> {n.vehicle_no || '—'} {n.driver_name && `· ${n.driver_name}`}</div>
          <div><b>Packages:</b> {n.packages || '—'}{n.packing_note ? ` (${n.packing_note})` : ''}{Number(n.gross_weight_kg) ? ` · ${qty(n.gross_weight_kg)} kg` : ''}</div>
          <div><b>Vendor code:</b> {n.vendor_code || '—'}</div>
          <div><b>Prepared:</b> {n.created_at ? dateTime(n.created_at) : '—'}</div>
          <div><b>Removal:</b> {n.removal_at ? dateTime(n.removal_at) : '—'}</div>
          {n.doc_through && <div><b>Doc. through:</b> {n.doc_through}</div>}
        </div>
      </div>
      <table className="mt-2 w-full border-collapse text-[10pt]">
        <thead><tr className="border-b border-black text-left">
          <th className="py-1">#</th><th>Item</th><th>HSN/SAC</th><th>Against challan</th><th className="text-right">Qty</th><th className="text-right">Rate</th><th className="text-right">Value</th><th className="text-right">GST %</th>
        </tr></thead>
        <tbody>
          {n.lines.map((l, i) => (
            <tr key={i} className="border-b border-gray-300">
              <td className="py-1">{i + 1}</td><td>{l.item_code} — {l.item_name}</td><td>{l.hsn_code}</td>
              <td>{challanOf(l)} · {date(l.receipt_date ?? l.source_challan_date)}</td>
              <td className="text-right">{qty(l.qty)} {l.uom}</td><td className="text-right">{rate5(l.rate)}</td><td className="text-right">{money(l.value)}</td>
              <td className="text-right">{num(l.gst_rate)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 ml-auto w-72 text-[10pt]">
        <div className="flex justify-between"><span>Value of goods</span><span>{money(n.value)}</span></div>
        {rates.map(([rate, , tax]) => (inter
          ? <div key={rate} className="flex justify-between"><span>IGST {rate}%</span><span>{money(tax)}</span></div>
          : <div key={rate}>
            <div className="flex justify-between"><span>CGST {rate / 2}%</span><span>{money(tax / 2)}</span></div>
            <div className="flex justify-between"><span>SGST {rate / 2}%</span><span>{money(tax / 2)}</span></div>
          </div>))}
        <div className="flex justify-between border-t border-black font-bold"><span>Total (not charged)</span><span>{money(n.total_with_tax)}</span></div>
      </div>
      {n.remarks && <div className="mt-2"><b>Remarks:</b> {n.remarks}</div>}
      <div className="mt-2 text-[9pt]">Your own goods returned. Not for sale. GST shown for value only and not charged.</div>
      <div className="mt-12 grid grid-cols-3 text-center text-[10pt]">
        <div className="border-t border-black pt-1">Received by</div><div /><div className="border-t border-black pt-1">For {company?.name}</div>
      </div>
    </div>
  )
}
