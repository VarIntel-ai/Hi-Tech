import { ShareMenu } from '../../components/ShareMenu'
import {
  RiAddLine, RiArrowLeftLine, RiCalculatorLine, RiCheckDoubleLine, RiCloseCircleLine, RiDeleteBinLine, RiEditLine,
  RiFileExcel2Line, RiFileList3Line, RiFileTextLine, RiSaveLine, RiShoppingBag3Line,
  RiStickyNoteLine, RiTimeLine, RiUploadCloud2Line, RiUser3Line,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { Item, Party, PurchaseCalc, PurchaseOrder, PurchaseOrderLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import { AddLineButton, Sheet, SheetTotal, useLineSheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Facts, Field, fieldError, FormGrid, IconButton, InlineField, Loading,
  Modal, Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextArea, TextInput, Tf, Th, Tr, useDebounced } from '../../components/ui'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { LINE_TYPES, PhoneFilters, PO_TYPES, SupplierStrip, sumTax, TotalsList, useParty, useSeries } from './common'
import { UnitTag } from '../../components/UnitTag'
import { SeriesSelect, useDocSeries } from '../../series'

const STATUSES = [
  { value: 'D', label: 'Awaiting approval' },
  { value: 'A', label: 'Authorised' },
  { value: 'C', label: 'Closed' },
  { value: 'X', label: 'Cancelled' },
]

const PO_COLUMNS: GridColumn<PurchaseOrder>[] = [
  { key: 'number', label: 'Order no.', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
  { key: 'type', label: 'Type', width: 140, filter: { options: PO_TYPES }, text: (r) => r.po_type_display, cell: (r) => <span className="text-text-sub-600">{r.po_type_display}</span> },
  { key: 'party', label: 'Supplier', width: 240, filter: 'text', text: (r) => r.party_name,
    cell: (r) => <span title={r.party_name}>{r.party_name} <span className="text-paragraph-xs text-text-sub-600">{r.party_code}</span></span> },
  { key: 'revision', label: 'Rev.', width: 70, align: 'right', filter: 'number', text: (r) => r.revision_no || '', cell: (r) => <span className="text-text-sub-600">{r.revision_no || ''}</span> },
  { key: 'taxable', label: 'Taxable', width: 120, align: 'right', filter: 'number', text: (r) => r.taxable_value, cell: (r) => money(r.taxable_value) },
  { key: 'gst', label: 'GST', width: 110, align: 'right', filter: 'number', text: (r) => sumTax(r).toFixed(2), cell: (r) => money(sumTax(r)) },
  { key: 'total', label: 'Total', width: 120, align: 'right', filter: 'number', text: (r) => r.grand_total,
    cell: (r) => <span className="font-medium text-text-strong-950">{money(r.grand_total)}</span> },
  { key: 'status', label: 'Status', width: 150, filter: { options: STATUSES }, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

/** Purchase order register; with ?status=D it is the approval list (legacy S2021 P.O. Approval). */
export function PurchaseOrderList({ approval = false }: { approval?: boolean }) {
  return useIsPhone() ? <PurchaseOrderListPhone approval={approval} /> : <PurchaseOrderListGrid approval={approval} />
}

function PurchaseOrderListGrid({ approval = false }: { approval?: boolean }) {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(PO_COLUMNS, { status: approval ? 'D' : '', from: approval ? '' : firstOfMonth(), to: approval ? '' : today() })
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const [uploading, setUploading] = useState(false)
  const fetchPage = (p: number, n: number) =>
    api<Page<PurchaseOrder>>(`/purchase/orders/${qs({ ...grid.params, from: undefined, to: undefined, date_from: from, date_to: to, status, page: p, page_size: n, ordering: '-date' })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/purchase/orders', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = !approval && can('purchase.add_purchaseorder') ? [
    { label: 'Upload Excel (multi)', icon: RiFileExcel2Line, onClick: () => setUploading(true) },
    { label: 'New order', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/purchase/orders/new') },
  ] : []
  const title = approval ? 'Purchase order approval' : 'Purchase / job orders'
  return (
    <div>
      <PageHeader
        title={title}
        code={approval ? 'S2021' : 'S2029'}
        icon={approval ? RiCheckDoubleLine : RiShoppingBag3Line}
        description={approval ? 'Orders waiting for authorisation. Open one to check and authorise it.' : 'Orders to suppliers with GST, approval and revisions.'}
      />
      <DataGrid listKey={approval ? 'purchase-order-approval' : 'purchase-orders'} title={title} grid={grid} fetchPage={fetchPage} data={list.data}
        loading={list.isFetching} error={list.error} rowKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/orders/${r.id}`)} actions={actions} noun="orders"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty={approval ? 'Nothing is waiting for approval.' : 'No orders match. Widen the period or clear a filter.'}
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-48" value={f.draft.status} placeholder="Any status" onChange={(v) => f.apply({ status: v })} options={STATUSES} />
        </>} />
      {uploading && <MultiUpload onClose={() => setUploading(false)} />}
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function PurchaseOrderListPhone({ approval = false }: { approval?: boolean }) {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState(approval ? 'D' : '')
  const [from, setFrom] = useState(approval ? '' : firstOfMonth())
  const [to, setTo] = useState(approval ? '' : today())
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<PurchaseOrder>('/purchase/orders/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader
        title={approval ? 'Purchase order approval' : 'Purchase / job orders'}
        code={approval ? 'S2021' : 'S2029'}
        icon={approval ? RiCheckDoubleLine : RiShoppingBag3Line}
        description={approval ? 'Orders waiting for authorisation. Open one to check and authorise it.' : 'Orders to suppliers with GST, approval and revisions.'}
      >
        {!approval && can('purchase.add_purchaseorder') && <ButtonLink tone="primary" icon={RiAddLine} to="/purchase/orders/new">New order</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="Order no., supplier, quotation"
        from={from} to={to} onFrom={setFrom} onTo={setTo} status={status} onStatus={setStatus} statuses={STATUSES} />
      <CardList list={cards} noun="orders" getKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/orders/${r.id}`)}
        empty={approval ? 'Nothing is waiting for approval.' : 'No orders in this period.'}
        render={(r) => (
          <ListCard title={r.number} right={`₹${money(r.grand_total)}`} subtitle={r.party_name}
            meta={`${date(r.date)} · ${r.po_type_display}${r.revision_no ? ` · rev. ${r.revision_no}` : ''}`}
            status={<StatusBadge status={r.status} label={r.status_display} />} />
        )} />
    </div>
  )
}

/** Legacy "Upload Excel (Multi)": one draft order per supplier, order type and series. */
function MultiUpload({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const [file, setFile] = useState<File | null>(null)
  const [when, setWhen] = useState(today())
  const upload = useMutation({
    mutationFn: () => {
      const body = new FormData()
      body.append('file', file!)
      body.append('mode', 'orders')
      body.append('date', when)
      return api<{ orders: { id: number; number: string; party_name: string; lines: number; grand_total: string }[] }>('/purchase/orders/import/', { method: 'POST', body })
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['/purchase/orders'] }),
  })
  const errors = (upload.error as { fields?: Record<string, string[]> } | null)?.fields?.errors
  return (
    <Modal title="Upload purchase orders from Excel" icon={RiFileExcel2Line} wide onClose={onClose}
      description="Use the PURCHASE_DATA_MULTI sheet: Item Code, Item Name, Type, D.Days, Ord. Qty, Conv Qty, Bas. Rate, Dis, ETA, Ship Date, Party Code, PO Type (P/J/S), PO Series. One draft order is made for each supplier, type and series."
      footer={<><Button onClick={onClose}>Close</Button>
        {!upload.data && <Button tone="primary" icon={RiUploadCloud2Line} disabled={!file || upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? 'Uploading…' : 'Create orders'}</Button>}</>}>
      <div className="flex flex-col gap-4">
        <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
          <Field label="Excel file (.xlsx)"><input type="file" accept=".xlsx,.xls" className="text-paragraph-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          <Field label="Order date"><TextInput type="date" value={when} onChange={setWhen} /></Field>
        </FormGrid>
        {errors ? <Notice tone="error"><ul className="m-0 list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Notice> : <ErrorBanner error={upload.error} />}
        {upload.data && (
          <Table dense>
            <thead><tr><Th>Order</Th><Th>Supplier</Th><Th align="right">Lines</Th><Th align="right">Total</Th></tr></thead>
            <tbody>{upload.data.orders.map((o) => (
              <Tr key={o.id}><Td strong><a href={`/purchase/orders/${o.id}`}>{o.number}</a></Td><Td>{o.party_name}</Td><Td align="right">{o.lines}</Td><Td align="right">{money(o.grand_total)}</Td></Tr>
            ))}</tbody>
          </Table>
        )}
        {upload.data && <Notice tone="success">{upload.data.orders.length} draft order(s) created. Open each one to check and authorise it.</Notice>}
      </div>
    </Modal>
  )
}

type Form = Omit<Partial<PurchaseOrder>, 'lines'> & { lines: PurchaseOrderLine[] }

const blankLine = (): PurchaseOrderLine => ({
  item: null, description: '', line_type: 'G', qty: '1', conv_qty: '0', rate: '0', discount_pct: '0', delivery_days: 0, eta: null, ship_date: null, remarks: '',
})

const blank = (): Form => ({
  date: today(), po_type: 'P', quotation_ref: '', quotation_date: null, valid_from: null, valid_upto: null, shipping_at: '',
  payment_terms: '', terms: '', special_instructions: '', remarks: '', lines: [blankLine()],
})

function toPayload(form: Form) {
  const { lines, ...rest } = form
  return {
    ...rest,
    lines: lines.filter((l) => l.item).map((l) => ({
      id: l.id, item: l.item, description: l.description, line_type: l.line_type, qty: l.qty || '0', conv_qty: l.conv_qty || '0',
      rate: l.line_type === 'F' ? '0' : l.rate || '0', discount_pct: l.discount_pct || '0', delivery_days: Number(l.delivery_days) || 0,
      eta: l.eta || null, ship_date: l.ship_date || null, remarks: l.remarks, indent_line: l.indent_line ?? null,
    })),
  }
}

export function PurchaseOrderEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>(blank)
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<'cancel' | 'close' | null>(null)
  const [closingLine, setClosingLine] = useState<number | null>(null)
  const [fileError, setFileError] = useState<unknown>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const isPhone = useIsPhone()

  const order = useQuery({ queryKey: ['/purchase/orders', id], queryFn: () => api<PurchaseOrder>(`/purchase/orders/${id}/`), enabled: !isNew })
  const series = useSeries('PO')
  const party = useParty(form.party)

  useEffect(() => { if (order.data) setForm({ ...order.data }) }, [order.data])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))

  const status = order.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('purchase.add_purchaseorder') : can('purchase.change_purchaseorder'))
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<PurchaseOrderLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  const calcInput = useDebounced(
    editable && form.party && form.lines.some((l) => l.item)
      ? { date: form.date, party: form.party, lines: form.lines.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty || '0', rate: l.rate || '0', discount_pct: l.discount_pct || '0', line_type: l.line_type })) }
      : null,
    350,
  )
  const calc = useQuery({
    queryKey: ['purchase-calc', calcInput],
    queryFn: () => api<PurchaseCalc>('/purchase/calculate/', { method: 'POST', json: calcInput }),
    enabled: Boolean(calcInput),
    retry: false,
  })
  const computed = useMemo(() => {
    if (!editable || !calc.data) return undefined
    const filled = form.lines.map((l, i) => (l.item ? i : -1)).filter((i) => i >= 0)
    return form.lines.map((_, i) => calc.data!.lines[filled.indexOf(i)])
  }, [editable, calc.data, form.lines])

  const save = useMutation({
    mutationFn: () => (isNew
      ? api<PurchaseOrder>('/purchase/orders/', { method: 'POST', json: toPayload(form) })
      : api<PurchaseOrder>(`/purchase/orders/${id}/`, { method: 'PUT', json: toPayload(form) })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/purchase/orders', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/purchase/orders'] })
      setNotice(`Order ${saved.number} saved. It can be used for receiving goods once it is authorised.`)
      if (isNew) navigate(`/purchase/orders/${saved.id}`, { replace: true })
      else setForm({ ...saved })
    },
  })
  const action = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'authorise' | 'amend' | 'close' | 'cancel' | 'close-line' | 'reopen-line'; body?: unknown }) => {
      if (verb === 'authorise' && editable) await save.mutateAsync() // authorise what is on screen, not the last save
      return api<PurchaseOrder>(`/purchase/orders/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (saved, { verb }) => {
      queryClient.setQueryData(['/purchase/orders', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/purchase/orders'] })
      setDialog(null)
      setClosingLine(null)
      setForm({ ...saved })
      setNotice({
        authorise: 'Order authorised. Stores can now receive material against it.',
        amend: `Revision ${saved.revision_no} opened. Make the changes, save, and authorise again.`,
        close: 'Order closed. No more material will be received against it.',
        cancel: 'Order cancelled.',
        'close-line': saved.status === 'C' ? 'Line closed. Every line is done, so the order is closed.' : 'Line closed. The rest of the order stays open.',
        'reopen-line': 'Line reopened; material can be received against it again.',
      }[verb])
    },
  })
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData()
      body.append('file', file)
      body.append('mode', 'lines')
      return api<{ lines: PurchaseOrderLine[] }>('/purchase/orders/import/', { method: 'POST', body })
    },
    onSuccess: (res) => {
      const kept = form.lines.filter((l) => l.item)
      set({ lines: [...kept, ...res.lines.map((l) => ({ ...blankLine(), ...l, description: l.item_name ?? '' }))] })
      setNotice(`${res.lines.length} line(s) added from the Excel sheet. Check them and save.`)
    },
    onError: setFileError,
  })

  async function pickItem(i: number, itemId: number | null, record: Item | null) {
    if (!itemId || !record) return setLine(i, { item: null })
    setLine(i, { item: itemId, item_code: record.code, item_name: record.name, uom: record.uom_code, description: record.name })
  }

  if (!isNew && order.isLoading) return <Loading />
  const err = save.error ?? action.error
  const uploadErrors = (fileError as { fields?: Record<string, string[]> } | null)?.fields?.errors
  const o = order.data
  const totals = editable && calc.data ? calc.data : o
  const kind = calc.data?.supply_kind ?? (o ? (Number(o.igst_amount) ? 'INTER' : Number(o.cgst_amount) ? 'INTRA' : undefined) : undefined)
  const title = isNew ? 'New purchase order' : `${o?.po_type_display ?? 'Order'} ${o?.number}${o?.revision_no ? ` (rev. ${o.revision_no})` : ''}`
  const facts: [string, string][] = o && !isNew ? [
    ['Revision', o.revision_no ? `${o.revision_no} on ${date(o.revision_date)}` : 'Original'],
    ...(o.authorised_at ? [['Authorised', `${o.authorised_by_name} · ${dateTime(o.authorised_at)}`] as [string, string]] : []),
    ...(o.cancel_reason ? [[status === 'X' ? 'Cancelled' : 'Closed', o.cancel_reason] as [string, string]] : []),
    ['Total quantity', qty(o.total_qty)],
  ] : []

  return (
    <div>
      <PageHeader title={title} code="S2029" icon={RiShoppingBag3Line}
        description="Purchase / job / service order with GST. Stores receive material only against authorised orders."
        badge={!isNew ? <StatusBadge status={status} label={o?.status_display} /> : undefined}>
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/orders">List</ButtonLink>
        {!isNew && <ShareMenu pdf={`/purchase/orders/${id}/pdf/`} fileName={`Purchase order ${o?.number || id}`} onError={setFileError} />}
        {editable && !isPhone && <Button icon={RiFileExcel2Line} onClick={() => fileInput.current?.click()} disabled={upload.isPending}>Upload Excel</Button>}
        {(status === 'A' || status === 'C') && can('purchase.change_purchaseorder') && <Button icon={RiEditLine} onClick={() => action.mutate({ verb: 'amend' })} disabled={action.isPending}>Amend</Button>}
        {status === 'A' && can('purchase.cancel_purchaseorder') && <Button icon={RiCloseCircleLine} onClick={() => setDialog('close')}>Close short</Button>}
        {!isNew && (status === 'D' || status === 'A') && can('purchase.cancel_purchaseorder') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setDialog('cancel')}>Cancel order</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
        {!isNew && status === 'D' && can('purchase.authorise_purchaseorder') && (
          <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => { setNotice(''); action.mutate({ verb: 'authorise' }) }} disabled={action.isPending}>Authorise</Button>
        )}
      </PageHeader>
      <input ref={fileInput} type="file" accept=".xlsx,.xls" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; setFileError(null); if (f) upload.mutate(f) }} />
      <ErrorBanner error={err} />
      {uploadErrors ? <Notice tone="error"><b>The Excel sheet has problems:</b><ul className="m-0 list-disc pl-4">{uploadErrors.map((e) => <li key={e}>{e}</li>)}</ul></Notice> : <ErrorBanner error={fileError} />}
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {calc.error && editable && <Notice tone="warning">Totals preview: {(calc.error as Error).message}</Notice>}

      <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card title="Supplier" icon={RiUser3Line} description="Vendor, quotation and delivery address">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Supplier (vendor)" error={fieldError(err, 'party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => set({ party: pid ?? undefined })} aria-label="Supplier" />
                </Field>
                <SupplierStrip party={party.data} kind={kind} />
                <Field label="Quotation ref. no."><TextInput value={form.quotation_ref} onChange={(v) => set({ quotation_ref: v })} /></Field>
                <Field label="Quotation date"><TextInput type="date" value={form.quotation_date} onChange={(v) => set({ quotation_date: v || null })} /></Field>
                <Field label="Shipping at" wide hint="Leave blank to ship to our own address"><TextArea rows={2} value={form.shipping_at} onChange={(v) => set({ shipping_at: v })} /></Field>
              </FormGrid>
            </Card>
            <Card title="Order details" icon={RiFileTextLine} description="Series, number, type and validity">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Series" error={fieldError(err, 'series')}>
                  <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
                </Field>
                <Field label="Order no."><TextInput readOnly value={form.number || '(on saving)'} /></Field>
                <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
                <Field label="Order type"><Select value={form.po_type ?? 'P'} options={PO_TYPES} onChange={(v) => set({ po_type: v as Form['po_type'] })} /></Field>
                <Field label="Valid from"><TextInput type="date" value={form.valid_from} onChange={(v) => set({ valid_from: v || null })} /></Field>
                <Field label="Valid up to" error={fieldError(err, 'valid_upto')}><TextInput type="date" value={form.valid_upto} onChange={(v) => set({ valid_upto: v || null })} /></Field>
              </FormGrid>
            </Card>
          </div>
        </fieldset>

        <Card title="Items" icon={RiFileList3Line} bodyClassName="p-3">
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {isPhone ? (
            <PoPhoneLines lines={form.lines} computed={computed} editable={editable} showReceived={!isNew}
              setLine={setLine} pickItem={(i, iid, rec) => void pickItem(i, iid, rec)}
              removeLine={(i) => setForm((f) => ({ ...f, lines: f.lines.filter((_, j) => j !== i) }))}
              addLine={() => { setForm((f) => ({ ...f, lines: [...f.lines, blankLine()] })); return form.lines.length }} />
          ) : (<>
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th><Th className="min-w-[230px]">Item</Th><Th>Type</Th><Th align="right">Qty</Th><Th>Unit</Th><Th align="right">Conv. qty</Th>
              <Th align="right">Rate</Th><Th align="right">Disc. %</Th><Th align="right">D. days</Th><Th>ETA</Th><Th>HSN</Th><Th align="right">GST %</Th>
              <Th align="right">Taxable</Th><Th align="right">GST</Th>{!isNew && <Th align="right">Received</Th>}{!isNew && <Th>Line</Th>}{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const c = computed?.[i] ?? l
                const lockedItem = Number(l.received_qty ?? 0) > 0
                return (
                  <Tr key={l.id ?? `n${i}`}>
                    <Td muted>{i + 1}</Td>
                    <Td>{editable && !lockedItem ? (
                      <Lookup<Item> endpoint="/masters/items/" params={{ is_active: 'true' }} value={l.item} size="xsmall" display={(r) => `${r.code} - ${r.name}`}
                        onChange={(iid, rec) => void pickItem(i, iid, rec)} aria-label={`Item for line ${i + 1}`} />
                    ) : <span><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.description || l.item_name}</span></span>}</Td>
                    <Td>{editable ? <Select size="xsmall" className="w-32" aria-label={`Type for line ${i + 1}`} value={l.line_type} options={LINE_TYPES} onChange={(v) => setLine(i, { line_type: v as PurchaseOrderLine['line_type'] })} /> : LINE_TYPES.find((t) => t.value === l.line_type)?.label}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-24" aria-label={`Quantity for line ${i + 1}`} type="number" step="any" value={l.qty} onChange={(v) => setLine(i, { qty: v })} /> : qty(l.qty)}</Td>
                    <Td muted>{l.uom}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-20" aria-label={`Converted quantity for line ${i + 1}`} type="number" step="any" value={l.conv_qty} onChange={(v) => setLine(i, { conv_qty: v })} /> : Number(l.conv_qty) ? qty(l.conv_qty) : ''}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-28" aria-label={`Rate for line ${i + 1}`} type="number" step="any" disabled={l.line_type === 'F'} value={l.line_type === 'F' ? '0' : l.rate} onChange={(v) => setLine(i, { rate: v })} /> : money(l.rate)}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-16" aria-label={`Discount for line ${i + 1}`} type="number" step="any" value={l.discount_pct} onChange={(v) => setLine(i, { discount_pct: v })} /> : Number(l.discount_pct) || ''}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-16" aria-label={`Delivery days for line ${i + 1}`} type="number" value={l.delivery_days || ''} placeholder="0" onChange={(v) => setLine(i, { delivery_days: Number(v) || 0 })} /> : l.delivery_days || ''}</Td>
                    <Td>{editable ? <TextInput size="xsmall" className="w-36" aria-label={`Expected arrival for line ${i + 1}`} type="date" value={l.eta} onChange={(v) => setLine(i, { eta: v || null })} /> : date(l.eta)}</Td>
                    <Td muted>{c?.hsn_code}</Td>
                    <Td align="right" muted>{c?.gst_rate != null ? Number(c.gst_rate) : ''}</Td>
                    <Td align="right" className="tabular-nums">{c?.taxable_value != null ? money(c.taxable_value) : ''}</Td>
                    <Td align="right" className="tabular-nums">{c?.taxable_value != null ? money(sumTax(c)) : ''}</Td>
                    {!isNew && <Td align="right" className="tabular-nums">{qty(l.received_qty)}</Td>}
                    {!isNew && <Td className="whitespace-nowrap">
                      {l.is_closed
                        ? <span className="text-paragraph-xs text-text-sub-600" title={l.close_reason}>Closed{l.close_reason ? `: ${l.close_reason}` : ''}
                            {(status === 'A' || (status === 'C' && !o?.cancel_reason)) && can('purchase.cancel_purchaseorder') && l.id &&
                              <button type="button" className="ml-1.5 font-medium text-primary-base underline" onClick={() => action.mutate({ verb: 'reopen-line', body: { line: l.id } })}>Reopen</button>}</span>
                        : status === 'A' && can('purchase.cancel_purchaseorder') && l.id
                          ? <Button size="xsmall" tone="ghost" icon={RiCloseCircleLine} onClick={() => setClosingLine(l.id!)}>Close line</Button>
                          : <span className="text-paragraph-xs text-text-sub-600">Open</span>}
                    </Td>}
                    {editable && <Td>{!lockedItem && <IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} />}</Td>}
                  </Tr>
                )
              })}
              {form.lines.length === 0 && <EmptyRow colSpan={16} icon={RiFileList3Line}>No items yet.</EmptyRow>}
            </tbody>
            {form.lines.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={3} align="right" className="font-normal text-text-sub-600">Total quantity</Tf>
                <Tf align="right" className="tabular-nums">{qty(form.lines.reduce((s, l) => s + Number(l.qty || 0), 0))}</Tf>
                <Tf colSpan={12} />
              </tr></tfoot>
            )}
          </Table>
          {editable && <Button size="xsmall" tone="soft" icon={RiAddLine} className="mt-3" onClick={() => set({ lines: [...form.lines, blankLine()] })}>Add line</Button>}
          </>)}
        </Card>

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-6">
            <Card title="Terms & instructions" icon={RiStickyNoteLine}>
              <FormGrid as="fieldset" disabled={!editable} className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Payment terms"><TextInput value={form.payment_terms} placeholder="e.g. 30 days from receipt" onChange={(v) => set({ payment_terms: v })} /></Field>
                <Field label="Credit days" hint="Printed with the payment terms. Blank = the supplier's credit days">
                  <TextInput type="number" min="0" value={form.credit_days ?? ''} onChange={(v) => set({ credit_days: v === '' ? null : Number(v) })} />
                </Field>
                <Field label="Terms & conditions" wide><TextArea rows={3} value={form.terms} onChange={(v) => set({ terms: v })} /></Field>
                <Field label="Special instructions" wide><TextArea rows={2} value={form.special_instructions} onChange={(v) => set({ special_instructions: v })} /></Field>
                <Field label="Remarks" wide><TextInput value={form.remarks} maxLength={300} onChange={(v) => set({ remarks: v })} /></Field>
              </FormGrid>
            </Card>
            {facts.length > 0 && <Card title="Approval & revisions" icon={RiTimeLine}><Facts items={facts} /></Card>}
          </div>
          <Card title="Totals" icon={RiCalculatorLine} description={editable && calc.data ? 'Live preview' : undefined}>
            <TotalsList rows={totals ? [
              ['Total taxable', totals.taxable_value], ['CGST', totals.cgst_amount], ['SGST', totals.sgst_amount], ['IGST', totals.igst_amount],
              ['Cess', totals.cess_amount], ['Grand total', 'order_total' in totals ? totals.order_total : totals.grand_total, true],
            ] : undefined} />
          </Card>
        </div>
      </div>
      {closingLine !== null && (
        <ReasonDialog title="Close this line short?" busy={action.isPending} onClose={() => setClosingLine(null)}
          onSubmit={(reason) => action.mutate({ verb: 'close-line', body: { line: closingLine, reason } })} />
      )}
      {dialog && (
        <ReasonDialog title={dialog === 'cancel' ? 'Cancel this order?' : 'Close this order short?'} busy={action.isPending} onClose={() => setDialog(null)}
          onSubmit={(reason) => action.mutate({ verb: dialog, body: { reason } })} />
      )}
    </div>
  )
}

type LineCalc = Partial<Pick<PurchaseOrderLine, 'hsn_code' | 'gst_rate' | 'taxable_value' | 'cgst_amount' | 'sgst_amount' | 'igst_amount' | 'cess_amount'>> | undefined

/** Order lines on a phone: a card per item; a tap opens the line in a sheet. Lines with goods already received keep their item. */
function PoPhoneLines({ lines, computed, editable, showReceived, setLine, pickItem, removeLine, addLine }: {
  lines: PurchaseOrderLine[]; computed?: LineCalc[]; editable: boolean; showReceived: boolean
  setLine: (i: number, patch: Partial<PurchaseOrderLine>) => void; pickItem: (i: number, id: number | null, rec: Item | null) => void
  removeLine: (i: number) => void; addLine: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.item, removeLine)
  const at = open?.i ?? -1
  const l = at >= 0 ? lines[at] : undefined
  const c = l ? (computed?.[at] ?? l) : undefined
  const locked = Number(l?.received_qty ?? 0) > 0
  const taxable = lines.reduce((s, x, i) => s + Number((computed?.[i] ?? x).taxable_value ?? 0), 0)
  return (
    <div>
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ x, i }) => x.id ?? `n${i}`} empty="No items yet."
        onOpen={editable ? ({ i }) => setOpen({ i, isNew: false }) : undefined}
        render={({ x, i }) => {
          const xc = computed?.[i] ?? x
          return (
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">{x.item_code || (x.item ? '' : 'Pick an item')}</span>
                {xc.taxable_value != null && <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(xc.taxable_value)}</span>}
              </span>
              <span className="truncate text-paragraph-sm text-text-sub-600">{x.item ? (x.description || x.item_name) : 'Tap to choose the item'}</span>
              {x.item && (
                <CardFigures items={[
                  ['Qty', `${qty(x.qty)} ${x.uom ?? ''}`],
                  ['Rate', x.line_type === 'F' ? 'Free' : `₹${money(x.rate)}`],
                  showReceived ? ['Received', qty(x.received_qty)] : ['ETA', x.eta ? date(x.eta) : '–'],
                ]} />
              )}
            </span>
          )
        }} />
      {lines.some((x) => x.item) && computed && <SheetTotal label="Taxable value" value={`₹${money(taxable)}`} />}
      {editable && <AddLineButton onClick={() => setOpen({ i: addLine(), isNew: true })} />}

      <Sheet open={Boolean(l)} onClose={close} icon={RiFileList3Line} title={l ? (open?.isNew ? 'New line' : `Line ${at + 1}`) : ''}
        footer={l && (
          <>
            {!locked && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(at); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && c && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Item" hint={locked ? 'Goods have come in against this line, so the item stays.' : undefined}>
              <Lookup<Item> endpoint="/masters/items/" params={{ is_active: 'true' }} value={l.item} size="medium" disabled={locked}
                display={(r) => `${r.code} - ${r.name}`} onChange={(iid, rec) => pickItem(at, iid, rec)} aria-label="Item" />
            </Field>
            <Field label="Type">
              <Select value={l.line_type} options={LINE_TYPES} onChange={(v) => setLine(at, { line_type: v as PurchaseOrderLine['line_type'] })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={l.uom ? `Quantity (${l.uom})` : 'Quantity'}>
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.qty} onChange={(v) => setLine(at, { qty: v })} />
              </Field>
              <Field label="Converted qty">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.conv_qty} onChange={(v) => setLine(at, { conv_qty: v })} />
              </Field>
              <Field label="Rate (₹)">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" disabled={l.line_type === 'F'}
                  value={l.line_type === 'F' ? '0' : l.rate} onChange={(v) => setLine(at, { rate: v })} />
              </Field>
              <Field label="Discount %">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.discount_pct} onChange={(v) => setLine(at, { discount_pct: v })} />
              </Field>
              <Field label="Delivery days">
                <TextInput size="medium" align="right" type="number" inputMode="numeric" placeholder="0" value={l.delivery_days || ''} onChange={(v) => setLine(at, { delivery_days: Number(v) || 0 })} />
              </Field>
              <Field label="Expected arrival">
                <TextInput size="medium" type="date" value={l.eta} onChange={(v) => setLine(at, { eta: v || null })} />
              </Field>
            </div>
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 rounded-2xl bg-bg-white-0 p-4 text-paragraph-md ring-1 ring-inset ring-stroke-soft-200">
              <dt className="text-text-sub-600">HSN · GST</dt>
              <dd className="m-0 text-right tabular-nums">{c.hsn_code ? `${c.hsn_code}${c.gst_rate != null ? ` · ${Number(c.gst_rate)}%` : ''}` : '–'}</dd>
              <dt className="text-text-sub-600">GST amount</dt>
              <dd className="m-0 text-right tabular-nums">{c.taxable_value != null ? `₹${money(sumTax(c))}` : '–'}</dd>
              <dt className="text-label-md text-text-strong-950">Taxable value</dt>
              <dd className="m-0 text-right text-label-md tabular-nums text-text-strong-950">{c.taxable_value != null ? `₹${money(c.taxable_value)}` : '–'}</dd>
            </dl>
            {showReceived && Number(l.received_qty ?? 0) > 0 && <p className="m-0 text-paragraph-md text-text-sub-600">Received so far: {qty(l.received_qty)} {l.uom}</p>}
          </div>
        )}
      </Sheet>
    </div>
  )
}
