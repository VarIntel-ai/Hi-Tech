import {
  RiAddLine, RiArrowLeftLine, RiCalculatorLine, RiCloseCircleLine, RiDeleteBinLine, RiFileTextLine, RiMapPinLine, RiRoadsterLine,
  RiSaveLine, RiSearchLine, RiSendPlaneLine, RiShoppingCart2Line, RiTruckLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { EwayBillDoc, EwayBillLine, Party } from '../api/types'
import { useSession } from '../auth/session'
import { Lookup } from '../components/Lookup'
import { useStates } from '../components/MasterScreen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Facts, Field, fieldError, FilterBar, FormGrid, HintText, IconButton, Loading, Notice,
  PageHeader, Select, StatusBadge, Table, Td, TextInput, Th, Tr, useDebounced, useParamState,
} from '../components/ui'
import { date, dateTime, money } from '../format'
import { CancelDialog, MODES, VehicleDialog } from './EwayBill'

const SUB_TYPES = [
  [1, 'Supply'], [2, 'Import'], [3, 'Export'], [4, 'Job work'], [5, 'For own use'], [6, 'Job work returns'], [7, 'Sales return'],
  [8, 'Others'], [9, 'SKD/CKD/Lots'], [10, 'Line sales'], [11, 'Recipient not known'], [12, 'Exhibition or fairs'],
].map(([value, label]) => ({ value: String(value), label: String(label) }))
const DOC_TYPES = [
  { value: 'INV', label: 'Tax invoice' }, { value: 'BIL', label: 'Bill of supply' }, { value: 'BOE', label: 'Bill of entry' },
  { value: 'CHL', label: 'Delivery challan' }, { value: 'OTH', label: 'Others' },
]
const TRANSACTION_TYPES = [
  { value: '1', label: 'Regular' }, { value: '2', label: 'Bill to - ship to' }, { value: '3', label: 'Bill from - dispatch from' },
  { value: '4', label: 'Combination of 2 and 3' },
]

export function EwayBillList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // From the dashboard's "e-way bills end today" row.
  const [endsToday, setEndsToday] = useParamState('ends_today')
  const debounced = useDebounced(search, 300)
  const list = useQuery({
    queryKey: ['/gst/eway-bills', debounced, status, endsToday],
    queryFn: () => api<Page<EwayBillDoc>>(`/gst/eway-bills/${qs({ search: debounced, status, ends_today: endsToday })}`),
    placeholderData: keepPreviousData,
  })
  // E-way bills made with the e-invoice are listed in the e-invoice queue; say so when some of those end today too.
  const withEinvoice = useQuery({
    queryKey: ['/gst/einvoices', 'ends_today'],
    queryFn: () => api<Page<unknown>>('/gst/einvoices/?ends_today=1'),
    enabled: Boolean(endsToday) && can('gst.view_einvoice'),
  })
  const alsoThere = withEinvoice.data?.count ?? 0
  return (
    <div>
      <PageHeader title="E-way bills (without IRN)" code="EWB" icon={RiTruckLine}
        description="Job work invoices, delivery challans and goods sent for job work.">
        {can('gst.manage_ewaybill') && <ButtonLink tone="primary" icon={RiAddLine} to="/gst/eway-bills/new">New e-way bill</ButtonLink>}
      </PageHeader>
      <HintText className="-mt-2 mb-4">
        Invoices for goods get their e-way bill with the e-invoice (IRN). Use this screen when there is no IRN, for example a job work
        invoice: open the posted invoice and press <i>Make e-way bill</i>, and the customer's parts and values are filled in.
      </HintText>
      <ErrorBanner error={list.error} />
      {endsToday && (
        <Notice tone="warning">
          E-way bills that end today. Deliver the goods or extend them before midnight.{' '}
          {alsoThere > 0 && <>{alsoThere} more, made with the e-invoice, are in the <Link className="font-medium text-primary-base underline" to="/gst/einvoices?ends_today=1">e-invoice queue</Link>.{' '}</>}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => setEndsToday('')}>Show all</button>
        </Notice>
      )}
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" placeholder="E-way bill, document, party, vehicle" aria-label="Search" value={search} onChange={setSearch} />
          <Select aria-label="Status" className="w-44" value={status} placeholder="All" onChange={setStatus}
            options={[{ value: 'DRAFT', label: 'Draft' }, { value: 'GENERATED', label: 'Generated' }, { value: 'CANCELLED', label: 'Cancelled' }]} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>E-way bill</Th><Th>Document</Th><Th>Date</Th><Th>To</Th><Th>Type</Th><Th>Vehicle</Th><Th align="right">Value</Th><Th>Valid until</Th><Th>Status</Th></tr></thead>
            <tbody>
              {(list.data?.results ?? []).map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/gst/eway-bills/${r.id}`)}>
                  <Td strong>{r.ewb_no || '—'}</Td>
                  <Td>{r.doc_type} {r.doc_no}</Td>
                  <Td muted className="whitespace-nowrap">{date(r.doc_date)}</Td>
                  <Td>{r.to_name}</Td>
                  <Td>{r.sub_supply_type_display}</Td>
                  <Td>{r.vehicle_no}</Td>
                  <Td align="right" className="tabular-nums">{money(r.total_inv_value)}</Td>
                  <Td muted className="whitespace-nowrap">{r.status === 'GENERATED' ? dateTime(r.valid_until) : ''}</Td>
                  <Td><StatusBadge status={r.status} label={r.status_display.toLowerCase()} /></Td>
                </Tr>
              ))}
              {list.data?.results.length === 0 && <EmptyRow colSpan={9} icon={RiTruckLine}>No e-way bills yet.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
    </div>
  )
}

type Form = Partial<EwayBillDoc> & { lines: EwayBillLine[] }

const blankLine = (): EwayBillLine => ({
  item: null, product_name: '', product_desc: '', hsn_code: '', qty: '0', unit: 'NOS', taxable_value: '0',
  cgst_rate: '0', sgst_rate: '0', igst_rate: '0', cess_rate: '0',
})
const n = (v: unknown) => Number(v || 0)
const r2 = (v: number) => v.toFixed(2)

export function EwayBillEditor() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const states = useStates()
  const [form, setForm] = useState<Form>({ lines: [] })
  const [dialog, setDialog] = useState<'vehicle' | 'cancel' | null>(null)
  const [notice, setNotice] = useState('')

  const doc = useQuery({ queryKey: ['/gst/eway-bills', id], queryFn: () => api<EwayBillDoc>(`/gst/eway-bills/${id}/`), enabled: !isNew })
  const invoiceId = params.get('invoice')
  const returnId = params.get('purchase_return')
  const prefill = useQuery({
    queryKey: ['/gst/eway-bills/prefill', invoiceId, returnId],
    queryFn: () => api<Form>(`/gst/eway-bills/prefill/${qs({ invoice: invoiceId ?? '', purchase_return: returnId ?? '' })}`),
    enabled: isNew,
  })
  useEffect(() => { if (doc.data) setForm({ ...doc.data }) }, [doc.data])
  useEffect(() => { if (isNew && prefill.data) setForm({ ...prefill.data, lines: prefill.data.lines ?? [] }) }, [isNew, prefill.data])

  const status = doc.data?.status ?? 'DRAFT'
  const editable = status === 'DRAFT' && can('gst.manage_ewaybill')
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<EwayBillLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  async function pickParty(pid: number | null) {
    const p = await api<Form>(`/gst/eway-bills/prefill/${qs({ party: pid ?? '' })}`)
    set({
      party: pid, to_gstin: p.to_gstin, to_name: p.to_name, to_address: p.to_address, to_place: p.to_place,
      to_pincode: p.to_pincode, to_state: p.to_state,
    })
  }

  // Taxes from the line rates, for a challan typed in by hand. Invoices come with the invoice's own figures.
  function workOut() {
    const taxable = form.lines.reduce((s, l) => s + n(l.taxable_value), 0)
    const tax = (k: 'cgst_rate' | 'sgst_rate' | 'igst_rate' | 'cess_rate') => form.lines.reduce((s, l) => s + (n(l.taxable_value) * n(l[k])) / 100, 0)
    const [c, sg, ig, ce] = [tax('cgst_rate'), tax('sgst_rate'), tax('igst_rate'), tax('cess_rate')]
    set({
      total_value: r2(taxable), cgst_value: r2(c), sgst_value: r2(sg), igst_value: r2(ig), cess_value: r2(ce),
      total_inv_value: r2(taxable + c + sg + ig + ce + n(form.other_value)),
    })
  }
  const lineSum = form.lines.reduce((s, l) => s + n(l.taxable_value), 0)
  const parts = n(form.total_value) + n(form.cgst_value) + n(form.sgst_value) + n(form.igst_value) + n(form.cess_value) + n(form.other_value)

  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, lines: form.lines.filter((l) => l.product_name || l.hsn_code) }
      return isNew ? api<EwayBillDoc>('/gst/eway-bills/', { method: 'POST', json: body }) : api<EwayBillDoc>(`/gst/eway-bills/${id}/`, { method: 'PUT', json: body })
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(['/gst/eway-bills', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/gst/eway-bills'] })
      setNotice('Draft saved.')
      if (isNew) navigate(`/gst/eway-bills/${saved.id}`, { replace: true })
    },
  })
  const generate = useMutation({
    mutationFn: async () => {
      const saved = await save.mutateAsync()
      return api<EwayBillDoc>(`/gst/eway-bills/${saved.id}/generate/`, { method: 'POST' })
    },
    onSuccess: (done) => {
      setNotice(`E-way bill ${done.ewb_no} generated.`)
      void queryClient.invalidateQueries({ queryKey: ['/gst/eway-bills'] })
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
    },
  })
  const remove = useMutation({
    mutationFn: () => api(`/gst/eway-bills/${id}/`, { method: 'DELETE' }),
    onSuccess: () => navigate('/gst/eway-bills'),
  })

  if ((!isNew && doc.isLoading) || (isNew && prefill.isLoading)) return <Loading />
  const err = generate.error ?? save.error ?? remove.error ?? prefill.error
  const d = doc.data
  const stateOptions = (states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))
  const refresh = () => { setDialog(null); void queryClient.invalidateQueries({ queryKey: ['/gst/eway-bills'] }) }

  return (
    <div>
      <PageHeader
        title={isNew ? 'New e-way bill' : d?.ewb_no ? `E-way bill ${d.ewb_no}` : `Draft e-way bill for ${d?.doc_no}`}
        code="EWB" icon={RiTruckLine}
        description="Made directly on the e-way bill portal, without an IRN."
        badge={!isNew ? <StatusBadge status={status} label={d?.status_display.toLowerCase()} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/gst/eway-bills">List</ButtonLink>
        {d?.invoice && <ButtonLink icon={RiFileTextLine} to={`/sales/invoices/${d.invoice}`}>Invoice {d.invoice_number}</ButtonLink>}
        {!isNew && editable && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => remove.mutate()} disabled={remove.isPending}>Delete draft</Button>}
        {editable && <Button icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save draft</Button>}
        {editable && <Button tone="primary" icon={RiSendPlaneLine} onClick={() => { setNotice(''); generate.mutate() }} disabled={generate.isPending}>
          {generate.isPending ? 'Generating…' : 'Generate e-way bill'}</Button>}
        {status === 'GENERATED' && can('gst.manage_ewaybill') && <>
          <Button icon={RiRoadsterLine} onClick={() => setDialog('vehicle')}>Change vehicle</Button>
          <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setDialog('cancel')}>Cancel e-way bill</Button>
        </>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {d?.status === 'GENERATED' && (
        <Notice tone="success">E-way bill {d.ewb_no} of {dateTime(d.ewb_date)}, {d.vehicle_no || 'no vehicle yet'}, valid until {dateTime(d.valid_until)}.</Notice>
      )}
      {d?.status === 'CANCELLED' && <Notice tone="warning">Cancelled {dateTime(d.cancelled_at)}: {d.cancel_reason}</Notice>}

      <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
        <Card title="Document" icon={RiFileTextLine} description={form.invoice ? `From invoice ${form.doc_no}` : 'The document the goods move under'}>
          <FormGrid>
            <Field label="Supply type"><Select value={form.supply_type ?? 'O'} options={[{ value: 'O', label: 'Outward' }, { value: 'I', label: 'Inward' }]} onChange={(v) => set({ supply_type: v as 'O' | 'I' })} /></Field>
            <Field label="Sub type"><Select value={String(form.sub_supply_type ?? 1)} options={SUB_TYPES} onChange={(v) => set({ sub_supply_type: Number(v) })} /></Field>
            {form.sub_supply_type === 8 && (
              <Field label="Sub type description" error={fieldError(err, 'sub_supply_desc')}><TextInput value={form.sub_supply_desc} maxLength={20} onChange={(v) => set({ sub_supply_desc: v })} /></Field>
            )}
            <Field label="Document type"><Select value={form.doc_type ?? 'INV'} options={DOC_TYPES} onChange={(v) => set({ doc_type: v })} /></Field>
            <Field label="Document no." error={fieldError(err, 'doc_no')}><TextInput value={form.doc_no} maxLength={16} onChange={(v) => set({ doc_no: v })} /></Field>
            <Field label="Document date" error={fieldError(err, 'doc_date')}><TextInput type="date" value={form.doc_date} onChange={(v) => set({ doc_date: v })} /></Field>
            <Field label="Transaction type"><Select value={String(form.transaction_type ?? 1)} options={TRANSACTION_TYPES} onChange={(v) => set({ transaction_type: Number(v) })} /></Field>
          </FormGrid>
        </Card>

        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="From (dispatch)" icon={RiMapPinLine}>
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="GSTIN" error={fieldError(err, 'from_gstin')}><TextInput value={form.from_gstin} maxLength={15} onChange={(v) => set({ from_gstin: v.toUpperCase() })} /></Field>
              <Field label="Name"><TextInput value={form.from_name} maxLength={100} onChange={(v) => set({ from_name: v })} /></Field>
              <Field label="Address" wide><TextInput value={form.from_address} maxLength={120} onChange={(v) => set({ from_address: v })} /></Field>
              <Field label="Place"><TextInput value={form.from_place} maxLength={50} onChange={(v) => set({ from_place: v })} /></Field>
              <Field label="PIN code" error={fieldError(err, 'from_pincode')}><TextInput value={form.from_pincode} maxLength={6} onChange={(v) => set({ from_pincode: v })} /></Field>
              <Field label="State" error={fieldError(err, 'from_state')}><Select value={form.from_state ?? ''} options={stateOptions} onChange={(v) => set({ from_state: Number(v) })} /></Field>
            </FormGrid>
          </Card>
          <Card title="To" icon={RiMapPinLine}>
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Party" wide hint="Fills in the address below">
                <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => void pickParty(pid)} aria-label="Party" />
              </Field>
              <Field label="GSTIN" hint="URP when unregistered" error={fieldError(err, 'to_gstin')}><TextInput value={form.to_gstin} maxLength={15} onChange={(v) => set({ to_gstin: v.toUpperCase() })} /></Field>
              <Field label="Name"><TextInput value={form.to_name} maxLength={100} onChange={(v) => set({ to_name: v })} /></Field>
              <Field label="Address" wide><TextInput value={form.to_address} maxLength={120} onChange={(v) => set({ to_address: v })} /></Field>
              <Field label="Place"><TextInput value={form.to_place} maxLength={50} onChange={(v) => set({ to_place: v })} /></Field>
              <Field label="PIN code" error={fieldError(err, 'to_pincode')}><TextInput value={form.to_pincode} maxLength={6} onChange={(v) => set({ to_pincode: v })} /></Field>
              <Field label="State (bill to)" error={fieldError(err, 'to_state')}><Select value={form.to_state ?? ''} options={stateOptions} onChange={(v) => set({ to_state: Number(v) })} /></Field>
              <Field label="State (ship to)"><Select value={form.ship_to_state ?? ''} placeholder="Same" options={stateOptions} onChange={(v) => set({ ship_to_state: v ? Number(v) : null })} /></Field>
            </FormGrid>
          </Card>
        </div>

        <Card title="Goods" icon={RiShoppingCart2Line} bodyClassName="p-3"
          description={form.invoice && form.remarks ? form.remarks : 'HSN of the goods moving; at least one line must not be a 99… service code'}
          actions={editable ? <Button size="xsmall" icon={RiAddLine} onClick={() => set({ lines: [...form.lines, blankLine()] })}>Add line</Button> : undefined}>
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          <Table dense>
            <thead><tr>
              <Th>Product</Th><Th>Description</Th><Th>HSN</Th><Th align="right">Qty</Th><Th>Unit</Th><Th align="right">Taxable value</Th>
              <Th align="right">CGST %</Th><Th align="right">SGST %</Th><Th align="right">IGST %</Th><Th />
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => (
                <Tr key={i}>
                  <Td className="min-w-48"><TextInput aria-label="Product" value={l.product_name} maxLength={100} onChange={(v) => setLine(i, { product_name: v })} /></Td>
                  <Td><TextInput aria-label="Description" value={l.product_desc} maxLength={100} onChange={(v) => setLine(i, { product_desc: v })} /></Td>
                  <Td className="w-28"><TextInput aria-label="HSN" value={l.hsn_code} maxLength={8} hasError={!l.hsn_code}
                    onChange={(v) => setLine(i, { hsn_code: v.replace(/\D/g, '') })} /></Td>
                  <Td className="w-28"><TextInput aria-label="Qty" type="number" align="right" value={l.qty} onChange={(v) => setLine(i, { qty: v })} /></Td>
                  <Td className="w-20"><TextInput aria-label="Unit" value={l.unit} maxLength={3} onChange={(v) => setLine(i, { unit: v.toUpperCase() })} /></Td>
                  <Td className="w-36"><TextInput aria-label="Taxable value" type="number" align="right" value={l.taxable_value} onChange={(v) => setLine(i, { taxable_value: v })} /></Td>
                  <Td className="w-20"><TextInput aria-label="CGST %" type="number" align="right" value={l.cgst_rate} onChange={(v) => setLine(i, { cgst_rate: v })} /></Td>
                  <Td className="w-20"><TextInput aria-label="SGST %" type="number" align="right" value={l.sgst_rate} onChange={(v) => setLine(i, { sgst_rate: v })} /></Td>
                  <Td className="w-20"><TextInput aria-label="IGST %" type="number" align="right" value={l.igst_rate} onChange={(v) => setLine(i, { igst_rate: v })} /></Td>
                  <Td className="w-10">{editable && <IconButton icon={RiDeleteBinLine} label="Remove line" onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} />}</Td>
                </Tr>
              ))}
              {form.lines.length === 0 && <EmptyRow colSpan={10} icon={RiShoppingCart2Line}>No goods yet. Add a line.</EmptyRow>}
            </tbody>
          </Table>
        </Card>

        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="Values" icon={RiCalculatorLine}
            description={form.invoice ? "Taxes are the invoice's; other = job work charges and round off" : undefined}
            actions={editable ? <Button size="xsmall" icon={RiCalculatorLine} onClick={workOut}>Work out from lines</Button> : undefined}>
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Taxable value" error={fieldError(err, 'total_value')} hint={Math.abs(lineSum - n(form.total_value)) > 1 ? `Lines add up to ${money(lineSum)}` : undefined}>
                <TextInput type="number" align="right" value={form.total_value} onChange={(v) => set({ total_value: v })} /></Field>
              <Field label="Other value"><TextInput type="number" align="right" value={form.other_value} onChange={(v) => set({ other_value: v })} /></Field>
              <Field label="CGST"><TextInput type="number" align="right" value={form.cgst_value} onChange={(v) => set({ cgst_value: v })} /></Field>
              <Field label="SGST"><TextInput type="number" align="right" value={form.sgst_value} onChange={(v) => set({ sgst_value: v })} /></Field>
              <Field label="IGST"><TextInput type="number" align="right" value={form.igst_value} onChange={(v) => set({ igst_value: v })} /></Field>
              <Field label="Cess"><TextInput type="number" align="right" value={form.cess_value} onChange={(v) => set({ cess_value: v })} /></Field>
              <Field label="Total value" wide error={fieldError(err, 'total_inv_value')}
                hint={Math.abs(parts - n(form.total_inv_value)) > 1 ? `Taxable + taxes + other = ${money(parts)}` : undefined}>
                <TextInput type="number" align="right" value={form.total_inv_value} onChange={(v) => set({ total_inv_value: v })} /></Field>
            </FormGrid>
          </Card>
          <Card title="Transport (Part B)" icon={RiTruckLine}>
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Distance (km)" hint="0 = the portal works it out from the PIN codes" error={fieldError(err, 'distance_km')}>
                <TextInput type="number" min={0} max={4000} value={form.distance_km || ''} placeholder="0" onChange={(v) => set({ distance_km: Number(v) || 0 })} /></Field>
              <Field label="Mode"><Select value={form.trans_mode ?? '1'} options={MODES} onChange={(v) => set({ trans_mode: v })} /></Field>
              <Field label="Vehicle no." error={fieldError(err, 'vehicle_no')}><TextInput value={form.vehicle_no} maxLength={20} placeholder="HR55AB1234" onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
              <Field label="Transporter GSTIN / ID"><TextInput value={form.transporter_id} maxLength={15} onChange={(v) => set({ transporter_id: v.toUpperCase() })} /></Field>
              <Field label="Transporter name" wide><TextInput value={form.transporter_name} maxLength={100} onChange={(v) => set({ transporter_name: v })} /></Field>
              <Field label="LR / transport doc no." error={fieldError(err, 'trans_doc_no')}><TextInput value={form.trans_doc_no} maxLength={15} onChange={(v) => set({ trans_doc_no: v })} /></Field>
              <Field label="LR date"><TextInput type="date" value={form.trans_doc_date ?? ''} onChange={(v) => set({ trans_doc_date: v || null })} /></Field>
            </FormGrid>
          </Card>
        </div>
      </fieldset>

      {d && dialog === 'vehicle' && <VehicleDialog url={`/gst/eway-bills/${d.id}/vehicle/`} ewbNo={d.ewb_no} vehicleNo={d.vehicle_no} onClose={() => setDialog(null)} onDone={refresh} />}
      {d && dialog === 'cancel' && <CancelDialog url={`/gst/eway-bills/${d.id}/cancel/`} ewbNo={d.ewb_no} onClose={() => setDialog(null)} onDone={refresh} />}
    </div>
  )
}

/** Stand-alone e-way bills of a posted invoice, with a button to make one (job work invoices). */
export function InvoiceEwayBills({ invoiceId }: { invoiceId: number }) {
  const { can } = useSession()
  const list = useQuery({
    queryKey: ['/gst/eway-bills', 'invoice', invoiceId],
    queryFn: () => api<Page<EwayBillDoc>>(`/gst/eway-bills/${qs({ invoice: invoiceId })}`),
  })
  const rows = list.data?.results ?? []
  const active = rows.find((r) => r.status === 'GENERATED')
  return (
    <Card title="E-way bill" icon={RiTruckLine} description="Made without an IRN; carries the customer's parts and this invoice">
      {rows.length > 0 && (
        <Facts items={rows.map((r) => [
          <Link key={r.id} className="text-primary-base no-underline hover:underline" to={`/gst/eway-bills/${r.id}`}>{r.ewb_no || 'Draft'}</Link>,
          r.status === 'GENERATED' ? `${r.vehicle_no || 'no vehicle'} · ₹ ${money(r.total_inv_value)} · valid until ${dateTime(r.valid_until)}`
            : r.status === 'CANCELLED' ? `cancelled ${dateTime(r.cancelled_at)}` : 'draft, not sent yet',
        ])} />
      )}
      {!active && can('gst.manage_ewaybill') && (
        <div className="no-print pt-2">
          <ButtonLink size="xsmall" icon={RiTruckLine} to={`/gst/eway-bills/new?invoice=${invoiceId}`}>Make e-way bill</ButtonLink>
        </div>
      )}
    </Card>
  )
}
