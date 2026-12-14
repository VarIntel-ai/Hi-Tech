import {
  RiAddLine, RiArrowLeftLine, RiCalculatorLine, RiCloseCircleLine, RiFileList3Line, RiFileTextLine, RiInboxArchiveLine, RiMailSendLine, RiPrinterLine,
  RiQrCodeLine, RiReceiptLine, RiSaveLine, RiSendPlaneLine, RiShoppingCart2Line, RiStickyNoteLine, RiTimeLine,
  RiTruckLine, RiUser3Line, RiCheckLine, RiLockLine, RiArrowDownSLine, RiRouteLine, RiSteering2Line, RiShieldCheckLine, RiArrowRightLine, RiMapPin2Line,
  RiCheckboxCircleFill, RiErrorWarningFill, RiInformationLine, RiFileCopyLine,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError, openFile, qs, type Page } from '../api/client'
import type { DocLine, EwayPlace, Location, NumberSeries, Party, PendingOrderLine, Preview, SalesInvoice, Vehicle, IrnCheck } from '../api/types'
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
import { date as fmtDate, dateTime, fromNow, money, qty, today } from '../format'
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

/** The server numbers only the rows that have an item; the grid shows every row. Point at the grid's row. */
function gridLineNumbers(message: string, lines: DocLine[]) {
  const filled = lines.flatMap((l, i) => (l.item ? [i + 1] : []))
  return message.replace(/Line (\d+):/g, (m, n: string) => (filled[Number(n) - 1] ? `Line ${filled[Number(n) - 1]}:` : m))
}

/** What Save & post on a new bill hands to the bill's own page, which opens fresh. */
type Carry = { notice?: string; postError?: string }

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
    invoice_type: rest.invoice_type ?? '',
    freight_amount: rest.freight_amount || '0',
    tcs_rate: rest.tcs_rate || '0',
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
  // Place of supply picked by hand on this screen: kept when the invoice type or job work tick changes.
  const [posManual, setPosManual] = useState(false)
  const [repricing, setRepricing] = useState(false)
  const repriceRun = useRef(0)
  const [picking, setPicking] = useState(false)
  const carried = (useLocation().state ?? {}) as Carry
  const [notice, setNotice] = useState(carried.notice ?? '')
  const [postError, setPostError] = useState<unknown>(carried.postError ? new Error(carried.postError) : null)
  // Which stage tab is open (the bill, its transport, or its IRN) and which transport page: both live in the address
  // (/sales/invoices/381/transport/vehicle), so a refresh or a shared link opens the same place.
  const { stage: stageParam, page: pageParam } = useParams()
  const stage: Stage = (STAGES as readonly string[]).includes(stageParam ?? '') ? stageParam as Stage : 'bill'
  const transportPage: TransportPage = TRANSPORT_PAGES.some((p) => p.key === pageParam) ? pageParam as TransportPage : 'route'
  const goTo = (s: Stage, page?: TransportPage, replace = false) => {
    if (!id || id === 'new') return
    navigate(`/sales/invoices/${id}/${s}${s === 'transport' ? `/${page ?? transportPage}` : ''}`, { replace })
  }
  const setStage = (s: Stage) => goTo(s)
  const [autoStage, setAutoStage] = useState<Stage | null>(null)
  // Bumped when the portal could not work out the distance: the transport tab then asks for it.
  const [askDistance, setAskDistance] = useState(0)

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
    setPosManual(inv.place_of_supply != null && inv.place_of_supply_auto !== undefined && inv.place_of_supply !== inv.place_of_supply_auto)
    if (inv.status === 'P' && !stageParam) setAutoStage(needsTransport(inv) && !transportDone(inv) && !irnMade(inv) ? 'transport' : inv.einvoice?.status === 'PENDING' || inv.einvoice?.status === 'FAILED' ? 'irn' : 'bill')
  }
  // Opened without a stage in the address: go to the first unfinished one, without adding a history entry.
  useEffect(() => {
    if (autoStage && !stageParam) goTo(autoStage, 'route', true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStage])
  const series = useQuery({
    queryKey: ['/number-series', 'SI'],
    queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=SI&is_active=true'),
  })
  const locations = useQuery({
    queryKey: ['/masters/locations', 'all'],
    queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200'),
  })
  // The GSTIN this bill goes out under: the store's plant's own, or the company's. Series kept for another GSTIN are hidden.
  const store = locations.data?.results.find((l) => l.id === form.location)
  const sellerGstin = store?.seller_gstin ?? ''
  const seriesList = useMemo(
    () => (series.data ?? []).filter((s) => !s.gstin || !sellerGstin || s.gstin === sellerGstin),
    [series.data, sellerGstin],
  )
  useEffect(() => {
    // Another store under another GSTIN: move to a series of that GSTIN.
    if (!seriesList.length || !form.series || seriesList.some((s) => s.id === form.series)) return
    if (status !== 'D') return
    setForm((f) => ({ ...f, series: seriesFor(seriesList, Boolean(f.job_work)) ?? f.series }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesList])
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
    setForm((f) => ({ ...f, job_work: jobWork, series: seriesFor(seriesList, jobWork) ?? f.series }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
          invoice_type: form.invoice_type, job_work: Boolean(form.job_work), location: form.location ?? null, freight_amount: form.freight_amount || '0', tcs_rate: form.tcs_rate || '0',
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
  // While editing, totals come only from the current lines, never from the last saved figures.
  const totals = !editable ? invoice.data : form.lines.some((l) => l.item) ? preview.data : undefined

  const save = useMutation({
    mutationFn: (_?: { thenPost?: boolean }) =>
      isNew
        ? api<SalesInvoice>('/sales/invoices/', { method: 'POST', json: toPayload(form) })
        : api<SalesInvoice>(`/sales/invoices/${id}/`, { method: 'PUT', json: toPayload(form) }),
    onSuccess: (saved, vars) => {
      queryClient.setQueryData(['/sales/invoices', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
      setNotice('Draft saved.')
      if (vars?.thenPost) return // Save & post moves on once the post has an answer
      if (isNew) navigate(`/sales/invoices/${saved.id}/bill`, { replace: true })
      else setForm({ ...saved })
    },
  })
  const action = useMutation({
    mutationFn: ({ verb, body }: { verb: 'post' | 'cancel' | 'email'; body?: unknown }) =>
      api<SalesInvoice>(`/sales/invoices/${id}/${verb}/`, { method: 'POST', json: body ?? {} }),
    onSuccess: (_, { verb }) => {
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
      setCancelling(false)
      if (verb === 'cancel') setStage('bill')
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

  // One guard for Save draft, Save & post and Ctrl+S, so a slow connection can't send a bill twice.
  const [posting, setPosting] = useState(false)
  const busyRef = useRef(false)
  const busy = save.isPending || posting || repricing
  function saveDraft() {
    if (busyRef.current || repricing) return
    busyRef.current = true
    setNotice('')
    setPostError(null)
    save.mutate(undefined, { onSettled: () => { busyRef.current = false } })
  }

  const screenActive = useScreenActive()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && editable && screenActive) {
        e.preventDefault()
        saveDraft()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function saveAndPost() {
    if (busyRef.current || repricing || !(isNew || editable)) return
    busyRef.current = true
    setPosting(true)
    setNotice('')
    setPostError(null)
    try {
      const saved = await save.mutateAsync({ thenPost: true }).catch(() => null)
      if (!saved) return
      let refused: unknown = null
      const posted = await api<SalesInvoice>(`/sales/invoices/${saved.id}/post/`, { method: 'POST' })
        .catch((e: unknown) => { refused = e; setPostError(e); return null })
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
      if (posted) {
        setNotice(POSTED_NOTE)
        if (!isNew) setStage('transport')
      }
      // A new bill opens at its own address either way; a refused post leaves it as a saved draft with the reason shown.
      if (isNew) {
        const carry: Carry = posted ? { notice: POSTED_NOTE } : { notice: 'Draft saved.', postError: refused instanceof Error ? refused.message : 'The bill could not be posted.' }
        navigate(`/sales/invoices/${saved.id}/${posted ? 'transport/route' : 'bill'}`, { replace: true, state: carry })
      }
      else if (!posted) setForm({ ...saved })
    } finally {
      busyRef.current = false
      setPosting(false)
    }
  }

  /** A new customer: their own rates, discounts and part numbers, no links to the old customer's order, and the
   *  invoice type and place of supply worked out again. */
  async function changeParty(pid: number | null) {
    setChargesOpen(null)
    setPosManual(false)
    const lines = form.lines.map((l) => ({ ...l, order_line: null }))
    set({ party: pid ?? undefined, ship_to: null, place_of_supply: null, order: null, invoice_type: '', customer_po_no: '', customer_po_date: null, lines })
    const run = ++repriceRun.current
    if (!pid || !lines.some((l) => l.item)) {
      setRepricing(false)
      return
    }
    setRepricing(true)
    let failed = 0
    const priced = await Promise.all(lines.map(async (l) => {
      if (!l.item) return null
      try {
        const r = await api<{ rate: string; discount_pct: string; customer_item_code: string }>(
          `/masters/parties/${pid}/item-rate/${qs({ item: l.item, date: form.date })}`,
        )
        return { key: l._k ?? l.id, item: l.item, was: [l.rate, l.discount_pct, l.customer_item_code].join('|'), ...r }
      } catch {
        failed += 1
        return null
      }
    }))
    if (run !== repriceRun.current) return // another customer was picked meanwhile
    // Applied only if the customer and the row's item are still the same when the prices arrive.
    setForm((f) => (f.party !== pid ? f : {
      ...f,
      lines: f.lines.map((l) => {
        // Skipped for a row whose rate, discount or part no. was typed while the prices were on the way.
        const p = priced.find((x) => x && x.item === l.item && x.key === (l._k ?? l.id) && x.was === [l.rate, l.discount_pct, l.customer_item_code].join('|'))
        return p ? { ...l, rate: p.rate, discount_pct: p.discount_pct, customer_item_code: p.customer_item_code } : l
      }),
    }))
    setRepricing(false)
    if (failed) setNotice(`Could not fetch this customer's rate for ${failed} line${failed > 1 ? 's' : ''}: check the rates before saving.`)
  }

  function addOrderLines(rows: PendingOrderLine[]) {
    const existing = form.lines.filter((l) => l.item)
    const added: DocLine[] = rows.map((r) => ({
      ...blankLine(),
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
  const shownStage: Stage = status === 'P' ? stage : 'bill' // a draft or cancelled bill has only the bill tab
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
        {editable && <Button icon={RiSaveLine} onClick={saveDraft} disabled={busy}>Save draft (Ctrl+S)</Button>}
        {editable && can('sales.post_salesinvoice') && (
          <Button tone="primary" icon={RiSendPlaneLine} onClick={() => void saveAndPost()} disabled={busy}>Save & post</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err instanceof Error ? gridLineNumbers(err.message, form.lines) : err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {preview.error && editable && <Notice tone="warning">Totals preview: {(preview.error as Error).message}</Notice>}

      <StageTabs stage={shownStage} onChange={setStage} invoice={status === 'P' ? invoice.data ?? null : null} />

      {shownStage === 'bill' && <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-stretch gap-6 lg:grid-cols-2">
            <Card title="Customer" icon={RiUser3Line} description="Buyer, consignee and place of supply" className="h-full">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Customer" error={fe('party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`}
                    onChange={(pid) => void changeParty(pid)} aria-label="Customer" />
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
                <Field label="Ship to (consignee)" error={fe('ship_to')} hint={party.data && !party.data.addresses?.length ? 'Add delivery addresses in the customer master' : undefined}>
                  <Select id="bill-ship_to" value={form.ship_to ?? ''} placeholder="Same as buyer" onChange={(v) => set({ ship_to: v ? Number(v) : null, place_of_supply: null })}
                    options={(party.data?.addresses ?? []).map((a) => ({ value: a.id!, label: `${a.name}, ${a.city}` }))} />
                </Field>
                <Field label="Place of supply" hint={preview.data ? `${preview.data.supply_kind === 'INTRA' ? 'CGST + SGST' : preview.data.supply_kind === 'INTER' ? 'IGST' : 'No tax'}` : undefined}>
                  <Select value={form.place_of_supply ?? ''} placeholder="Auto (from consignee / buyer)" onChange={(v) => { setPosManual(Boolean(v)); set({ place_of_supply: v ? Number(v) : null }) }}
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
                    options={seriesList.map((s) => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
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
                    onChange={(v) => set({ invoice_type: v, ...(posManual ? {} : { place_of_supply: null }) })} />
                </Field>
                <Field label="Dispatch from" error={fe('location')}
                  hint={sellerGstin && company?.gstin && sellerGstin !== company.gstin ? `Billed under the plant's GSTIN ${sellerGstin}` : undefined}>
                  <Select id="bill-location" value={form.location ?? ''} onChange={(v) => { localStorage.setItem(locationKey, v); set({ location: Number(v) }) }}
                    options={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: `${l.code} - ${l.name}${l.plant_code ? ` · plant ${l.plant_code}` : ''}` }))} />
                </Field>
                <div className="flex flex-col gap-2 rounded-lg bg-bg-weak-50 px-3 py-2.5 ring-1 ring-inset ring-stroke-soft-200 sm:col-span-2">
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                    <Checkbox label="Reverse charge" checked={Boolean(form.reverse_charge)} onChange={(v) => set({ reverse_charge: v })} />
                    <Checkbox label="Job work invoice" checked={Boolean(form.job_work)}
                      onChange={(v) => set({ job_work: v, ...(posManual ? {} : { place_of_supply: null }), ...(editable ? { series: seriesFor(seriesList, v) ?? form.series } : {}) })} />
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
          {fe('lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{gridLineNumbers(fe('lines') ?? '', form.lines)}</p>}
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
              <span className="hidden sm:inline">Taxable <span className="tabular-nums text-text-strong-950">{money(Number(totals?.taxable_value ?? 0) - Number(totals?.freight_amount ?? 0))}</span></span>
              <span aria-hidden className="hidden sm:inline">·</span>
              <span className="hidden sm:inline">GST <span className="tabular-nums text-text-strong-950">{money(Number(totals?.cgst_amount ?? 0) + Number(totals?.sgst_amount ?? 0) + Number(totals?.igst_amount ?? 0))}</span></span>
              <span aria-hidden className="hidden sm:inline">·</span>
              <span>Grand total <strong className="text-label-lg tabular-nums text-text-strong-950">₹ {money(totals?.grand_total ?? 0)}</strong></span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button icon={RiSaveLine} onClick={saveDraft} disabled={busy}>Save draft</Button>
              {can('sales.post_salesinvoice') && (
                <Button tone="primary" icon={RiSendPlaneLine} onClick={() => void saveAndPost()} disabled={busy}>Save & post</Button>
              )}
            </div>
          </div>
        )}
      </div>}

      {/* Kept mounted while another tab is open, so typed transport details are not lost. */}
      {invoice.data && status === 'P' && (
        <div hidden={shownStage !== 'transport'}>
          <TransportStep invoice={invoice.data} locked={Boolean(invoice.data.ewb_numbers?.length)} addressFixed={irnMade(invoice.data)} askDistance={askDistance}
            page={transportPage} setPage={(p) => goTo('transport', p)}
            onChangeAddress={editable ? (field) => {
              // The addresses belong to the bill: take the user to the field on the Bill page.
              setStage('bill')
              setTimeout(() => {
                const el = document.getElementById(`bill-${field}`)
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                el?.focus()
              }, 50)
            } : undefined}
            onSaved={() => { void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', id] }) }}
            onNext={() => setStage('irn')}
            onSkip={() => setStage('irn')} />
        </div>
      )}
      {invoice.data && status === 'P' && shownStage === 'irn' && (
        <IrnStep invoice={invoice.data} onGoStage={setStage} onChanged={() => void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', id] })}
          onEnterDistance={() => { setAskDistance((n) => n + 1); setStage('transport') }} />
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

const STAGES = ['bill', 'transport', 'irn'] as const
type Stage = (typeof STAGES)[number]

/** A bill of services only (all HSN 99) moves no goods, so it needs no transport or e-way bill. */
function needsTransport(inv: SalesInvoice) {
  return inv.lines.some((l) => !String(l.hsn_code ?? '').startsWith('99'))
}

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
  const noGoods = Boolean(invoice && !needsTransport(invoice))
  const transportOk = Boolean(invoice && (noGoods || transportDone(invoice) || irnMade(invoice)))
  const tabs: { key: Stage; label: string; note: string; done: boolean; open: boolean }[] = [
    { key: 'bill', label: 'Bill', note: invoice?.number || 'Not posted yet', done: Boolean(invoice), open: true },
    {
      key: 'transport', label: 'E-way bill', open: Boolean(invoice),
      note: !invoice ? 'Opens after posting the bill' : noGoods ? 'Not needed: services only'
        : invoice.ewb_numbers?.length ? `${invoice.ewb_numbers[0].no}${invoice.vehicle_no ? ` · ${invoice.vehicle_no}` : ''}`
        : transportOk ? `Not generated · ${invoice.vehicle_no || 'transporter'}` : 'To fill',
      done: transportOk,
    },
    {
      key: 'irn', label: 'IRN', open: transportOk,
      note: !invoice || !transportOk ? 'Opens after the e-way bill'
        : einv ? (einv.status === 'GENERATED' ? 'Generated' : einv.status === 'PENDING' ? 'To generate' : einv.status.toLowerCase()) : 'Not needed',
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
  & { dispatch_plant: number | null; ship_to: number | null }

/** Doc date on the Vehicle page: the date last entered today (several bills often share one LR date), else today. */
const DOC_DATE_KEY = 'hitech.lastDocDate'
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
function defaultDocDate() {
  try {
    const last = JSON.parse(localStorage.getItem(DOC_DATE_KEY) ?? 'null') as { date: string; on: string } | null
    if (last && last.on === isoToday() && /^\d{4}-\d{2}-\d{2}$/.test(last.date)) return last.date
  } catch { /* nothing remembered */ }
  return isoToday()
}
function rememberDocDate(date: string) {
  localStorage.setItem(DOC_DATE_KEY, JSON.stringify({ date, on: isoToday() }))
}

type TransportPage = 'route' | 'vehicle' | 'check'
const TRANSPORT_PAGES: { key: TransportPage; label: string; note: string; icon: typeof RiRouteLine }[] = [
  { key: 'route', label: 'Route', note: 'From, to and distance (Part A)', icon: RiRouteLine },
  { key: 'vehicle', label: 'Vehicle', note: 'How the goods travel (Part B)', icon: RiSteering2Line },
  { key: 'check', label: 'Gate details', note: 'Optional · gate pass and print, not for the e-way bill', icon: RiShieldCheckLine },
]
/** Which page shows each field, so a server error opens the right page. */
const FIELD_PAGE: Record<string, TransportPage> = {
  route: 'route', distance_km: 'route', distance_auto: 'route', dispatch_plant: 'route', ship_to: 'route',
  transport_mode: 'vehicle', vehicle_no: 'vehicle', vehicle_type: 'vehicle', transporter_gstin: 'vehicle', transporter_name: 'vehicle', lr_no: 'vehicle', lr_date: 'vehicle',
  driver_name: 'check', driver_mobile: 'check', packages: 'check', gross_weight_kg: 'check', removal_at: 'check',
}
/** Fields on the pages with no box of their own to show an error under: their errors go in the banner. */
const NO_INLINE = ['transport_mode', 'distance_auto']
const DOC_LABEL: Record<string, string> = { '1': 'LR no.', '2': 'Railway receipt (RR) no.', '3': 'Airway bill no.', '4': 'Bill of lading no.' }

/** The same * the form fields use, for labels that are not a Field (Mode, Vehicle type). */
const Req = () => <span aria-hidden className="text-primary-base">*</span>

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

function PlaceBox({ title, place, note, onChange, children }: { title: string; place?: EwayPlace; note?: ReactNode; onChange?: () => void; children?: ReactNode }) {
  return (
    <div className="rounded-xl bg-bg-weak-50 p-3.5 ring-1 ring-inset ring-stroke-soft-200">
      <div className="mb-1 flex items-center gap-1.5 text-label-xs uppercase tracking-wide text-text-soft-400">
        <RiMapPin2Line className="size-3.5" />{title}
        {onChange && <button type="button" onClick={onChange} className="ml-auto normal-case tracking-normal text-label-xs text-primary-base hover:underline">Change</button>}
      </div>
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
      {children && <div className="mt-3">{children}</div>}
    </div>
  )
}

function TransportStep({ invoice, locked, addressFixed, onSaved, onNext, onSkip, askDistance, onChangeAddress, page, setPage }: {
  /** locked: an e-way bill is live. addressFixed: the IRN is made, which carries the addresses. */
  invoice: SalesInvoice; locked: boolean; addressFixed: boolean; onSaved: (generated: boolean) => void; onNext: () => void; onSkip: () => void; askDistance: number
  /** The open page, from the address; setPage changes the address. */
  page: TransportPage; setPage: (page: TransportPage) => void
  /** Only while the bill is a draft: open the Bill page at the dispatch store or the delivery address. */
  onChangeAddress?: (field: 'location' | 'ship_to') => void
}) {
  const { can } = useSession()
  const pick = (i: SalesInvoice): TransportForm => ({
    transporter_name: i.transporter_name, transporter_gstin: i.transporter_gstin, transport_mode: i.transport_mode || '1',
    vehicle_no: i.vehicle_no, driver_name: i.driver_name, driver_mobile: i.driver_mobile ?? '', distance_km: i.distance_km,
    // The portal works the distance out from the PIN codes unless one was typed.
    distance_auto: Boolean(i.distance_auto) || !(Number(i.distance_km) > 0), lr_no: i.lr_no, lr_date: i.lr_date || (locked ? null : defaultDocDate()), removal_at: i.removal_at, packages: i.packages,
    gross_weight_kg: i.gross_weight_kg, vehicle_type: i.vehicle_type || 'R',
    dispatch_plant: i.eway_route?.dispatch_plant ?? null, ship_to: i.ship_to ?? null,
  })
  const [form, setForm] = useState<TransportForm>(() => pick(invoice))
  // Reload from the bill only when its saved transport changes, so a refresh never wipes what is being typed.
  const saved = JSON.stringify(pick(invoice))
  useEffect(() => { setForm(JSON.parse(saved) as TransportForm) }, [saved])
  // The portal refused its own distance: open the route page with the km box.
  const portalDistanceError = distanceError(invoice.einvoice?.error)
  useEffect(() => {
    if (!askDistance) return
    setPage('route')
    setForm((f) => ({ ...f, distance_auto: false }))
  }, [askDistance])
  // Fields changed since the last refused save: their error is out of date.
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set())
  const set = (patch: Partial<TransportForm>) => {
    setForm((f) => ({ ...f, ...patch }))
    setEdited((e) => new Set([...e, ...Object.keys(patch), ...('transport_mode' in patch ? ['vehicle_no', 'vehicle_type', 'lr_no', 'lr_date', 'transporter_gstin'] : []), ...('distance_auto' in patch ? ['distance_km'] : [])]))
  }
  const editable = !locked && can('sales.change_salesinvoice')
  const route = invoice.eway_route
  const road = form.transport_mode === '1'
  // Other addresses of ours / the customer's the goods may use without changing the bill's tax.
  const fromOptions = (route?.from_choices ?? []).filter((c) => !c.why_not)
  const toOptions = (route?.to_choices ?? []).filter((c) => !c.why_not)
  const toBlocked = (route?.to_choices ?? []).filter((c) => c.why_not)
  const fromPlace = form.dispatch_plant != null && form.dispatch_plant !== (route?.dispatch_plant ?? null)
    ? route?.from_choices?.find((c) => c.id === form.dispatch_plant)?.place ?? route?.from : route?.from
  const toPlace = (form.ship_to ?? null) !== (invoice.ship_to ?? null)
    ? route?.to_choices?.find((c) => c.id === (form.ship_to ?? null))?.place ?? route?.to : route?.to

  // Vehicles this customer's goods went on lately: pick instead of typing.
  const recent = useQuery({
    queryKey: ['/sales/invoices', 'vehicles-of', invoice.party],
    queryFn: () => api<Page<SalesInvoice>>(`/sales/invoices/?party=${invoice.party}&status=P&ordering=-date&page_size=30`),
    enabled: editable,
  })
  const vehicles = [...new Set((recent.data?.results ?? []).map((r) => r.vehicle_no).filter(Boolean))].slice(0, 8)

  // Vehicle master: the last digits of the number are enough ("2231" finds HR51AT2231 and its transporter).
  // The whole master is loaded once and searched in the browser, so the list follows every key at once.
  const fleet = useQuery({
    queryKey: ['/masters/vehicles', 'all'],
    queryFn: () => api<Page<Vehicle>>('/masters/vehicles/?page_size=1000'),
    enabled: editable,
    staleTime: 60_000,
  })
  const typed = form.vehicle_no
  const all = (fleet.data?.results ?? []).filter((v) => v.is_active)
  const exact = all.find((v) => v.vehicle_no === typed)
  const matches = !typed || exact ? [] : all
    .filter((v) => v.vehicle_no.includes(typed))
    // Ending with what was typed first ("2231" -> ...AT2231), then the rest.
    .sort((a, b) => Number(b.vehicle_no.endsWith(typed)) - Number(a.vehicle_no.endsWith(typed)) || a.vehicle_no.localeCompare(b.vehicle_no))
    .slice(0, 8)
  const [hi, setHi] = useState(0)
  useEffect(() => setHi(0), [typed])
  const pickVehicle = (v: Vehicle) => set({
    vehicle_no: v.vehicle_no, vehicle_type: v.vehicle_type,
    ...(v.transporter ? { transporter_name: v.transporter_name ?? '', transporter_gstin: v.transporter_gstin ?? '' } : {}),
    ...(v.driver_name ? { driver_name: v.driver_name } : {}), ...(v.driver_mobile ? { driver_mobile: v.driver_mobile } : {}),
  })
  // Four digits typed and exactly one truck ends with them: take it.
  useEffect(() => {
    if (/^\d{4}$/.test(typed) && matches.length === 1 && matches[0].vehicle_no.endsWith(typed)) pickVehicle(matches[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, fleet.data])
  const onVehicleKey = (e: React.KeyboardEvent) => {
    if (!matches.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((i) => Math.min(i + 1, matches.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); pickVehicle(matches[hi] ?? matches[0]) }
  }

  // Save the transport details and, unless "save only", generate the e-way bill from them.
  const save = useMutation({
    mutationFn: async (generate: boolean = true) => {
      // Locked (IRN made): the saved details are final, so only generate.
      if (!locked) await api<SalesInvoice>(`/sales/invoices/${invoice.id}/transport/`, {
        method: 'POST',
        json: { ...form, removal_at: form.removal_at || null, lr_date: form.lr_date || null, gross_weight_kg: form.gross_weight_kg || '0', distance_km: form.distance_auto ? 0 : form.distance_km },
      })
      if (form.lr_date) rememberDocDate(form.lr_date)
      if (generate) await api(`/sales/invoices/${invoice.id}/eway-bill/`, { method: 'POST' })
      return generate
    },
    onSuccess: (generated) => onSaved(generated),
    onSettled: (_d, e) => { if (e) onSaved(false) },
    onMutate: () => setEdited(new Set()),
    onError: (e) => {
      const fields = e instanceof ApiError ? Object.keys(e.fields) : []
      const first = TRANSPORT_PAGES.find((p) => fields.some((f) => FIELD_PAGE[f] === p.key))
      if (first) setPage(first.key)
    },
  })
  const err = save.error
  // Vehicle fields are hidden for rail, air and ship, so their old errors no longer apply.
  const hidden = road ? [] : ['vehicle_no', 'vehicle_type']
  const fe = (f: string) => (edited.has(f) || hidden.includes(f) ? undefined : fieldError(err, f))
  const pageHasError = (p: TransportPage) => Object.entries(FIELD_PAGE).some(([f, pg]) => pg === p && fe(f))
  // The banner shows only what no field on the pages shows.
  const unshown = err instanceof ApiError ? Object.keys(err.fields).filter((f) => (!FIELD_PAGE[f] || NO_INLINE.includes(f)) && !edited.has(f)) : []
  const idx = TRANSPORT_PAGES.findIndex((p) => p.key === page)
  const days = validityDays(Number(form.distance_km), road && form.vehicle_type === 'O')
  const routeError = fe('route')

  if (!needsTransport(invoice)) {
    return (
      <Card title="E-way bill" icon={RiTruckLine}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-paragraph-sm text-text-sub-600">This bill has services only (HSN 99), so no goods move: no transport details or e-way bill are needed.</p>
          <Button tone="primary" icon={RiArrowRightLine} onClick={onSkip}>Go to IRN</Button>
        </div>
      </Card>
    )
  }

  return (
    <Card title="E-way bill" icon={RiTruckLine} bodyClassName="p-0"
      description={invoice.ewb_numbers?.length ? undefined : 'Fill the route and the truck (* must be filled), then generate'}
      >
      {/* The result, once made: number, truck, validity, and where to go next. */}
      {invoice.ewb_numbers?.map((e) => (
        <div key={e.no} className="flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 bg-success-lighter px-5 py-3">
          <RiCheckboxCircleFill className="size-6 text-success-base" />
          <div className="min-w-0 flex-1">
            <div className="text-label-md text-success-base">E-way bill generated · <span className="font-mono">{e.no}</span></div>
            <div className="text-paragraph-xs text-text-sub-600">
              {[e.vehicle_no || 'Transporter will add vehicle', e.date && `made ${dateTime(e.date)}`, e.valid_until && `valid until ${dateTime(e.valid_until)} (${fromNow(e.valid_until)})`].filter(Boolean).join(' · ')}
            </div>
          </div>
          <ButtonLink to={e.id ? `/gst/eway-bills/${e.id}` : `/sales/invoices/${invoice.id}/irn`}>Open e-way bill</ButtonLink>
          <Button tone="primary" icon={RiArrowRightLine} onClick={onNext}>Next: IRN</Button>
        </div>
      ))}
      {/* One clear action while there is no e-way bill yet, on every page of this step. */}
      {!invoice.ewb_numbers?.length && can('gst.manage_ewaybill') && (
        <div className="flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 bg-primary-alpha-10 px-5 py-3">
          <RiTruckLine className="size-5 text-primary-base" />
          <div className="min-w-0 flex-1">
            <div className="text-label-sm text-text-strong-950">No e-way bill yet</div>
            <div className="text-paragraph-xs text-text-sub-600">
              {[invoice.vehicle_no || form.vehicle_no || (form.transporter_gstin ? 'Transporter will add vehicle' : 'No vehicle'),
                form.distance_auto ? 'distance by portal' : `${form.distance_km} km`].join(' · ')}
            </div>
          </div>
          <Button tone="primary" icon={RiTruckLine} onClick={() => save.mutate(true)} disabled={save.isPending}>
            {save.isPending ? 'Generating…' : 'Generate e-way bill'}</Button>
        </div>
      )}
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
        <ErrorBanner error={err instanceof ApiError && unshown.length === 0 && Object.keys(err.fields).length > 0 ? null : err} />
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
                <PlaceBox title={`Dispatch from · ${route?.from_store ?? ''}`} place={fromPlace}
                  onChange={onChangeAddress && (() => onChangeAddress('location'))}
                  note={route && !route.dispatch_from_store && form.dispatch_plant == null && !fromOptions.length ? <>The registered office. To send from another address, add your plants in the <a className="text-primary-base underline" href="/masters/plants">plant master</a>.</> : undefined}>
                  {editable && !addressFixed && fromOptions.length > 0 && (
                    <Field label="Goods leave from" error={fe('dispatch_plant')}>
                      <Select value={form.dispatch_plant ?? ''} placeholder={`Store ${route?.from_store ?? ''} (as on the bill)`}
                        options={fromOptions.map((c) => ({ value: c.id!, label: `${c.label}, ${c.place.place}` }))}
                        onChange={(v) => set({ dispatch_plant: v ? Number(v) : null })} />
                    </Field>
                  )}
                </PlaceBox>
                <RiArrowRightLine className="mx-auto hidden size-5 text-text-soft-400 md:block" aria-hidden />
                <PlaceBox title={route && route.transaction_type % 2 === 0 ? 'Ship to (consignee)' : 'Deliver to'} place={toPlace}
                  onChange={onChangeAddress && (() => onChangeAddress('ship_to'))}
                  note={editable && !addressFixed && toBlocked.length > 0 ? <>Not offered, as the tax would change: {toBlocked.map((c) => c.label).join('; ')}.</> : undefined}>
                  {editable && !addressFixed && toOptions.length > 1 && (
                    <Field label="Deliver to" error={fe('ship_to')}>
                      <Select value={form.ship_to ?? ''} placeholder={toOptions.find((c) => c.id == null)?.label}
                        options={toOptions.filter((c) => c.id != null).map((c) => ({ value: c.id!, label: c.label }))}
                        onChange={(v) => set({ ship_to: v ? Number(v) : null })} />
                    </Field>
                  )}
                </PlaceBox>
              </div>
              {(form.dispatch_plant ?? null) !== (route?.dispatch_plant ?? null) || (form.ship_to ?? null) !== (invoice.ship_to ?? null) ? (
                <p className="text-paragraph-xs text-text-sub-600">Saved with the transport details. The tax on the bill does not change; the e-way bill and the printed bill show the new address.</p>
              ) : (!editable || addressFixed) && invoice.status !== 'D' ? (
                <p className="text-paragraph-xs text-text-sub-600">{locked ? 'The e-way bill is live, so these are fixed.' : 'The IRN is made, so these addresses are fixed. Distance and truck can still change.'}</p>
              ) : null}
              {form.distance_auto && !fe('distance_km') ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-bg-weak-50 px-3.5 py-2.5 text-paragraph-sm ring-1 ring-inset ring-stroke-soft-200">
                  <span className="text-text-sub-600"><span className="text-label-sm text-text-strong-950">Distance:</span> worked out by the e-way bill portal from the two PIN codes.</span>
                  {editable && <button type="button" className="text-label-sm text-primary-base hover:underline" onClick={() => set({ distance_auto: false })}>Enter it yourself</button>}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {portalDistanceError && <Notice tone="warning">The portal could not work out the distance: {invoice.einvoice?.error}. Enter the road distance in km.</Notice>}
                  <div className="grid gap-4 sm:grid-cols-2 sm:items-end">
                    <Field label="Distance (km)" required hint="Road distance between the two PIN codes. Up to 100 km when both PIN codes are the same." error={fe('distance_km')}>
                      <TextInput type="number" min={1} value={form.distance_km || ''} placeholder="km" onChange={(v) => set({ distance_km: Number(v) || 0, distance_auto: false })} />
                    </Field>
                    {editable && <button type="button" className="mb-2.5 justify-self-start text-label-sm text-primary-base hover:underline" onClick={() => set({ distance_auto: true })}>Let the portal work it out</button>}
                  </div>
                </div>
              )}
            </div>
          )}

          {page === 'vehicle' && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                <div className="flex items-center gap-2"><span className="text-label-sm text-text-sub-600">Mode<Req /></span>
                  <Segmented label="Mode" value={form.transport_mode as '1'} disabled={!editable}
                    options={MODES.map((m) => ({ value: m.value as '1', label: m.label }))}
                    onChange={(v) => set({ transport_mode: v, ...(v !== '1' ? { vehicle_type: 'R' } : {}) })} />
                </div>
                {road && (
                  <div className="flex items-center gap-2"><span className="text-label-sm text-text-sub-600">Vehicle type<Req /></span>
                    <Segmented label="Vehicle type" value={form.vehicle_type} disabled={!editable}
                      options={[{ value: 'R', label: 'Regular' }, { value: 'O', label: 'Over dimensional' }]}
                      onChange={(v) => set({ vehicle_type: v })} />
                  </div>
                )}
              </div>
              {fe('vehicle_type') && <p className="text-paragraph-xs text-error-base">{fe('vehicle_type')}</p>}
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                {road && (
                  <Field label="Vehicle no." required={!form.transporter_gstin}
                    hint={exact ? `In the vehicle master${exact.transporter_name ? ` · ${exact.transporter_name}` : ' · own vehicle'}${exact.driver_name ? ` · driver ${exact.driver_name}` : ''}`
                      : matches.length ? undefined
                      : vehicles.length ? `Type any part of the number (e.g. the last 4 digits) to pick from the vehicle master. Used for this customer: ${vehicles.slice(0, 3).join(', ')}`
                      : 'Type any part of the number (e.g. the last 4 digits) to pick from the vehicle master. Leave empty if the transporter will add it'}
                    error={fe('vehicle_no')}>
                    <div onKeyDownCapture={onVehicleKey}>
                    <TextInput value={form.vehicle_no} maxLength={15} list={matches.length ? undefined : `vehicles-${invoice.id}`} placeholder="HR55AB1234 or last 4 digits"
                      onChange={(v) => set({ vehicle_no: v.toUpperCase().replace(/[^A-Z0-9]/g, '') })} />
                    </div>
                    <datalist id={`vehicles-${invoice.id}`}>{vehicles.map((v) => <option key={v} value={v} />)}</datalist>
                    {matches.length > 0 && (
                      <div role="listbox" aria-label="Vehicles in the master" className="mt-1.5 flex flex-col overflow-hidden rounded-lg ring-1 ring-inset ring-stroke-soft-200">
                        {matches.map((v, i) => (
                          <button key={v.id} type="button" role="option" aria-selected={i === hi} onClick={() => pickVehicle(v)} onMouseEnter={() => setHi(i)}
                            className={cn('flex items-center gap-3 px-3 py-2 text-left text-paragraph-sm', i === hi ? 'bg-primary-alpha-10' : 'hover:bg-bg-weak-50')}>
                            <span className="font-mono text-label-sm text-text-strong-950">{v.vehicle_no}</span>
                            <span className="truncate text-paragraph-xs text-text-sub-600">
                              {[v.transporter_name || 'Own vehicle', v.driver_name].filter(Boolean).join(' · ')}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </Field>
                )}
                <Field label="Transporter GSTIN / ID" required={road && !form.vehicle_no}
                  hint={road && !form.vehicle_no ? 'Give the vehicle no. or this: the transporter then adds the vehicle on the portal' : '15 characters. Needed when a transporter carries the goods.'} error={fe('transporter_gstin')}>
                  <TextInput value={form.transporter_gstin} maxLength={15} onChange={(v) => set({ transporter_gstin: v.toUpperCase() })} />
                </Field>
                <Field label="Transporter name" error={fe('transporter_name')}>
                  <TextInput value={form.transporter_name} maxLength={100} onChange={(v) => set({ transporter_name: v })} />
                </Field>
                <Field label={DOC_LABEL[form.transport_mode] ?? 'Transport doc no.'} required={!road} error={fe('lr_no')}>
                  <TextInput value={form.lr_no} maxLength={15} onChange={(v) => set({ lr_no: v })} />
                </Field>
                <Field label="Doc date" required={!road} error={fe('lr_date')}>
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
                  <Field label="Driver name" error={fe('driver_name')}><TextInput value={form.driver_name} maxLength={60} onChange={(v) => set({ driver_name: v })} /></Field>
                  <Field label="Driver mobile" error={fe('driver_mobile')}><TextInput value={form.driver_mobile} inputMode="tel" maxLength={14} placeholder="98xxxxxxxx" onChange={(v) => set({ driver_mobile: v })} /></Field>
                  <Field label="Removal date & time" error={fe('removal_at')}><TextInput type="datetime-local" value={form.removal_at?.slice(0, 16)} onChange={(v) => set({ removal_at: v || null })} /></Field>
                  <Field label="Packages" error={fe('packages')}><TextInput type="number" min={0} value={form.packages} onChange={(v) => set({ packages: Math.max(0, Number(v) || 0) })} /></Field>
                  <Field label="Gross weight (kg)" error={fe('gross_weight_kg')}><TextInput type="number" step="any" value={form.gross_weight_kg} onChange={(v) => set({ gross_weight_kg: v })} /></Field>
                </FormGrid>
              </div>
            </div>
          )}
        </fieldset>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-stroke-soft-200 pt-4">
          <Button icon={RiArrowLeftLine} onClick={() => setPage(TRANSPORT_PAGES[Math.max(0, idx - 1)].key)} className={idx === 0 ? 'invisible' : ''}>Back</Button>
          {page === 'route' ? (
            <Button tone="primary" onClick={() => setPage('vehicle')}>Next: Vehicle</Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {/* Gate details are optional: the e-way bill needs only the route and the vehicle. */}
              {page === 'vehicle' && <Button onClick={() => setPage('check')}>Gate details (optional)</Button>}
              {editable && <Button onClick={() => save.mutate(false)} disabled={save.isPending}>Save only</Button>}
              {editable && can('gst.manage_ewaybill') && (
                <Button tone="primary" icon={RiTruckLine} onClick={() => save.mutate(true)} disabled={save.isPending}>
                  {save.isPending ? 'Generating…' : 'Save and generate e-way bill'}</Button>
              )}
            </div>
          )}
        </div>
      </div>
    </Card>
  )
}

/** The portal's error is about the distance or the PIN codes (e.g. both PIN codes the same, or one it doesn't know). */
function distanceError(error?: string | null) {
  return Boolean(error && /distance|pin ?-?code/i.test(error))
}



function IrnStep({ invoice, onChanged, onEnterDistance, onGoStage }: {
  invoice: SalesInvoice; onChanged: () => void; onEnterDistance: () => void; onGoStage: (stage: Stage) => void
}) {
  const { can } = useSession()
  const einv = invoice.einvoice
  const info = invoice.irn_info
  const generate = useMutation({
    mutationFn: () => api(`/gst/einvoices/${einv?.id}/retry/`, { method: 'POST' }),
    onSettled: onChanged,
  })
  const start = useMutation({
    mutationFn: () => api(`/sales/invoices/${invoice.id}/einvoice/`, { method: 'POST' }),
    onSettled: onChanged,
  })
  const [copied, setCopied] = useState(false)
  const withEwb = ewbWithIrn(invoice)
  const services = invoice.lines.every((l) => String(l.hsn_code ?? '').startsWith('99'))
  const route = invoice.eway_route
  const made = einv?.status === 'GENERATED'
  const ewbMade = Boolean(einv?.ewb_no && einv.ewb_active)

  // Where the bill stands, for the strip at the top.
  const state = !info?.needed && !einv ? { tone: 'neutral', title: 'No IRN needed', note: info?.reason ?? '' }
    : made ? { tone: 'success', title: 'IRN generated', note: `Ack ${einv!.ack_no} · ${dateTime(einv!.ack_date)}` }
    : einv?.status === 'CANCELLED' ? { tone: 'neutral', title: 'IRN cancelled', note: '' }
    : einv?.status === 'FAILED' ? { tone: 'error', title: 'The portal refused the IRN', note: '' }
    : einv?.status === 'PENDING' ? { tone: einv.error ? 'error' : 'info', title: einv.error ? 'Last try failed; trying again' : 'Ready to generate', note: einv.error ? '' : 'Made on its own in about 30 min if not generated now' }
    : { tone: 'info', title: 'IRN not asked for yet', note: info?.reason ?? '' }
  const toneClass = { success: 'bg-success-lighter text-success-base', error: 'bg-error-lighter text-error-base', info: 'bg-primary-alpha-10 text-primary-base', neutral: 'bg-bg-weak-50 text-text-sub-600' }[state.tone]
  const fixLink = (fix: IrnCheck['fix']) =>
    fix === 'bill' ? <button type="button" className="text-label-xs text-primary-base hover:underline" onClick={() => onGoStage('bill')}>Open the bill</button>
    : fix === 'transport' ? <button type="button" className="text-label-xs text-primary-base hover:underline" onClick={() => onGoStage('transport')}>Open transport</button>
    : fix === 'customer' ? <a className="text-label-xs text-primary-base hover:underline" href="/masters/parties">Customer master</a>
    : fix === 'company' && can('core.change_company') ? <a className="text-label-xs text-primary-base hover:underline" href="/admin/company">Company settings</a>
    : null

  return (
    <div className="flex flex-col gap-6">
      <Card title="IRN" icon={RiQrCodeLine}
        actions={info && <span className={cn('rounded-md px-2 py-0.5 text-label-xs', info.mode === 'live' ? 'bg-success-lighter text-success-base' : 'bg-warning-lighter text-warning-base')}
          title={info.mode === 'live' ? 'Sent to the government portal' : 'Not sent to the government: for trying things out'}>
          {info.mode === 'live' ? 'Live portal' : info.mode === 'test' ? 'Test portal' : 'Practice mode'}</span>}>
        <div className="flex flex-col gap-5">
          {/* Where it stands */}
          <div className={cn('flex flex-wrap items-center gap-3 rounded-xl px-4 py-3', toneClass)}>
            {made ? <RiCheckboxCircleFill className="size-6" /> : state.tone === 'error' ? <RiErrorWarningFill className="size-6" /> : <RiInformationLine className="size-6" />}
            <div className="min-w-0 flex-1">
              <div className="text-label-md">{state.title}</div>
              {state.note && <div className="text-paragraph-xs opacity-90">{state.note}</div>}
            </div>
            {info?.can_start && can('gst.retry_einvoice') && (
              <Button tone="primary" icon={RiQrCodeLine} onClick={() => start.mutate()} disabled={start.isPending}>{start.isPending ? 'Asking…' : 'Get IRN now'}</Button>
            )}
            {einv && (einv.status === 'PENDING' || einv.status === 'FAILED') && can('gst.retry_einvoice') && (
              <Button tone="primary" icon={RiQrCodeLine} onClick={() => generate.mutate()} disabled={generate.isPending || !info?.ready}
                title={info?.ready ? undefined : 'Fix the items marked below first'}>
                {generate.isPending ? 'Generating…' : withEwb ? 'Generate IRN and e-way bill' : 'Generate IRN'}
              </Button>
            )}
            {!info?.needed && !einv && info?.reason.startsWith('E-invoicing is off') && can('core.change_company') && (
              <ButtonLink to="/admin/company">Company settings</ButtonLink>
            )}
          </div>
          <ErrorBanner error={start.error ?? generate.error} />
          {einv?.error && <Notice tone="warning">Portal said: {einv.error}</Notice>}
          {einv && distanceError(einv.error) && !made && (
            <div><Button icon={RiRouteLine} onClick={onEnterDistance}>Enter the distance yourself</Button></div>
          )}


          {/* What has come back */}
          {einv && (made || einv.status === 'CANCELLED') && (
            <dl className="grid gap-x-6 gap-y-2 rounded-xl bg-bg-weak-50 p-4 text-paragraph-sm ring-1 ring-inset ring-stroke-soft-200 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <dt className="text-paragraph-xs text-text-sub-600">IRN</dt>
                <dd className="m-0 flex items-start gap-2 break-all font-mono text-paragraph-xs text-text-strong-950">
                  {einv.irn}
                  <button type="button" aria-label="Copy IRN" className="shrink-0 text-primary-base"
                    onClick={() => { void navigator.clipboard.writeText(einv.irn); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>
                    {copied ? <RiCheckLine className="size-4" /> : <RiFileCopyLine className="size-4" />}
                  </button>
                </dd>
              </div>
              <div><dt className="text-paragraph-xs text-text-sub-600">Acknowledgement</dt><dd className="m-0">{einv.ack_no} · {dateTime(einv.ack_date)}</dd></div>
              <div><dt className="text-paragraph-xs text-text-sub-600">Issued under</dt><dd className="m-0 font-mono">{info?.seller_gstin}</dd></div>
              {made && info?.cancel_until && (
                <div className="sm:col-span-2">
                  <dt className="text-paragraph-xs text-text-sub-600">Cancelling the IRN</dt>
                  <dd className="m-0">{new Date(info.cancel_until) > new Date()
                    ? <>Until {dateTime(info.cancel_until)} ({fromNow(info.cancel_until)}), by cancelling the invoice</>
                    : <>Closed (24 hours over)</>}</dd>
                </div>
              )}
              {made && !ewbMade && !einv.ewb_no && invoice.ewb_numbers?.length ? (
                <div className="sm:col-span-2">
                  <dt className="text-paragraph-xs text-text-sub-600">E-way bill</dt>
                  <dd className="m-0">{invoice.ewb_numbers.map((e) => (
                    <a key={e.no} className="font-mono text-primary-base hover:underline" href={e.id ? `/gst/eway-bills/${e.id}` : '#'}>{e.no}</a>
                  ))}{invoice.ewb_numbers[0].valid_until && ` · valid until ${dateTime(invoice.ewb_numbers[0].valid_until)} (${fromNow(invoice.ewb_numbers[0].valid_until)})`}</dd>
                </div>
              ) : null}
              {made && !ewbMade && !einv.ewb_no && !invoice.ewb_numbers?.length && (
                <div className="sm:col-span-2">
                  <dt className="text-paragraph-xs text-text-sub-600">E-way bill</dt>
                  <dd className="m-0 text-warning-base">Not made yet · generate it on step 2</dd>
                </div>
              )}
              {einv.ewb_no && (
                <div className="sm:col-span-2">
                  <dt className="text-paragraph-xs text-text-sub-600">E-way bill</dt>
                  <dd className="m-0">{einv.ewb_no}{einv.ewb_vehicle_no ? ` · ${einv.ewb_vehicle_no}` : ''}
                    {einv.ewb_valid_until && ` · valid until ${dateTime(einv.ewb_valid_until)} (${fromNow(einv.ewb_valid_until)})`}
                    {!einv.ewb_active && ' · cancelled'}</dd>
                </div>
              )}
              <div className="sm:col-span-2 pt-1"><EwayBillPanel einv={einv} invoice={invoice} onChanged={onChanged} /></div>
            </dl>
          )}
        </div>
      </Card>

      {/* What the portal will check, before anything is sent */}
      {info && (info.needed || einv) && !made && (
        <Card title="Checks before the IRN" icon={RiShieldCheckLine}>
          <ul className="flex flex-col divide-y divide-stroke-soft-200">
            {info.checks.map((c) => (
              <li key={c.key} className="flex flex-wrap items-center gap-3 py-2.5">
                {c.ok ? <RiCheckboxCircleFill className="size-5 text-success-base" />
                  : c.optional ? <RiInformationLine className="size-5 text-text-soft-400" /> : <RiErrorWarningFill className="size-5 text-error-base" />}
                <div className="min-w-0 flex-1">
                  <div className="text-label-sm text-text-strong-950">{c.label}</div>
                  <div className="text-paragraph-xs text-text-sub-600">{c.detail}</div>
                </div>
                {!c.ok && fixLink(c.fix)}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* The bill and the truck, at a glance */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card title="Bill" icon={RiReceiptLine}>
          <Facts items={[
            ['Number', <span className="font-mono">{invoice.number}</span>],
            ['Date', fmtDate(invoice.date)],
            ['Customer', invoice.bill_name],
            ['GSTIN', <span className="font-mono">{invoice.bill_gstin || 'Unregistered'}</span>],
            ['Items', `${invoice.lines.length} line${invoice.lines.length === 1 ? '' : 's'} · HSN ${[...new Set(invoice.lines.map((l) => l.hsn_code).filter(Boolean))].join(', ') || '—'}`],
            ['Taxable value', money(invoice.taxable_value)],
            ['Tax', Number(invoice.igst_amount) ? `IGST ${money(invoice.igst_amount)}` : `CGST ${money(invoice.cgst_amount)} + SGST ${money(invoice.sgst_amount)}`],
            ['Bill total', <b>{money(invoice.grand_total)}</b>],
          ]} />
        </Card>
        <Card title="Truck and route" icon={RiTruckLine}
          actions={<button type="button" className="text-label-xs text-primary-base hover:underline" onClick={() => onGoStage('transport')}>Change</button>}>
          <Facts items={[
            ['From', route ? `${route.from.place} ${route.from.pincode}` : '—'],
            ['To', route ? `${route.to.name}, ${route.to.place} ${route.to.pincode}` : '—'],
            ['Distance', invoice.distance_auto ? 'Worked out by the portal' : `${invoice.distance_km} km${invoice.distance_km ? ` · valid ${validityDays(invoice.distance_km, invoice.vehicle_type === 'O')} day(s)` : ''}`],
            ['Vehicle', invoice.vehicle_no ? <span className="font-mono">{invoice.vehicle_no}{invoice.vehicle_type === 'O' ? ' (over dimensional)' : ''}</span> : invoice.transporter_gstin ? 'Transporter will add' : '—'],
            ['Transporter', [invoice.transporter_name, invoice.transporter_gstin].filter(Boolean).join(' · ') || '—'],
            ['Driver', [invoice.driver_name, invoice.driver_mobile].filter(Boolean).join(' · ') || '—'],
            ['LR', invoice.lr_no ? `${invoice.lr_no}${invoice.lr_date ? ` · ${fmtDate(invoice.lr_date)}` : ''}` : '—'],
            ['Packages', invoice.packages ? `${invoice.packages}${Number(invoice.gross_weight_kg) ? ` · ${invoice.gross_weight_kg} kg` : ''}` : '—'],
          ]} />
        </Card>
      </div>


      {(invoice.job_work || !einv || services) && (
        <InvoiceEwayBills invoiceId={invoice.id} liveElsewhere={ewbMade} />
      )}
    </div>
  )
}
