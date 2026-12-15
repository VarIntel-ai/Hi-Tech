import {
  RiAddLine, RiArrowLeftLine, RiArrowLeftRightLine, RiCalculatorLine, RiCloseCircleLine, RiFileList3Line, RiFileTextLine, RiInboxArchiveLine, RiMailSendLine, RiPrinterLine,
  RiQrCodeLine, RiReceiptLine, RiRefreshLine, RiSaveLine, RiSendPlaneLine, RiShoppingCart2Line, RiStickyNoteLine, RiTimeLine,
  RiTruckLine, RiUser3Line,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, openFile, type Page } from '../api/client'
import type { DocLine, JobWorkChallanOption, Location, NumberSeries, Party, PendingOrderLine, Preview, SalesInvoice } from '../api/types'
import { useSession } from '../auth/session'
import { blankLine, LinesGrid } from '../components/LinesGrid'
import { Lookup } from '../components/Lookup'
import { useStates } from '../components/MasterScreen'
import { EwayBillPanel } from './EwayBill'
import { InvoiceEwayBills } from './EwayBills'
import * as ACheckbox from '../alignui/checkbox'
import {
  Button, ButtonLink, Card, Checkbox, cn, ErrorBanner, Facts, Field, fieldError, FormGrid, Loading, Modal, Notice, PageHeader, ReasonDialog, Select,
  StatusBadge, Table, Td, TextInput, Th, Tr, useDebounced,
} from '../components/ui'
import { date as fmtDate, dateTime, money, qty, today } from '../format'
import { useScreenActive } from '../components/Tabs'

export const INVOICE_TYPES = [
  { value: 'B2B', label: 'Regular (B2B)' },
  { value: 'B2C', label: 'Unregistered (B2C)' },
  { value: 'SEZWP', label: 'SEZ with payment' },
  { value: 'SEZWOP', label: 'SEZ without payment' },
  { value: 'EXPWP', label: 'Export with payment' },
  { value: 'EXPWOP', label: 'Export under LUT' },
  { value: 'DEXP', label: 'Deemed export' },
]

type Form = Omit<Partial<SalesInvoice>, 'lines'> & { lines: DocLine[] }

const blank = (): Form => ({
  date: today(), invoice_type: '', reverse_charge: false, freight_amount: '0', tcs_rate: '0', transport_mode: '1',
  distance_km: 0, packages: 0, gross_weight_kg: '0', lines: [blankLine()], customer_po_no: '', remarks: '',
  transporter_name: '', transporter_gstin: '', vehicle_no: '', lr_no: '', driver_name: '', job_work: false, ship_to: null, place_of_supply: null, order: null,
})

function toPayload(form: Form) {
  const { lines, annexure: _a, job_work_short: _s, einvoice: _e, ...rest } = form
  return {
    ...rest,
    invoice_type: rest.invoice_type || undefined,
    lines: lines
      .filter((l) => l.item)
      .map(({ id: _id, item, description, customer_item_code, qty, rate, discount_pct, order_line }) => ({
        item, description, customer_item_code, qty, rate, discount_pct: discount_pct || '0', order_line: order_line ?? null,
      })),
  }
}

export function InvoiceEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const states = useStates()
  const [form, setForm] = useState<Form>(blank)
  const [cancelling, setCancelling] = useState(false)
  const [picking, setPicking] = useState(false)
  const [notice, setNotice] = useState('')
  const [postError, setPostError] = useState<unknown>(null)

  const invoice = useQuery({
    queryKey: ['/sales/invoices', id],
    queryFn: () => api<SalesInvoice>(`/sales/invoices/${id}/`),
    enabled: !isNew,
  })
  const series = useQuery({
    queryKey: ['/number-series', 'SI'],
    queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=SI&is_active=true'),
  })
  const locations = useQuery({
    queryKey: ['/masters/locations', 'all'],
    queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200'),
  })
  const party = useQuery({
    queryKey: ['/masters/parties/', 'one', form.party],
    queryFn: () => api<Party>(`/masters/parties/${form.party}/`),
    enabled: Boolean(form.party),
  })

  // A customer with open 57F4 challans is billed as job work, on the job work series when there is one
  const openChallans = useQuery({
    queryKey: ['/gate/pending-challans', 'party', form.party],
    queryFn: () => api<unknown[]>(`/gate/pending-challans/?party=${form.party}`),
    enabled: isNew && Boolean(form.party),
  })
  useEffect(() => {
    if (!isNew || !openChallans.data) return
    const jobWork = openChallans.data.length > 0
    const bj = series.data?.find((s) => s.code === 'BJ')
    const normal = series.data?.find((s) => s.is_default) ?? series.data?.find((s) => s.code !== 'BJ')
    setForm((f) => ({ ...f, job_work: jobWork, series: (jobWork ? bj?.id : normal?.id) ?? f.series }))
  }, [isNew, openChallans.data, series.data])

  useEffect(() => {
    if (invoice.data) setForm({ ...invoice.data, lines: invoice.data.lines })
  }, [invoice.data])
  useEffect(() => {
    if (!isNew) return
    setForm((f) => ({
      ...f,
      series: f.series ?? series.data?.find((s) => s.is_default)?.id ?? series.data?.[0]?.id,
      location: f.location ?? locations.data?.results[0]?.id,
    }))
  }, [isNew, series.data, locations.data])

  const status = invoice.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('sales.add_salesinvoice') : can('sales.change_salesinvoice'))
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))

  // Live GST preview while editing a draft
  const previewInput = useDebounced(
    editable && form.party && form.lines.some((l) => l.item)
      ? {
          date: form.date, party: form.party, ship_to: form.ship_to, place_of_supply: form.place_of_supply,
          invoice_type: form.invoice_type, freight_amount: form.freight_amount || '0', tcs_rate: form.tcs_rate || '0',
          lines: form.lines.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty || '0', rate: l.rate || '0', discount_pct: l.discount_pct || '0' })),
        }
      : null,
    350,
  )
  const preview = useQuery({
    queryKey: ['invoice-preview', previewInput],
    queryFn: () => api<Preview>('/sales/invoices/calculate/', { method: 'POST', json: previewInput }),
    enabled: Boolean(previewInput),
    retry: false,
  })

  const computed = useMemo(() => {
    if (!editable || !preview.data) return undefined
    const filled = form.lines.map((l, i) => (l.item ? i : -1)).filter((i) => i >= 0)
    return form.lines.map((_, i) => preview.data!.lines[filled.indexOf(i)] ?? {})
  }, [editable, preview.data, form.lines])
  const totals = editable && preview.data ? preview.data : invoice.data
  // Unsaved edits: the challan picker works on the saved draft, so it asks for a save first.
  const dirty = useMemo(
    () => !invoice.data || JSON.stringify(toPayload(form)) !== JSON.stringify(toPayload({ ...invoice.data, lines: invoice.data.lines })),
    [form, invoice.data],
  )

  const save = useMutation({
    mutationFn: () =>
      isNew
        ? api<SalesInvoice>('/sales/invoices/', { method: 'POST', json: toPayload(form) })
        : api<SalesInvoice>(`/sales/invoices/${id}/`, { method: 'PUT', json: toPayload(form) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/sales/invoices', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
      setNotice('Draft saved.')
      if (isNew) navigate(`/sales/invoices/${saved.id}`, { replace: true })
      else setForm({ ...saved })
    },
  })
  const action = useMutation({
    mutationFn: ({ verb, body }: { verb: 'post' | 'cancel' | 'email'; body?: unknown }) =>
      api<SalesInvoice>(`/sales/invoices/${id}/${verb}/`, { method: 'POST', json: body ?? {} }),
    onSuccess: (_, { verb }) => {
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
      setCancelling(false)
      setNotice(
        verb === 'post'
          ? 'Invoice posted. Stock, accounts and the receivable are updated; the e-invoice is queued.'
          : verb === 'cancel'
            ? 'Invoice cancelled.'
            : 'Invoice emailed.',
      )
    },
  })
  const retry = useMutation({
    mutationFn: () => api(`/gst/einvoices/${invoice.data?.einvoice?.id}/retry/`, { method: 'POST' }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', id] }),
  })

  const screenActive = useScreenActive()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && editable && screenActive) {
        e.preventDefault()
        save.mutate()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editable, save, screenActive])

  async function saveAndPost() {
    setNotice('')
    if (isNew || editable) {
      const saved = await save.mutateAsync().catch(() => null)
      if (!saved) return
      await api(`/sales/invoices/${saved.id}/post/`, { method: 'POST' })
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
          setNotice('Invoice posted. Stock, accounts and the receivable are updated; the e-invoice is queued.')
          if (isNew) navigate(`/sales/invoices/${saved.id}`, { replace: true })
        })
        .catch((e: unknown) => setPostError(e))
    }
  }

  function addOrderLines(rows: PendingOrderLine[]) {
    const existing = form.lines.filter((l) => l.item)
    const added: DocLine[] = rows.map((r) => ({
      item: r.item, item_code: r.item_code, description: r.item_name, qty: r.open_ended ? '' : r.balance_qty, rate: r.rate,
      discount_pct: r.discount_pct, order_line: r.order_line, customer_item_code: '',
    }))
    const first = rows[0]
    set({
      lines: [...existing, ...added],
      order: form.order ?? first?.order ?? null,
      customer_po_no: form.customer_po_no || first?.customer_po_no || '',
    })
    setPicking(false)
  }

  if (!isNew && invoice.isLoading) return <Loading />
  const err = save.error ?? action.error ?? postError
  const einv = invoice.data?.einvoice
  const title = isNew ? 'New sales invoice' : invoice.data?.number ? `Invoice ${invoice.data.number}` : `Draft invoice #${id}`
  const posted: [string, string][] = invoice.data && status !== 'D'
    ? [
        ['Posted', dateTime(invoice.data.posted_at)],
        ['Due date', fmtDate(invoice.data.due_date)],
        ['Emailed', invoice.data.emailed_at ? dateTime(invoice.data.emailed_at) : 'Not yet'],
        ...(invoice.data.order_number ? [['Order', invoice.data.order_number] as [string, string]] : []),
        ...(status === 'X' ? [['Cancelled', `${dateTime(invoice.data.cancelled_at)} — ${invoice.data.cancel_reason}`] as [string, string]] : []),
      ]
    : []

  return (
    <div>
      <PageHeader
        title={title}
        code="S5052"
        icon={RiReceiptLine}
        description="GST tax invoice: stock, accounts, receivable and e-invoice are updated on posting."
        badge={!isNew ? <StatusBadge status={status} label={invoice.data?.status_display} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/sales/invoices">List</ButtonLink>
        <ButtonLink icon={RiAddLine} to="/sales/invoices/new" reloadDocument={isNew}>New</ButtonLink>
        {!isNew && <Button icon={RiPrinterLine} onClick={() => void openFile(`/sales/invoices/${id}/pdf/`).catch(setPostError)}>Print</Button>}
        {status === 'P' && <Button icon={RiMailSendLine} onClick={() => action.mutate({ verb: 'email' })} disabled={action.isPending}>Email</Button>}
        {status === 'P' && can('sales.cancel_salesinvoice') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel invoice</Button>}
        {editable && <Button icon={RiSaveLine} onClick={() => { setNotice(''); setPostError(null); save.mutate() }} disabled={save.isPending}>Save draft (Ctrl+S)</Button>}
        {editable && can('sales.post_salesinvoice') && (
          <Button tone="primary" icon={RiSendPlaneLine} onClick={() => { setPostError(null); void saveAndPost() }} disabled={save.isPending}>Save & post</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {preview.error && editable && <Notice tone="warning">Totals preview: {(preview.error as Error).message}</Notice>}

      <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card title="Customer" icon={RiUser3Line} description="Buyer, consignee and place of supply">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Customer" error={fieldError(err, 'party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`}
                    onChange={(pid) => set({ party: pid ?? undefined, ship_to: null, place_of_supply: null, order: null })} aria-label="Customer" />
                </Field>
                {party.data && (
                  <div className="-mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-bg-weak-50 px-3 py-2 text-paragraph-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200 sm:col-span-2">
                    <span className="font-mono text-text-strong-950">{party.data.gstin || party.data.registration_display}</span>
                    <span aria-hidden>·</span>
                    <span>{party.data.city}, {party.data.state_name}</span>
                    <span aria-hidden>·</span>
                    <span>credit {party.data.credit_days} days</span>
                    {party.data.vendor_code && <><span aria-hidden>·</span><span>vendor code {party.data.vendor_code}</span></>}
                  </div>
                )}
                <Field label="Ship to (consignee)" error={fieldError(err, 'ship_to')}>
                  <Select value={form.ship_to ?? ''} placeholder="Same as buyer" onChange={(v) => set({ ship_to: v ? Number(v) : null, place_of_supply: null })}
                    options={(party.data?.addresses ?? []).map((a) => ({ value: a.id!, label: `${a.name}, ${a.city}` }))} />
                </Field>
                <Field label="Place of supply" hint={preview.data ? `${preview.data.supply_kind === 'INTRA' ? 'CGST + SGST' : preview.data.supply_kind === 'INTER' ? 'IGST' : 'No tax'}` : undefined}>
                  <Select value={form.place_of_supply ?? ''} placeholder="Auto (from consignee / buyer)" onChange={(v) => set({ place_of_supply: v ? Number(v) : null })}
                    options={(states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))} />
                </Field>
                <Field label="Customer PO no."><TextInput value={form.customer_po_no} onChange={(v) => set({ customer_po_no: v })} /></Field>
                <Field label="PO date"><TextInput type="date" value={form.customer_po_date} onChange={(v) => set({ customer_po_date: v || null })} /></Field>
              </FormGrid>
            </Card>

            <Card title="Invoice details" icon={RiFileTextLine} description="Series, date and tax treatment">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Series" error={fieldError(err, 'series')}>
                  <Select value={form.series ?? ''} onChange={(v) => set({ series: Number(v) })}
                    options={(series.data ?? []).map((s) => ({ value: s.id, label: !form.number ? `${s.code} — next ${s.preview}` : s.code }))} />
                </Field>
                <Field label="Invoice no."><TextInput value={form.number || '(on posting)'} readOnly /></Field>
                <Field label="Date" error={fieldError(err, 'date')}>
                  <TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} />
                </Field>
                <Field label="Invoice type" error={fieldError(err, 'invoice_type')}>
                  <Select value={form.invoice_type ?? ''} placeholder={`Auto${preview.data ? ` (${preview.data.invoice_type})` : ''}`} options={INVOICE_TYPES}
                    onChange={(v) => set({ invoice_type: v })} />
                </Field>
                <Field label="Dispatch from" error={fieldError(err, 'location')}>
                  <Select value={form.location ?? ''} onChange={(v) => set({ location: Number(v) })}
                    options={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: `${l.code} - ${l.name}` }))} />
                </Field>
                <div className="flex flex-wrap items-end gap-x-5 gap-y-2 pb-1.5">
                  <Checkbox label="Reverse charge" checked={Boolean(form.reverse_charge)} onChange={(v) => set({ reverse_charge: v })} />
                  <Checkbox label="Job work invoice" checked={Boolean(form.job_work)} onChange={(v) => set({ job_work: v })} />
                </div>
              </FormGrid>
            </Card>
          </div>

          <Card title="Transport & e-way bill" icon={RiTruckLine} description="Needed on the e-way bill generated with the e-invoice">
            <FormGrid>
              <Field label="Transporter"><TextInput value={form.transporter_name} onChange={(v) => set({ transporter_name: v })} /></Field>
              <Field label="Transporter GSTIN / ID"><TextInput value={form.transporter_gstin} maxLength={15} onChange={(v) => set({ transporter_gstin: v.toUpperCase() })} /></Field>
              <Field label="Mode">
                <Select value={form.transport_mode ?? '1'} onChange={(v) => set({ transport_mode: v })}
                  options={[{ value: '1', label: 'Road' }, { value: '2', label: 'Rail' }, { value: '3', label: 'Air' }, { value: '4', label: 'Ship' }]} />
              </Field>
              <Field label="Vehicle no."><TextInput value={form.vehicle_no} maxLength={15} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
              <Field label="Driver name"><TextInput value={form.driver_name} maxLength={60} onChange={(v) => set({ driver_name: v })} /></Field>
              <Field label="Distance (km)" hint="Needed for the e-way bill"><TextInput type="number" value={form.distance_km || ''} placeholder="0" onChange={(v) => set({ distance_km: Number(v) || 0 })} /></Field>
              <Field label="LR no."><TextInput value={form.lr_no} onChange={(v) => set({ lr_no: v })} /></Field>
              <Field label="Removal date & time"><TextInput type="datetime-local" value={form.removal_at?.slice(0, 16)} onChange={(v) => set({ removal_at: v || null })} /></Field>
              <Field label="Packages"><TextInput type="number" value={form.packages || ''} placeholder="0" onChange={(v) => set({ packages: Number(v) || 0 })} /></Field>
              <Field label="Gross weight (kg)"><TextInput type="number" step="any" value={form.gross_weight_kg} onChange={(v) => set({ gross_weight_kg: v })} /></Field>
            </FormGrid>
          </Card>
        </fieldset>

        <Card
          title="Items"
          icon={RiShoppingCart2Line}
          bodyClassName="p-3"
          actions={editable && form.party ? <Button size="xsmall" icon={RiFileList3Line} onClick={() => setPicking(true)}>Fill from customer order</Button> : undefined}
        >
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          <LinesGrid lines={form.lines} onChange={(lines) => set({ lines })} readOnly={!editable} computed={computed}
            party={form.party} date={form.date} showCustomerCode />
        </Card>

        {form.job_work && invoice.data && (
          <JobWorkAnnexure invoice={invoice.data} editable={editable} dirty={dirty}
            onChanged={(saved) => {
              queryClient.setQueryData(['/sales/invoices', id], saved)
              void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
              setNotice('Challans changed. The job work annexure shows the challans this invoice now sends parts back against.')
            }} />
        )}

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-6">
            <Card title="Charges & remarks" icon={RiStickyNoteLine}>
              <FormGrid as="fieldset" disabled={!editable} className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Freight & cartage (₹)" hint="Taxed at the highest item rate">
                  <TextInput type="number" step="any" value={form.freight_amount} onChange={(v) => set({ freight_amount: v })} />
                </Field>
                <Field label="TCS %"><TextInput type="number" step="any" value={form.tcs_rate} onChange={(v) => set({ tcs_rate: v })} /></Field>
                <Field label="Remarks" wide><TextInput value={form.remarks} maxLength={300} onChange={(v) => set({ remarks: v })} /></Field>
              </FormGrid>
            </Card>
            {invoice.data && status === 'P' && (invoice.data.job_work || !einv || invoice.data.lines.every((l) => String(l.hsn_code ?? '').startsWith('99'))) && (
              <InvoiceEwayBills invoiceId={invoice.data.id} />
            )}
            {posted.length > 0 && (
              <Card title="Posting" icon={RiTimeLine}>
                <Facts items={posted} />
              </Card>
            )}
            {einv && (
              <Card title="E-invoice & e-way bill" icon={RiQrCodeLine} actions={<StatusBadge status={einv.status} label={einv.status.toLowerCase()} />}>
                <div className="flex flex-col gap-2 rounded-xl bg-bg-weak-50 p-4 text-paragraph-sm ring-1 ring-inset ring-stroke-soft-200">
                  {einv.irn && <p className="break-all font-mono text-paragraph-xs text-text-strong-950"><span className="text-text-sub-600">IRN</span> {einv.irn}</p>}
                  {einv.ack_no && <p className="text-paragraph-xs">Ack {einv.ack_no} · {dateTime(einv.ack_date)}</p>}
                  {invoice.data && <EwayBillPanel einv={einv} invoice={invoice.data} onChanged={() => void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', id] })} />}
                  {einv.status === 'PENDING' && <p className="text-paragraph-xs text-text-sub-600">Queued. The background worker generates it within a minute.</p>}
                  {einv.error && <p className="text-paragraph-xs text-error-base">{einv.error}</p>}
                  {(einv.status === 'FAILED' || einv.status === 'PENDING') && can('gst.retry_einvoice') && (
                    <div className="no-print pt-1">
                      <Button size="xsmall" icon={RiRefreshLine} onClick={() => retry.mutate()} disabled={retry.isPending}>{retry.isPending ? 'Generating…' : 'Generate now'}</Button>
                    </div>
                  )}
                </div>
              </Card>
            )}
          </div>
          <Card title="Totals" icon={RiCalculatorLine} description={editable && preview.data ? 'Live preview of the draft' : undefined}>
            <Totals t={totals} />
          </Card>
        </div>
      </div>

      {cancelling && (
        <ReasonDialog title="Cancel this invoice?" busy={action.isPending} onClose={() => setCancelling(false)}
          onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />
      )}
      {picking && form.party && <OrderPicker party={form.party} onClose={() => setPicking(false)} onPick={addOrderLines} />}
    </div>
  )
}

/** The customer's 57F4 challans this invoice sends parts back against (printed as the "Job work only" annexure). */
function JobWorkAnnexure({ invoice, editable, dirty, onChanged }: {
  invoice: SalesInvoice; editable: boolean; dirty: boolean; onChanged: (saved: SalesInvoice) => void
}) {
  const rows = invoice.annexure ?? []
  const goods = rows.reduce((sum, r) => sum + Number(r.value), 0)
  const [picking, setPicking] = useState(false)
  const canPick = editable && (rows.length > 0 || (invoice.job_work_short ?? []).length > 0)
  return (
    <Card title="Job work annexure" icon={RiInboxArchiveLine}
      description={!editable ? "Customer's challans this invoice returns parts against"
        : dirty && canPick ? 'Save the draft first to change the challans'
          : 'Matched to the oldest open challans when you save the draft. Change them if other parts went back.'}
      actions={canPick ? (
        <Button size="xsmall" icon={RiArrowLeftRightLine} disabled={dirty} onClick={() => setPicking(true)}>Change challans</Button>
      ) : undefined}>
      {picking && (
        <ChallanPicker invoiceId={invoice.id} onClose={() => setPicking(false)}
          onSaved={(saved) => { setPicking(false); onChanged(saved) }} />
      )}
      {(invoice.job_work_short ?? []).map((s) => (
        <Notice key={s.line_no} tone="warning">
          Line {s.line_no}: {qty(s.missing_qty)} {s.item_code} is more than is left on the customer's challans. The invoice can't be posted until the
          challan is received at the gate (job work receipt) or the quantity is reduced.
        </Notice>
      ))}
      {rows.length === 0 ? <p className="py-4 text-center text-paragraph-sm text-text-sub-600">{editable ? 'Save the draft to match the lines to challans.' : 'No challans matched.'}</p> : (
        <Table dense>
          <thead><tr>
            <Th>57F4 no. / date</Th><Th>Receipt</Th><Th>Item</Th><Th align="right">Received</Th><Th align="right">Received value</Th>
            <Th align="right">Sent before</Th><Th align="right">This invoice</Th><Th align="right">Value</Th><Th align="right">Balance</Th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <Tr key={`${r.receipt_line}-${r.invoice_line_no}`}>
                <Td className="whitespace-nowrap">
                  {r.f57_no} <span className="text-paragraph-xs text-text-sub-600">{fmtDate(r.f57_date)}</span>
                  {r.chosen && <span className="ml-2 text-paragraph-xs font-medium text-primary-base">picked by hand</span>}
                </Td>
                <Td className="whitespace-nowrap">{r.receipt_number}</Td>
                <Td>{r.item_code} <span className="text-paragraph-xs text-text-sub-600">{r.uom}</span></Td>
                <Td align="right">{qty(r.received_qty)}</Td>
                <Td align="right">{money(r.received_value)}</Td>
                <Td align="right">{qty(r.previous_qty)}</Td>
                <Td align="right" strong>{qty(r.qty)}</Td>
                <Td align="right">{money(r.value)}</Td>
                <Td align="right">{qty(r.balance_qty)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {rows.length > 0 && (
        <p className="mt-3 px-2 text-paragraph-xs text-text-sub-600">
          Value of the customer's parts sent back: <span className="font-medium text-text-strong-950">₹ {money(goods)}</span>
          {invoice.grand_total && <> · e-way bill value (parts + this invoice): <span className="font-medium text-text-strong-950">₹ {money(goods + Number(invoice.grand_total))}</span></>}
        </p>
      )}
    </Card>
  )
}

type Money = string | undefined
export interface TotalsData {
  taxable_value?: Money
  freight_amount?: Money
  cgst_amount?: Money
  sgst_amount?: Money
  igst_amount?: Money
  cess_amount?: Money
  tcs_amount?: Money
  round_off?: Money
  grand_total?: Money
}

export function Totals({ t }: { t?: TotalsData }) {
  if (!t) return <p className="py-4 text-center text-paragraph-sm text-text-sub-600">Totals appear as you add items.</p>
  const freight = Number(t.freight_amount ?? 0)
  const rows: [string, string | undefined, boolean?][] = [
    ['Taxable value', String(Number(t.taxable_value ?? 0) - freight)],
    ...(freight ? [['Freight & cartage', t.freight_amount] as [string, string]] : []),
    ['CGST', t.cgst_amount],
    ['SGST', t.sgst_amount],
    ['IGST', t.igst_amount],
    ...(Number(t.cess_amount) ? [['Cess', t.cess_amount] as [string, string]] : []),
    ...(Number(t.tcs_amount) ? [['TCS', t.tcs_amount] as [string, string]] : []),
    ['Round off', t.round_off],
    ['Grand total', t.grand_total, true],
  ]
  return (
    <dl className="m-0">
      {rows.map(([label, value, strong]) => (
        <div
          key={label}
          className={cn(
            'flex items-baseline justify-between gap-4 py-1.5 text-paragraph-sm',
            strong && 'mt-2 border-t border-stroke-soft-200 pt-3 text-label-lg text-text-strong-950',
          )}
        >
          <dt className={strong ? '' : 'text-text-sub-600'}>{label}</dt>
          <dd className="m-0 tabular-nums text-text-strong-950">{strong ? `₹ ${money(value)}` : money(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

const thousandths = (v: string | number | undefined) => Math.round(Number(v || 0) * 1000)

/** Pick which of the customer's challans this draft sends each item's parts back against. */
function ChallanPicker({ invoiceId, onClose, onSaved }: { invoiceId: number; onClose: () => void; onSaved: (saved: SalesInvoice) => void }) {
  const url = `/sales/invoices/${invoiceId}/job-work-challans/`
  const options = useQuery({ queryKey: ['job-work-challans', invoiceId], queryFn: () => api<JobWorkChallanOption[]>(url), gcTime: 0 })
  const [picks, setPicks] = useState<Record<string, string>>({})
  const key = (item: number, line: number) => `${item}-${line}`
  useEffect(() => {
    const next: Record<string, string> = {}
    for (const o of options.data ?? []) for (const c of o.challans) next[key(o.item, c.receipt_line)] = thousandths(c.taken) ? String(Number(c.taken)) : ''
    setPicks(next)
  }, [options.data])
  const items = options.data ?? []
  const picked = (o: JobWorkChallanOption) => o.challans.reduce((sum, c) => sum + thousandths(picks[key(o.item, c.receipt_line)]), 0)
  const changed = (o: JobWorkChallanOption) => o.challans.some((c) => thousandths(picks[key(o.item, c.receipt_line)]) !== thousandths(c.taken))
  const allMatch = items.length > 0 && items.every((o) => picked(o) === thousandths(o.qty))

  const save = useMutation({
    mutationFn: async () => {
      let saved: SalesInvoice | undefined
      for (const o of items.filter(changed)) {
        const list = o.challans
          .map((c) => ({ receipt_line: c.receipt_line, qty: picks[key(o.item, c.receipt_line)] || '0' }))
          .filter((p) => Number(p.qty) > 0)
        saved = await api<SalesInvoice>(url, { method: 'POST', json: { item: o.item, picks: list } })
      }
      return saved
    },
    onSuccess: (saved) => (saved ? onSaved(saved) : onClose()),
  })
  const reset = useMutation({
    mutationFn: (item: number) => api<SalesInvoice>(url, { method: 'POST', json: { item, picks: null } }),
    onSuccess: onSaved,
  })

  return (
    <Modal
      title="Change challans"
      description="Type how many pieces go back against each challan. The system filled in the oldest challans first."
      icon={RiArrowLeftRightLine}
      wide
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button tone="primary" icon={RiSaveLine} disabled={!allMatch || !items.some(changed) || save.isPending} onClick={() => save.mutate()}>
            Use these challans
          </Button>
        </>
      }
    >
      <ErrorBanner error={options.error ?? save.error ?? reset.error} />
      {options.isLoading ? <Loading /> : items.length === 0 ? (
        <p className="py-10 text-center text-paragraph-sm text-text-sub-600">No parts on this invoice to match to challans.</p>
      ) : items.map((o) => {
        const done = picked(o)
        const need = thousandths(o.qty)
        return (
          <div key={o.item} className="mb-6 last:mb-0">
            <div className="mb-2 flex flex-wrap items-center gap-3 px-1">
              <p className="text-paragraph-sm text-text-strong-950">
                <span className="font-medium">{o.item_code}</span> {o.item_name}: this invoice sends back <span className="font-medium">{qty(o.qty)}</span> {o.uom}
              </p>
              {o.chosen && (
                <Button size="xsmall" className="ml-auto" disabled={reset.isPending} onClick={() => reset.mutate(o.item)}>Back to oldest first</Button>
              )}
            </div>
            <Table dense>
              <thead><tr>
                <Th>57F4 no. / date</Th><Th>Receipt</Th><Th align="right">Received</Th><Th align="right">Left on challan</Th><Th align="right">Send back now</Th>
              </tr></thead>
              <tbody>
                {o.challans.map((c) => {
                  const k = key(o.item, c.receipt_line)
                  const over = thousandths(picks[k]) > thousandths(c.balance_qty)
                  return (
                    <Tr key={c.receipt_line} selected={thousandths(picks[k]) > 0}>
                      <Td className="whitespace-nowrap">{c.f57_no} <span className="text-paragraph-xs text-text-sub-600">{fmtDate(c.f57_date)}</span></Td>
                      <Td className="whitespace-nowrap">{c.receipt_number}</Td>
                      <Td align="right">{qty(c.received_qty)}</Td>
                      <Td align="right">{qty(c.balance_qty)}</Td>
                      <Td align="right">
                        <TextInput aria-label={`Send back from challan ${c.f57_no}`} size="xsmall" align="right" className="ml-auto w-28" type="number"
                          step="any" min="0" hasError={over} value={picks[k] ?? ''} onChange={(v) => setPicks((p) => ({ ...p, [k]: v }))} />
                      </Td>
                    </Tr>
                  )
                })}
                {o.challans.length === 0 && (
                  <tr><Td colSpan={5} className="py-6 text-center text-text-sub-600">This customer has no open challans for this item.</Td></tr>
                )}
              </tbody>
            </Table>
            <p className={cn('mt-2 px-1 text-paragraph-xs', done === need ? 'text-success-base' : 'text-error-base')}>
              Picked {qty(String(done / 1000))} of {qty(o.qty)}
              {done !== need && (done < need ? ` · ${qty(String((need - done) / 1000))} more to pick` : ` · ${qty(String((done - need) / 1000))} too many`)}
            </p>
          </div>
        )
      })}
    </Modal>
  )
}

function OrderPicker({ party, onClose, onPick }: { party: number; onClose: () => void; onPick: (rows: PendingOrderLine[]) => void }) {
  const pending = useQuery({
    queryKey: ['pending-lines', party],
    queryFn: () => api<PendingOrderLine[]>(`/sales/orders/pending-lines/?party=${party}`),
  })
  const [chosen, setChosen] = useState<Set<number>>(new Set())
  const rows = pending.data ?? []
  return (
    <Modal
      title="Pending customer order lines"
      description="Tick the balances to bill on this invoice."
      icon={RiFileList3Line}
      wide
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button tone="primary" icon={RiAddLine} disabled={!chosen.size} onClick={() => onPick(rows.filter((r) => chosen.has(r.order_line)))}>
            Add {chosen.size || ''} line{chosen.size === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <ErrorBanner error={pending.error} />
      {pending.isLoading ? <Loading /> : rows.length === 0 ? <p className="py-10 text-center text-paragraph-sm text-text-sub-600">No open order lines for this customer.</p> : (
        <Table dense>
          <thead><tr><Th className="w-8" /><Th>Order</Th><Th>PO</Th><Th>Item</Th><Th align="right">Ordered</Th><Th align="right">Balance</Th><Th align="right">Rate</Th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Tr key={r.order_line} selected={chosen.has(r.order_line)}>
                <Td>
                  <ACheckbox.Root aria-label={`Select ${r.item_code}`} checked={chosen.has(r.order_line)}
                    onCheckedChange={(v) => {
                      const next = new Set(chosen)
                      if (v === true) next.add(r.order_line)
                      else next.delete(r.order_line)
                      setChosen(next)
                    }} />
                </Td>
                <Td className="whitespace-nowrap">{r.order_number} <span className="text-paragraph-xs text-text-sub-600">{fmtDate(r.order_date)}</span></Td>
                <Td>{r.customer_po_no}</Td>
                <Td>{r.item_code} - {r.item_name}</Td>
                <Td align="right">{r.open_ended ? 'Open' : qty(r.ordered_qty)}</Td>
                <Td align="right" strong>{r.open_ended ? 'No limit' : qty(r.balance_qty)}</Td>
                <Td align="right">{money(r.rate)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Modal>
  )
}
