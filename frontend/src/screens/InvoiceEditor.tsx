import {
  RiAddLine, RiArrowLeftLine, RiCalculatorLine, RiCloseCircleLine, RiFileList3Line, RiFileTextLine, RiInboxArchiveLine, RiMailSendLine, RiPrinterLine,
  RiQrCodeLine, RiReceiptLine, RiSaveLine, RiSendPlaneLine, RiShoppingCart2Line, RiStickyNoteLine, RiTimeLine,
  RiTruckLine, RiUser3Line, RiCheckLine, RiLockLine, RiArrowDownSLine, RiRouteLine, RiSteering2Line, RiShieldCheckLine, RiArrowRightLine, RiMapPin2Line,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ApiError, openFile, type Page } from '../api/client'
import type { DocLine, EwayPlace, Location, NumberSeries, Party, PendingOrderLine, Preview, SalesInvoice } from '../api/types'
import { useSession } from '../auth/session'
import { blankLine, LinesGrid } from '../components/LinesGrid'
import { Lookup } from '../components/Lookup'
import { useStates } from '../components/MasterScreen'
import { EwayBillPanel } from './EwayBill'
import { InvoiceEwayBills } from './EwayBills'
import * as ACheckbox from '../alignui/checkbox'
import {
  Button, ButtonLink, Card, Checkbox, cn, ErrorBanner, Facts, Field, fieldError, FormGrid, Loading, Modal, Notice, PageHeader, ReasonDialog, Select, TextArea,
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

const POSTED_NOTE = 'Bill posted. Stock, accounts and the receivable are updated. Next: transport, then the IRN.'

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

/** The job work series when the bill is job work (code BJ or JW, or "job" in its name), else the default series. */
function seriesFor(list: NumberSeries[] | undefined, jobWork: boolean) {
  if (!list?.length) return undefined
  const isJob = (s: NumberSeries) => s.code === 'BJ' || s.code === 'JW' || /job/i.test(s.name)
  const job = list.find(isJob)
  const normal = list.find((s) => s.is_default && !isJob(s)) ?? list.find((s) => !isJob(s))
  return (jobWork ? job ?? normal : normal ?? job)?.id
}

/** Where goods leave from: the last place this person chose, else the despatch store, else the first location. */
function defaultLocation(list: Location[], saved: string | null) {
  return list.find((l) => String(l.id) === saved)?.id
    ?? list.find((l) => /despatch|dispatch|finished/i.test(l.name))?.id
    ?? list[0]?.id
}

export function InvoiceEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can, company } = useSession()
  const states = useStates()
  const locationKey = `erp.invoice.location.${company?.id ?? ''}`
  const [form, setForm] = useState<Form>(blank)
  const [cancelling, setCancelling] = useState(false)
  const [picking, setPicking] = useState(false)
  const [notice, setNotice] = useState('')
  const [postError, setPostError] = useState<unknown>(null)
  // Which stage tab is open: the bill, its transport, or its IRN. Posting moves on to transport.
  const [stage, setStage] = useState<Stage>('bill')

  const invoice = useQuery({
    queryKey: ['/sales/invoices', id],
    queryFn: () => api<SalesInvoice>(`/sales/invoices/${id}/`),
    enabled: !isNew,
  })
  // A posted bill opens on the first stage that is not finished yet.
  const [opened, setOpened] = useState<string | null>(null)
  if (invoice.data && opened !== id) {
    setOpened(id ?? null)
    const inv = invoice.data
    if (inv.status === 'P') setStage(!transportDone(inv) && !irnMade(inv) ? 'transport' : inv.einvoice?.status === 'PENDING' || inv.einvoice?.status === 'FAILED' ? 'irn' : 'bill')
  }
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
    setForm((f) => ({ ...f, job_work: jobWork, series: seriesFor(series.data, jobWork) ?? f.series }))
  }, [isNew, openChallans.data, series.data])

  useEffect(() => {
    if (invoice.data) setForm({ ...invoice.data, lines: invoice.data.lines })
  }, [invoice.data])
  useEffect(() => {
    if (!isNew) return
    setForm((f) => ({
      ...f,
      series: f.series ?? series.data?.find((s) => s.is_default)?.id ?? series.data?.[0]?.id,
      location: f.location ?? defaultLocation(locations.data?.results ?? [], localStorage.getItem(locationKey)),
    }))
  }, [isNew, series.data, locations.data, locationKey])

  const status = invoice.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('sales.add_salesinvoice') : can('sales.change_salesinvoice'))
  // Fields changed since the last failed save: their server error is out of date, so it is hidden.
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set())
  const set = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }))
    setEdited((s) => new Set([...s, ...Object.keys(patch)]))
  }
  const lastBill = useQuery({
    queryKey: ['/sales/invoices', 'last-of', form.party],
    queryFn: () => api<Page<SalesInvoice>>(`/sales/invoices/?party=${form.party}&status=P&ordering=-date&page_size=1`),
    enabled: Boolean(form.party) && status === 'D',
  })
  const last = lastBill.data?.results[0]
  const lastHadCharges = Boolean(last && (Number(last.freight_amount) > 0 || Number(last.tcs_rate) > 0))
  const hasCharges = Number(form.freight_amount) > 0 || Number(form.tcs_rate) > 0
  const [chargesOpen, setChargesOpen] = useState<boolean | null>(null)
  const showCharges = chargesOpen ?? (hasCharges || lastHadCharges)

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
      if (verb === 'post') setStage('transport')
      setNotice(
        verb === 'post'
          ? POSTED_NOTE
          : verb === 'cancel'
            ? 'Invoice cancelled.'
            : 'Invoice emailed.',
      )
    },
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
          setNotice(POSTED_NOTE)
          setStage('transport')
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

  const err = save.error ?? action.error ?? postError
  useEffect(() => setEdited(new Set()), [err])
  if (!isNew && invoice.isLoading) return <Loading />
  const fe = (name: keyof Form) => (edited.has(name) ? undefined : fieldError(err, name))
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
        description={status === 'D' ? 'Make the bill and post it. Transport and the IRN open as the next tabs.' : 'GST tax invoice: the bill, its transport and its IRN.'}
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

      <StageTabs stage={stage} onChange={setStage} invoice={status === 'P' ? invoice.data ?? null : null} />

      {stage === 'bill' && <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-stretch gap-6 lg:grid-cols-2">
            <Card title="Customer" icon={RiUser3Line} description="Buyer, consignee and place of supply" className="h-full">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Customer" error={fe('party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`}
                    onChange={(pid) => { setChargesOpen(null); set({ party: pid ?? undefined, ship_to: null, place_of_supply: null, order: null }) }} aria-label="Customer" />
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
                <Field label="Ship to (consignee)" error={fe('ship_to')}>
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

            <Card title="Invoice details" icon={RiFileTextLine} description="Series, date and tax treatment" className="h-full">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Series" error={fe('series')}>
                  <Select value={form.series ?? ''} onChange={(v) => set({ series: Number(v) })}
                    options={(series.data ?? []).map((s) => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
                </Field>
                <Field label="Invoice no." hint={form.number ? undefined : 'Given when the bill is posted'}>
                  <div className="flex h-9 min-w-0 items-center overflow-hidden whitespace-nowrap rounded-lg bg-bg-weak-50 px-3 text-paragraph-sm tabular-nums ring-1 ring-inset ring-stroke-soft-200">
                    {form.number ? <span className="text-text-strong-950">{form.number}</span> : <span className="truncate text-text-soft-400">{(series.data ?? []).find((x) => x.id === form.series)?.preview ?? '—'}</span>}
                  </div>
                </Field>
                <Field label="Date" error={fe('date')}>
                  <TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} />
                </Field>
                <Field label="Invoice type" error={fe('invoice_type')}>
                  <Select value={form.invoice_type ?? ''} placeholder={`Auto${preview.data ? ` (${preview.data.invoice_type})` : ''}`} options={INVOICE_TYPES}
                    onChange={(v) => set({ invoice_type: v })} />
                </Field>
                <Field label="Dispatch from" error={fe('location')}>
                  <Select value={form.location ?? ''} onChange={(v) => { localStorage.setItem(locationKey, v); set({ location: Number(v) }) }}
                    options={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: `${l.code} - ${l.name}` }))} />
                </Field>
                <div className="flex flex-col gap-2 rounded-lg bg-bg-weak-50 px-3 py-2.5 ring-1 ring-inset ring-stroke-soft-200 sm:col-span-2">
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                    <Checkbox label="Reverse charge" checked={Boolean(form.reverse_charge)} onChange={(v) => set({ reverse_charge: v })} />
                    <Checkbox label="Job work invoice" checked={Boolean(form.job_work)}
                      onChange={(v) => set({ job_work: v, ...(editable ? { series: seriesFor(series.data, v) ?? form.series } : {}) })} />
                  </div>
                  {isNew && form.party && openChallans.data && (
                    <p className="text-paragraph-xs text-text-sub-600">
                      {openChallans.data.length > 0
                        ? `${form.job_work ? 'Ticked because this' : 'This'} customer has ${openChallans.data.length} open 57F4 challan${openChallans.data.length === 1 ? '' : 's'}.`
                        : 'No open 57F4 challans for this customer.'}
                    </p>
                  )}
                </div>
              </FormGrid>
            </Card>
          </div>

        </fieldset>

        <Card
          title="Items"
          icon={RiShoppingCart2Line}
          bodyClassName="p-3"
          actions={editable && form.party ? <Button size="xsmall" icon={RiFileList3Line} onClick={() => setPicking(true)}>Fill from customer order</Button> : undefined}
        >
          {fe('lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fe('lines')}</p>}
          {editable && !form.party && form.lines.some((l) => l.item) && (
            <Notice tone="warning">Pick the customer first. GST, taxable value and totals are worked out from the customer's state.</Notice>
          )}
          <LinesGrid lines={form.lines} onChange={(lines) => set({ lines })} readOnly={!editable} computed={computed}
            party={form.party} date={form.date} showCustomerCode />
        </Card>

        {form.job_work && invoice.data && <JobWorkAnnexure invoice={invoice.data} editable={editable} />}

        <div className="grid items-stretch gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-6">
            <ChargesCard open={showCharges} editable={editable} onToggle={() => setChargesOpen(!showCharges)}
              summary={chargesSummary(form, last, Boolean(form.party), lastBill.isSuccess)}>
              <FormGrid as="fieldset" disabled={!editable} className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Freight & cartage (₹)" hint="Taxed at the highest item rate">
                  <TextInput type="number" step="any" value={form.freight_amount} onChange={(v) => set({ freight_amount: v })} />
                </Field>
                <Field label="TCS %"><TextInput type="number" step="any" value={form.tcs_rate} onChange={(v) => set({ tcs_rate: v })} /></Field>
              </FormGrid>
            </ChargesCard>
            <Card title="Remarks" icon={RiStickyNoteLine} description="Printed on the bill" className="flex flex-1 flex-col" bodyClassName="flex flex-1 flex-col">
              <fieldset disabled={!editable} className="m-0 flex flex-1 flex-col border-0 p-0">
                <TextArea value={form.remarks} maxLength={300} rows={2} className="h-full flex-1 resize-none" placeholder="Anything to print on the bill, e.g. delivery instructions"
                  onChange={(v) => set({ remarks: v })} />
              </fieldset>
            </Card>
            {posted.length > 0 && (
              <Card title="Posting" icon={RiTimeLine}>
                <Facts items={posted} />
              </Card>
            )}
          </div>
          <Card title="Totals" icon={RiCalculatorLine} className="h-full" description={!editable ? 'As posted' : preview.data ? 'Live preview of the draft' : 'Updates as you add items'}>
            <Totals t={totals} />
          </Card>
        </div>
        {editable && (
          <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-bg-white-0/90 px-5 py-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 backdrop-blur">
            <div className="flex items-baseline gap-3 text-paragraph-sm text-text-sub-600">
              <span>{form.lines.filter((l) => l.item).length} line{form.lines.filter((l) => l.item).length === 1 ? '' : 's'}</span>
              <span aria-hidden>·</span>
              <span className="hidden sm:inline">Taxable <span className="tabular-nums text-text-strong-950">{money(totals?.taxable_value ?? 0)}</span></span>
              <span aria-hidden className="hidden sm:inline">·</span>
              <span className="hidden sm:inline">GST <span className="tabular-nums text-text-strong-950">{money(Number(totals?.cgst_amount ?? 0) + Number(totals?.sgst_amount ?? 0) + Number(totals?.igst_amount ?? 0))}</span></span>
              <span aria-hidden className="hidden sm:inline">·</span>
              <span>Grand total <strong className="text-label-lg tabular-nums text-text-strong-950">₹ {money(totals?.grand_total ?? 0)}</strong></span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button icon={RiSaveLine} onClick={() => { setNotice(''); setPostError(null); save.mutate() }} disabled={save.isPending}>Save draft</Button>
              {can('sales.post_salesinvoice') && (
                <Button tone="primary" icon={RiSendPlaneLine} onClick={() => { setPostError(null); void saveAndPost() }} disabled={save.isPending}>Save & post</Button>
              )}
            </div>
          </div>
        )}
      </div>}

      {invoice.data && status === 'P' && stage === 'transport' && (
        <TransportStep invoice={invoice.data} locked={irnMade(invoice.data)}
          onSaved={() => { void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', id] }); setStage('irn') }} />
      )}
      {invoice.data && status === 'P' && stage === 'irn' && (
        <IrnStep invoice={invoice.data} onChanged={() => void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', id] })} />
      )}

      {cancelling && (
        <ReasonDialog title="Cancel this invoice?" busy={action.isPending} onClose={() => setCancelling(false)}
          onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />
      )}
      {picking && form.party && <OrderPicker party={form.party} onClose={() => setPicking(false)} onPick={addOrderLines} />}
    </div>
  )
}

/** The customer's 57F4 challans this invoice sends parts back against (printed as the "Job work only" annexure). */
function JobWorkAnnexure({ invoice, editable }: { invoice: SalesInvoice; editable: boolean }) {
  const rows = invoice.annexure ?? []
  const goods = rows.reduce((sum, r) => sum + Number(r.value), 0)
  return (
    <Card title="Job work annexure" icon={RiInboxArchiveLine}
      description={editable ? 'Matched to the oldest open challans when you save the draft' : "Customer's challans this invoice returns parts against"}>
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
                <Td className="whitespace-nowrap">{r.f57_no} <span className="text-paragraph-xs text-text-sub-600">{fmtDate(r.f57_date)}</span></Td>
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

type ChargesForm = { freight_amount?: string; tcs_rate?: string; remarks?: string }

/** One line saying why the charges section is open or shut. */
function chargesSummary(f: ChargesForm, last: SalesInvoice | undefined, hasParty: boolean, lastLoaded: boolean) {
  const parts = [
    Number(f.freight_amount) > 0 && `Freight ₹ ${money(f.freight_amount)}`,
    Number(f.tcs_rate) > 0 && `TCS ${Number(f.tcs_rate)} %`,
  ].filter(Boolean)
  if (parts.length) return parts.join(' · ')
  if (!hasParty || !lastLoaded) return 'No freight or TCS'
  if (!last) return 'First bill for this customer'
  return Number(last.freight_amount) > 0
    ? `Last bill (${last.number}) had freight ₹ ${money(last.freight_amount)}`
    : `No freight on this customer's last bill (${last.number})`
}

function ChargesCard({ open, editable, onToggle, summary, children }: { open: boolean; editable: boolean; onToggle: () => void; summary: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className={cn('flex w-full items-center gap-3 rounded-2xl px-5 py-3.5 text-left hover:bg-bg-weak-50', open && 'rounded-b-none border-b border-stroke-soft-200')}>
        <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-bg-weak-50 ring-1 ring-inset ring-stroke-soft-200">
          <RiStickyNoteLine className="size-4 text-text-sub-600" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-label-md text-text-strong-950">Freight and TCS</h2>
          <p className="text-paragraph-xs text-text-sub-600">{summary}</p>
        </div>
        <span className="text-label-xs text-primary-base">{open ? 'Hide' : editable ? 'Add' : 'Show'}</span>
        <RiArrowDownSLine className={cn('size-5 text-text-sub-600 transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="p-5">{children}</div>}
    </section>
  )
}

export function Totals({ t }: { t?: TotalsData }) {
  const empty = !t
  t = t ?? ({ taxable_value: '0', cgst_amount: '0', sgst_amount: '0', igst_amount: '0', round_off: '0', grand_total: '0' } as TotalsData)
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
          <dd className={cn('m-0 tabular-nums', empty ? 'text-text-soft-400' : 'text-text-strong-950')}>{strong ? `₹ ${money(value)}` : money(value)}</dd>
        </div>
      ))}
      {empty && <p className="mt-2 text-paragraph-xs text-text-soft-400">Fills in once the customer and items are chosen.</p>}
    </dl>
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

/* ---------------------------------------------------------------- steps 2 and 3, after the bill is posted */

const MODES = [{ value: '1', label: 'Road' }, { value: '2', label: 'Rail' }, { value: '3', label: 'Air' }, { value: '4', label: 'Ship' }]

/** True when the IRN request will carry an e-way bill too (same rule as the server's e-invoice payload). */
function ewbWithIrn(inv: SalesInvoice) {
  const goods = inv.lines.some((l) => !String(l.hsn_code ?? '').startsWith('99'))
  return goods && !inv.job_work && (Number(inv.distance_km) > 0 || inv.distance_auto) && Boolean(inv.vehicle_no || inv.transporter_gstin || (inv.transport_mode !== '1' && inv.lr_no))
}

type Stage = 'bill' | 'transport' | 'irn'

/** Transport is complete when the e-way bill has what it needs: a vehicle (or transporter) and the distance. */
function transportDone(inv: SalesInvoice) {
  const conveyance = inv.transport_mode && inv.transport_mode !== '1' ? Boolean(inv.lr_no && inv.lr_date) : Boolean(inv.vehicle_no || inv.transporter_gstin)
  return conveyance && (Number(inv.distance_km) > 0 || inv.distance_auto)
}

function irnMade(inv: SalesInvoice) {
  return inv.einvoice?.status === 'GENERATED' || inv.einvoice?.status === 'CANCELLED'
}

/** The three stages of a bill as tabs at the top of the page. Transport and IRN open once the bill is posted. */
function StageTabs({ stage, onChange, invoice }: { stage: Stage; onChange: (s: Stage) => void; invoice: SalesInvoice | null }) {
  const einv = invoice?.einvoice
  const transportOk = Boolean(invoice && (transportDone(invoice) || irnMade(invoice)))
  const tabs: { key: Stage; label: string; note: string; done: boolean; open: boolean }[] = [
    { key: 'bill', label: 'Bill', note: invoice?.number || 'Not posted yet', done: Boolean(invoice), open: true },
    {
      key: 'transport', label: 'Transport & e-way bill', open: Boolean(invoice),
      note: !invoice ? 'Opens after posting the bill' : transportOk ? invoice.vehicle_no || 'Done' : 'To fill',
      done: transportOk,
    },
    {
      key: 'irn', label: 'IRN', open: transportOk,
      note: !invoice ? 'Opens after transport' : !transportOk ? 'Opens after transport' : einv ? (einv.status === 'GENERATED' ? 'Generated' : einv.status === 'PENDING' ? 'To generate' : einv.status.toLowerCase()) : 'Not needed',
      done: Boolean(invoice && transportOk && (irnMade(invoice) || !einv)),
    },
  ]
  return (
    <div role="tablist" aria-label="Stages of the bill" className="mb-6 grid gap-2 rounded-2xl bg-bg-white-0 p-2 ring-1 ring-inset ring-stroke-soft-200 sm:grid-cols-3">
      {tabs.map((t, i) => {
        const active = stage === t.key
        return (
          <button key={t.key} type="button" role="tab" aria-selected={active} disabled={!t.open} onClick={() => onChange(t.key)}
            title={t.open ? undefined : t.key === 'transport' ? 'Post the bill first' : 'Finish transport first'}
            className={cn('flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition',
              active ? 'bg-primary-alpha-10 ring-1 ring-inset ring-primary-base' : t.open ? 'hover:bg-bg-weak-50' : 'cursor-not-allowed opacity-50')}>
            <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-label-sm',
              t.done ? 'bg-success-base text-static-white' : active ? 'bg-primary-base text-static-white' : 'bg-bg-weak-50 text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200')}>
              {t.done ? <RiCheckLine className="size-4" /> : t.open ? i + 1 : <RiLockLine className="size-4" />}
            </span>
            <span className="min-w-0">
              <span className="block text-label-sm text-text-strong-950">{i + 1}. {t.label}</span>
              <span className="block truncate text-paragraph-xs text-text-sub-600">{t.note}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

type TransportForm = Pick<SalesInvoice, 'transporter_name' | 'transporter_gstin' | 'transport_mode' | 'vehicle_no' | 'driver_name' | 'driver_mobile' | 'distance_km' | 'distance_auto' | 'lr_no' | 'lr_date' | 'removal_at' | 'packages' | 'gross_weight_kg' | 'vehicle_type'>

type TransportPage = 'route' | 'vehicle' | 'check'
const TRANSPORT_PAGES: { key: TransportPage; label: string; note: string; icon: typeof RiRouteLine }[] = [
  { key: 'route', label: 'Route', note: 'From, to and distance (Part A)', icon: RiRouteLine },
  { key: 'vehicle', label: 'Vehicle', note: 'How the goods travel (Part B)', icon: RiSteering2Line },
  { key: 'check', label: 'Check and save', note: 'Validity and gate details', icon: RiShieldCheckLine },
]
/** Which page shows each field, so a server error opens the right page. */
const FIELD_PAGE: Record<string, TransportPage> = {
  route: 'route', distance_km: 'route', distance_auto: 'route',
  transport_mode: 'vehicle', vehicle_no: 'vehicle', vehicle_type: 'vehicle', transporter_gstin: 'vehicle', transporter_name: 'vehicle', lr_no: 'vehicle', lr_date: 'vehicle',
  driver_name: 'check', driver_mobile: 'check', packages: 'check', gross_weight_kg: 'check', removal_at: 'check',
}
const DOC_LABEL: Record<string, string> = { '1': 'LR no. (optional)', '2': 'Railway receipt (RR) no. *', '3': 'Airway bill no. *', '4': 'Bill of lading no. *' }

/** E-way bill validity: one day per 200 km (20 km for over dimensional cargo), part days count as a day. */
function validityDays(km: number, odc: boolean) {
  return km > 0 ? Math.ceil(km / (odc ? 20 : 200)) : 0
}

function Segmented<T extends string>({ value, options, onChange, disabled, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex overflow-hidden rounded-lg ring-1 ring-inset ring-stroke-soft-200">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={disabled} onClick={() => onChange(o.value)}
          className={cn('px-3.5 py-1.5 text-label-sm transition-colors', value === o.value ? 'bg-primary-alpha-10 text-primary-base' : 'text-text-sub-600 hover:bg-bg-weak-50')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

function PlaceBox({ title, place, note }: { title: string; place?: EwayPlace; note?: ReactNode }) {
  return (
    <div className="rounded-xl bg-bg-weak-50 p-3.5 ring-1 ring-inset ring-stroke-soft-200">
      <div className="mb-1 flex items-center gap-1.5 text-label-xs uppercase tracking-wide text-text-soft-400"><RiMapPin2Line className="size-3.5" />{title}</div>
      {place ? (
        <>
          <div className="text-label-sm text-text-strong-950">{place.name}</div>
          <div className="text-paragraph-xs text-text-sub-600">{[place.address, place.place].filter(Boolean).join(', ')}</div>
          <div className="mt-1 text-paragraph-xs">
            <span className={cn('font-mono', place.pincode ? 'text-text-strong-950' : 'text-error-base')}>{place.pincode || 'No PIN code'}</span>
            <span className="text-text-sub-600"> · {place.state}</span>
          </div>
        </>
      ) : <div className="text-paragraph-xs text-text-sub-600">—</div>}
      {note && <div className="mt-2 text-paragraph-xs text-text-sub-600">{note}</div>}
    </div>
  )
}

function TransportStep({ invoice, locked, onSaved }: { invoice: SalesInvoice; locked: boolean; onSaved: () => void }) {
  const { can } = useSession()
  const pick = (i: SalesInvoice): TransportForm => ({
    transporter_name: i.transporter_name, transporter_gstin: i.transporter_gstin, transport_mode: i.transport_mode || '1',
    vehicle_no: i.vehicle_no, driver_name: i.driver_name, driver_mobile: i.driver_mobile ?? '', distance_km: i.distance_km,
    distance_auto: Boolean(i.distance_auto), lr_no: i.lr_no, lr_date: i.lr_date, removal_at: i.removal_at, packages: i.packages,
    gross_weight_kg: i.gross_weight_kg, vehicle_type: i.vehicle_type || 'R',
  })
  const [form, setForm] = useState<TransportForm>(() => pick(invoice))
  useEffect(() => { setForm(pick(invoice)) }, [invoice])
  const [page, setPage] = useState<TransportPage>('route')
  const set = (patch: Partial<TransportForm>) => setForm((f) => ({ ...f, ...patch }))
  const editable = !locked && can('sales.change_salesinvoice')
  const route = invoice.eway_route
  const road = form.transport_mode === '1'

  // Vehicles this customer's goods went on lately: pick instead of typing.
  const recent = useQuery({
    queryKey: ['/sales/invoices', 'vehicles-of', invoice.party],
    queryFn: () => api<Page<SalesInvoice>>(`/sales/invoices/?party=${invoice.party}&status=P&ordering=-date&page_size=30`),
    enabled: editable,
  })
  const vehicles = [...new Set((recent.data?.results ?? []).map((r) => r.vehicle_no).filter(Boolean))].slice(0, 8)

  const save = useMutation({
    mutationFn: () => api<SalesInvoice>(`/sales/invoices/${invoice.id}/transport/`, {
      method: 'POST',
      json: { ...form, removal_at: form.removal_at || null, lr_date: form.lr_date || null, distance_km: form.distance_auto ? 0 : form.distance_km },
    }),
    onSuccess: onSaved,
    onError: (e) => {
      const fields = e instanceof ApiError ? Object.keys(e.fields) : []
      const first = TRANSPORT_PAGES.find((p) => fields.some((f) => FIELD_PAGE[f] === p.key))
      if (first) setPage(first.key)
    },
  })
  const err = save.error
  const pageHasError = (p: TransportPage) => Object.entries(FIELD_PAGE).some(([f, pg]) => pg === p && fieldError(err, f))
  const idx = TRANSPORT_PAGES.findIndex((p) => p.key === page)
  const days = validityDays(Number(form.distance_km), road && form.vehicle_type === 'O')
  const routeError = fieldError(err, 'route')

  return (
    <Card title="Transport & e-way bill" icon={RiTruckLine} bodyClassName="p-0"
      description={locked ? 'The IRN is made, so these details are fixed. Change the vehicle from the e-way bill on the IRN tab.' : 'Three short pages. Everything the e-way bill portal needs, checked before the IRN is sent.'}>
      <div className="grid gap-2 border-b border-stroke-soft-200 p-3 sm:grid-cols-3" role="tablist" aria-label="Transport pages">
        {TRANSPORT_PAGES.map((p, i) => {
          const active = p.key === page
          const bad = pageHasError(p.key)
          return (
            <button key={p.key} type="button" role="tab" aria-selected={active} onClick={() => setPage(p.key)}
              className={cn('flex items-center gap-3 rounded-xl px-3 py-2.5 text-left ring-1 ring-inset transition-colors',
                active ? 'bg-primary-alpha-10 ring-primary-base' : 'ring-transparent hover:bg-bg-weak-50')}>
              <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-label-sm',
                bad ? 'bg-error-lighter text-error-base' : i < idx ? 'bg-success-lighter text-success-base' : active ? 'bg-primary-base text-static-white' : 'bg-bg-weak-50 text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200')}>
                {i < idx && !bad ? <RiCheckLine className="size-4" /> : i + 1}
              </span>
              <span className="min-w-0">
                <span className="block text-label-sm text-text-strong-950">{p.label}</span>
                <span className="block truncate text-paragraph-xs text-text-sub-600">{bad ? 'Needs a fix' : p.note}</span>
              </span>
            </button>
          )
        })}
      </div>

      <div className="p-5">
        <ErrorBanner error={err instanceof ApiError && Object.keys(err.fields).some((f) => FIELD_PAGE[f]) ? null : err} />
        <fieldset disabled={!editable} className="m-0 min-w-0 border-0 p-0">
          {page === 'route' && (
            <div className="flex flex-col gap-4">
              {route && (
                <div className="flex flex-wrap gap-2">
                  {[['Supply', route.supply], ['Document', route.document], ['Transaction', route.transaction_label]].map(([k, v]) => (
                    <span key={k} className="rounded-lg bg-bg-weak-50 px-2.5 py-1 text-paragraph-xs ring-1 ring-inset ring-stroke-soft-200">
                      <span className="text-text-sub-600">{k}: </span><span className="text-text-strong-950">{v}</span>
                    </span>
                  ))}
                  <span className={cn('rounded-lg px-2.5 py-1 text-paragraph-xs', route.inter_state ? 'bg-primary-alpha-10 text-primary-base' : 'bg-bg-weak-50 text-text-sub-600')}>
                    {route.inter_state ? 'Inter-state' : 'Within the state'}
                  </span>
                </div>
              )}
              {routeError && <Notice tone="warning">{routeError}</Notice>}
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
                <PlaceBox title={`Dispatch from · ${route?.from_store ?? ''}`} place={route?.from}
                  note={route && !route.dispatch_from_store ? <>Sent as the registered office. If goods leave from another address, add it to store {route.from_store} in the <a className="text-primary-base underline" href="/masters/locations">locations master</a>.</> : undefined} />
                <RiArrowRightLine className="mx-auto hidden size-5 text-text-soft-400 md:block" aria-hidden />
                <PlaceBox title={route && route.transaction_type % 2 === 0 ? 'Ship to (consignee)' : 'Deliver to'} place={route?.to} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Distance (km) *" hint="Road distance between the two PIN codes. The portal allows up to 10% more." error={fieldError(err, 'distance_km')}>
                  <TextInput type="number" value={form.distance_auto ? '' : form.distance_km} disabled={form.distance_auto}
                    placeholder={form.distance_auto ? 'Worked out by the portal' : '0'} onChange={(v) => set({ distance_km: Number(v) || 0 })} />
                </Field>
                <div className="flex items-end pb-2">
                  <Checkbox label="Let the portal work out the distance from the PIN codes" checked={Boolean(form.distance_auto)}
                    onChange={(v) => set({ distance_auto: v })} />
                </div>
              </div>
            </div>
          )}

          {page === 'vehicle' && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <div className="flex items-center gap-2"><span className="text-label-sm text-text-sub-600">Mode</span>
                  <Segmented label="Mode" value={form.transport_mode as '1'} disabled={!editable}
                    options={MODES.map((m) => ({ value: m.value as '1', label: m.label }))}
                    onChange={(v) => set({ transport_mode: v, ...(v !== '1' ? { vehicle_type: 'R' } : {}) })} />
                </div>
                {road && (
                  <div className="flex items-center gap-2"><span className="text-label-sm text-text-sub-600">Vehicle type</span>
                    <Segmented label="Vehicle type" value={form.vehicle_type} disabled={!editable}
                      options={[{ value: 'R', label: 'Regular' }, { value: 'O', label: 'Over dimensional' }]}
                      onChange={(v) => set({ vehicle_type: v })} />
                  </div>
                )}
              </div>
              {fieldError(err, 'vehicle_type') && <p className="text-paragraph-xs text-error-base">{fieldError(err, 'vehicle_type')}</p>}
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                {road && (
                  <Field label="Vehicle no. *" hint={vehicles.length ? `Used for this customer: ${vehicles.slice(0, 3).join(', ')}` : 'Leave empty if the transporter will add it'} error={fieldError(err, 'vehicle_no')}>
                    <TextInput value={form.vehicle_no} maxLength={15} list={`vehicles-${invoice.id}`} placeholder="HR55AB1234"
                      onChange={(v) => set({ vehicle_no: v.toUpperCase().replace(/[^A-Z0-9]/g, '') })} />
                    <datalist id={`vehicles-${invoice.id}`}>{vehicles.map((v) => <option key={v} value={v} />)}</datalist>
                  </Field>
                )}
                <Field label={road ? 'Transporter GSTIN / ID' : 'Transporter GSTIN / ID (if any)'} hint="15 characters. Needed when a transporter carries the goods." error={fieldError(err, 'transporter_gstin')}>
                  <TextInput value={form.transporter_gstin} maxLength={15} onChange={(v) => set({ transporter_gstin: v.toUpperCase() })} />
                </Field>
                <Field label="Transporter name" error={fieldError(err, 'transporter_name')}>
                  <TextInput value={form.transporter_name} maxLength={100} onChange={(v) => set({ transporter_name: v })} />
                </Field>
                <Field label={DOC_LABEL[form.transport_mode] ?? 'Transport doc no.'} error={fieldError(err, 'lr_no')}>
                  <TextInput value={form.lr_no} maxLength={15} onChange={(v) => set({ lr_no: v })} />
                </Field>
                <Field label={road ? 'Doc date' : 'Doc date *'} error={fieldError(err, 'lr_date')}>
                  <TextInput type="date" value={form.lr_date ?? ''} onChange={(v) => set({ lr_date: v || null })} />
                </Field>
              </FormGrid>
            </div>
          )}

          {page === 'check' && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-4 rounded-xl bg-bg-weak-50 p-4 ring-1 ring-inset ring-stroke-soft-200">
                <RiTimeLine className="size-6 text-text-sub-600" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="text-label-md text-text-strong-950">
                    {form.distance_auto ? 'Validity worked out by the portal' : days ? `Valid for ${days} day${days === 1 ? '' : 's'}` : 'Give the distance to see the validity'}
                  </div>
                  <div className="text-paragraph-xs text-text-sub-600">
                    {road && form.vehicle_type === 'O' ? '20 km a day for over dimensional cargo.' : '200 km a day.'} A part day counts as a day; it ends at midnight.
                  </div>
                </div>
              </div>
              <dl className="m-0 grid gap-x-6 gap-y-2 text-paragraph-sm sm:grid-cols-2">
                {[
                  ['Route', route ? `${route.from.pincode || '?'} → ${route.to.pincode || '?'} · ${form.distance_auto ? 'auto' : `${form.distance_km} km`}` : '—'],
                  ['Transaction', route?.transaction_label ?? '—'],
                  ['Mode', `${MODES.find((m) => m.value === form.transport_mode)?.label ?? ''}${road && form.vehicle_type === 'O' ? ' · over dimensional' : ''}`],
                  ['Vehicle', road ? form.vehicle_no || (form.transporter_gstin ? 'Transporter will add' : '—') : form.lr_no || '—'],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 border-b border-stroke-soft-200 py-1.5"><dt className="text-text-sub-600">{k}</dt><dd className="m-0 text-right text-text-strong-950">{v}</dd></div>
                ))}
              </dl>
              <div>
                <div className="mb-2 text-label-sm text-text-strong-950">Gate details <span className="text-paragraph-xs text-text-sub-600">for your gate pass and print, not sent to the portal</span></div>
                <FormGrid className="lg:grid-cols-3 xl:grid-cols-3">
                  <Field label="Driver name" error={fieldError(err, 'driver_name')}><TextInput value={form.driver_name} maxLength={60} onChange={(v) => set({ driver_name: v })} /></Field>
                  <Field label="Driver mobile" error={fieldError(err, 'driver_mobile')}><TextInput value={form.driver_mobile} inputMode="tel" maxLength={14} placeholder="98xxxxxxxx" onChange={(v) => set({ driver_mobile: v })} /></Field>
                  <Field label="Removal date & time"><TextInput type="datetime-local" value={form.removal_at?.slice(0, 16)} onChange={(v) => set({ removal_at: v || null })} /></Field>
                  <Field label="Packages"><TextInput type="number" value={form.packages} onChange={(v) => set({ packages: Number(v) || 0 })} /></Field>
                  <Field label="Gross weight (kg)"><TextInput type="number" step="any" value={form.gross_weight_kg} onChange={(v) => set({ gross_weight_kg: v })} /></Field>
                </FormGrid>
              </div>
            </div>
          )}
        </fieldset>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-stroke-soft-200 pt-4">
          <Button icon={RiArrowLeftLine} onClick={() => setPage(TRANSPORT_PAGES[Math.max(0, idx - 1)].key)} className={idx === 0 ? 'invisible' : ''}>Back</Button>
          {page !== 'check' ? (
            <Button tone="primary" onClick={() => setPage(TRANSPORT_PAGES[idx + 1].key)}>Next: {TRANSPORT_PAGES[idx + 1].label}</Button>
          ) : editable ? (
            <Button tone="primary" icon={RiSaveLine} onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Checking…' : 'Save and go to IRN'}</Button>
          ) : null}
        </div>
      </div>
    </Card>
  )
}

function IrnStep({ invoice, onChanged }: { invoice: SalesInvoice; onChanged: () => void }) {
  const { can } = useSession()
  const einv = invoice.einvoice
  const generate = useMutation({
    mutationFn: () => api(`/gst/einvoices/${einv?.id}/retry/`, { method: 'POST' }),
    onSettled: onChanged,
  })
  const withEwb = ewbWithIrn(invoice)
  const services = invoice.lines.every((l) => String(l.hsn_code ?? '').startsWith('99'))
  return (
    <div>
      <Card title="IRN (e-invoice)" icon={RiQrCodeLine} actions={einv ? <StatusBadge status={einv.status} label={einv.status.toLowerCase()} /> : undefined}>
        {!einv && (
          <p className="text-paragraph-sm text-text-sub-600">No IRN is needed for this bill: e-invoicing is off for the company, or the buyer is unregistered (B2C).</p>
        )}
        {einv && (einv.status === 'PENDING' || einv.status === 'FAILED') && (
          <div className="flex flex-col gap-3">
            <p className="text-paragraph-sm text-text-sub-600">
              {withEwb
                ? `The IRN and the e-way bill will be made together, for vehicle ${invoice.vehicle_no || invoice.transporter_gstin} over ${invoice.distance_km} km.`
                : 'Only the IRN will be made. Without a vehicle and distance on the Transport tab, make the e-way bill after the IRN.'}
              {einv.status === 'PENDING' && ' If you leave this page, the IRN is made on its own in about half an hour.'}
            </p>
            {einv.error && <p className="text-paragraph-sm text-error-base">{einv.error}</p>}
            {can('gst.retry_einvoice') && (
              <div>
                <Button tone="primary" icon={RiQrCodeLine} onClick={() => generate.mutate()} disabled={generate.isPending}>
                  {generate.isPending ? 'Generating…' : withEwb ? 'Generate IRN and e-way bill' : 'Generate IRN'}
                </Button>
              </div>
            )}
          </div>
        )}
        {einv && (einv.status === 'GENERATED' || einv.status === 'CANCELLED') && (
          <div className="flex flex-col gap-2 rounded-xl bg-bg-weak-50 p-4 text-paragraph-sm ring-1 ring-inset ring-stroke-soft-200">
            {einv.irn && <p className="break-all font-mono text-paragraph-xs text-text-strong-950"><span className="text-text-sub-600">IRN</span> {einv.irn}</p>}
            {einv.ack_no && <p className="text-paragraph-xs">Ack {einv.ack_no} · {dateTime(einv.ack_date)}</p>}
            <EwayBillPanel einv={einv} invoice={invoice} onChanged={onChanged} />
          </div>
        )}
        {(invoice.job_work || !einv || services) && (
          <div className="mt-4"><InvoiceEwayBills invoiceId={invoice.id} /></div>
        )}
      </Card>
    </div>
  )
}
