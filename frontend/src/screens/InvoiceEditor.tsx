import { ShareMenu } from '../components/ShareMenu'
import { DocThroughField } from '../components/DocThrough'
import {
  RiAddLine, RiArrowLeftLine, RiCalculatorLine, RiCloseCircleLine, RiFileList3Line, RiFileTextLine, RiInboxArchiveLine, RiPrinterLine,
  RiQrCodeLine, RiReceiptLine, RiSaveLine, RiSendPlaneLine, RiShoppingCart2Line, RiStickyNoteLine, RiTimeLine,
  RiTruckLine, RiUser3Line, RiCheckLine, RiLockLine, RiArrowDownSLine, RiRouteLine, RiSteering2Line, RiShieldCheckLine, RiArrowRightLine, RiMapPin2Line,
  RiCheckboxCircleFill, RiErrorWarningFill, RiInformationLine, RiFileCopyLine, RiExternalLinkLine, RiCloseLine, RiLoader4Line, RiDeleteBinLine,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError, fetchFile, openFile, qs, type Page } from '../api/client'
import type { DocLine, EInvoiceBrief, EwayBillDoc, EwayPlace, Location, NumberSeries, Party, PartyAddress, PendingOrderLine, Plant, Preview, SalesInvoice, Vehicle, IrnCheck } from '../api/types'
import { useSession } from '../auth/session'
import { AddressBox } from '../components/AddressBox'
import { atLeastAStep, CancelEwbButton, ChangeVehicleButton, DrawnCheck, EwbGenerating, GEN_STEP_MS, EwbRoute, IRN_TEXT, showAnswer, type GenPhase } from '../components/EwbMotion'
import { blankLine, boxesFor, LinesGrid } from '../components/LinesGrid'
import { Lookup } from '../components/Lookup'
import { useStates } from '../components/MasterScreen'
import { BillDetail } from './BillDetail'
import { CancelDialog, EwayBillPanel, VehicleDialog } from './EwayBill'
import { EWB_PORTAL_PRINT, InvoiceEwayBills } from './EwayBills'
import * as ACheckbox from '../alignui/checkbox'
import {
  Button, ButtonLink, Card, Checkbox, cn, ErrorBanner, Facts, Field, fieldError, FormGrid, Loading, Modal, Notice, PageHeader, Select, TextArea,
  StatusBadge, Table, Td, TextButton, TextInput, Th, Tr, useDebounced,
} from '../components/ui'
import { date as fmtDate, dateTime, fromNow, money, plusHours, qty, stillOpen, today } from '../format'
import { ProcessChain } from '../components/ProcessChain'
import { SeriesSelect, seriesForDate } from '../series'
import { CardFigures, Cards } from '../components/CardList'
import { useIsPhone } from '../platform/screen'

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

/** The sale type under the title (CMC S_TYPE): worked out from the lines unless picked. */
const SALE_TYPE_LABEL: Record<string, string> = { TAX: 'Tax invoice', JOB: 'Job work sale', SERVICE: 'Service invoice' }

function toPayload(form: Form) {
  const { lines, annexure: _a, job_work_short: _s, einvoice: _e, ...rest } = form
  return {
    ...rest,
    invoice_type: rest.invoice_type ?? '',
    sale_type: rest.sale_type ?? '',
    manual_ewb_date: rest.manual_ewb_date || null,
    freight_amount: rest.freight_amount || '0',
    tcs_rate: rest.tcs_rate || '0',
    lines: lines
      .filter((l) => l.item)
      .map(({ id: _id, item, description, customer_item_code, qty, rate, discount_pct, order_line, pack_qty, packets, box_breakdown, challan_picks }) => ({
        item, description, customer_item_code, qty, rate, discount_pct: discount_pct || '0', order_line: order_line ?? null,
        challan_picks: rest.job_work ? challan_picks ?? [] : [],
        // Boxes: sent when known; a line without them gets the order's or item's pieces per box on saving.
        ...(pack_qty !== undefined ? { pack_qty: pack_qty || '0' } : {}),
        ...(packets !== undefined ? { packets: packets || 0 } : {}),
        box_breakdown: (box_breakdown ?? '').trim(),
      })),
  }
}

/** A job work series: code BJ or JW, or "job" in its name. */
const isJob = (s: NumberSeries) => s.code === 'BJ' || s.code === 'JW' || /job/i.test(s.name)

/** One open challan line of a customer (GET /gate/pending-challans/). */
interface OpenChallan {
  receipt_line: number; receipt_number: string; receipt_date: string; item: number; item_code: string
  f57_no: string; f57_date: string | null; challan_no: string; location: number | null; location_code: string
  rate: string; balance_qty: string
}

/** The store most of the customer's open challan parts sit in: a job work bill sends them back from there. */
function challanStore(rows: OpenChallan[] | undefined, list: Location[]) {
  const count = new Map<number, number>()
  for (const r of rows ?? []) if (r.location) count.set(r.location, (count.get(r.location) ?? 0) + 1)
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  return best !== undefined && list.some((l) => l.id === best) ? best : undefined
}

/** The job work series when the bill is job work (code BJ or JW, or "job" in its name), else the default series. */
function seriesFor(list: NumberSeries[] | undefined, jobWork: boolean) {
  if (!list?.length) return undefined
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
  const [deleting, setDeleting] = useState(false)
  const discard = useMutation({
    mutationFn: () => api(`/sales/invoices/${id}/`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
      setDeleting(false)
      navigate('/sales/invoices')
    },
  })
  const { can, company } = useSession()
  const states = useStates()
  const locationKey = `erp.invoice.location.${company?.id ?? ''}`
  const [form, setForm] = useState<Form>(blank)
  const [cancelling, setCancelling] = useState<false | 'bill' | 'irn'>(false)
  const [fullForm, setFullForm] = useState(false)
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
  // Series of the store's GSTIN; for a draft, only those of the bill date's financial year (as in CMC, the year is not a choice).
  const draft = (invoice.data?.status ?? 'D') === 'D'
  const seriesList = useMemo(() => {
    const byGstin = (series.data ?? []).filter((s) => !s.gstin || !sellerGstin || s.gstin === sellerGstin)
    return draft ? seriesForDate(byGstin, form.date || today()) : byGstin
  }, [series.data, sellerGstin, draft, form.date])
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
    queryFn: () => api<OpenChallan[]>(`/gate/pending-challans/?party=${form.party}`),
    enabled: Boolean(form.party) && draft,
  })
  // Ticked once per chosen customer: a reload of the series or store lists must not undo the user's own untick
  // (a normal sale to a customer who also has open challans).
  const autoTickedFor = useRef<number | null>(null)
  useEffect(() => {
    if (!isNew || !openChallans.data || !form.party) return
    if (autoTickedFor.current === form.party) {
      // already decided for this customer: only fill a series or store still missing, never change the tick
      if (series.data && !form.series) setForm((f) => ({ ...f, series: seriesFor(seriesList, Boolean(f.job_work)) ?? f.series }))
      return
    }
    autoTickedFor.current = form.party
    const jobWork = openChallans.data.length > 0
    // The parts go back from the store they were received into, not the finished goods store.
    const store = jobWork ? challanStore(openChallans.data, locations.data?.results ?? []) : undefined
    setForm((f) => ({ ...f, job_work: jobWork, series: seriesFor(seriesList, jobWork) ?? f.series, ...(store ? { location: store } : {}) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, openChallans.data, series.data, locations.data])

  useEffect(() => {
    if (invoice.data) setForm({ ...invoice.data, lines: invoice.data.lines })
  }, [invoice.data])
  useEffect(() => {
    if (!isNew) return
    setForm((f) => ({
      ...f,
      series: f.series ?? seriesFor(seriesList, Boolean(f.job_work)),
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
    enabled: Boolean(form.party) && draft,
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && editable) {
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
      pack_qty: r.pack_qty ?? '0', packets: boxesFor(r.open_ended ? 0 : r.balance_qty, r.pack_qty), box_breakdown: '',
    }))
    const first = rows[0]
    set({
      lines: [...existing, ...added],
      order: form.order ?? first?.order ?? null,
      customer_po_no: form.customer_po_no || first?.customer_po_no || '',
      // The PO date comes with the PO number, unless one was already typed in.
      customer_po_date: form.customer_po_no ? form.customer_po_date : first?.customer_po_date ?? null,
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
        {status === 'P' && form.job_work && invoice.data && can('gate.add_nrgpchallan') && (
          <ButtonLink icon={RiTruckLine} to={`/sales/nrgp/new?invoice=${invoice.data.id}`}>Make NRGP</ButtonLink>
        )}
        {!isNew && <ShareMenu pdf={`/sales/invoices/${id}/pdf/`} fileName={`Invoice ${invoice.data?.number ?? id}`} onError={setPostError}
          email={status === 'P' ? { onSend: () => action.mutate({ verb: 'email' }), pending: action.isPending } : undefined} />}
        {status === 'P' && can('sales.cancel_salesinvoice') && (() => {
          const ci = invoice.data?.cancel_info
          const blocked = ci ? !ci.allowed : false
          return (
            <span title={blocked ? ci?.why : ci?.until ? `Can be cancelled until ${dateTime(ci.until)}` : undefined}>
              <Button tone="danger" icon={RiCloseCircleLine} disabled={blocked} onClick={() => setCancelling('bill')}>
                Cancel invoice{!blocked && ci?.until ? ` · ${fromNow(ci.until).replace(/^in /, '')} left` : ''}</Button>
            </span>
          )
        })()}
        {/* A draft that never had a number can be thrown away; a bill that was ever numbered is cancelled instead. */}
        {!isNew && status === 'D' && !invoice.data?.number && can('sales.delete_salesinvoice') && (
          <Button tone="danger" icon={RiDeleteBinLine} onClick={() => setDeleting(true)} disabled={busy}>Delete draft</Button>
        )}
        {editable && <Button icon={RiSaveLine} onClick={saveDraft} disabled={busy}>Save draft (Ctrl+S)</Button>}
        {editable && can('sales.post_salesinvoice') && (
          <Button tone="primary" icon={RiSendPlaneLine} onClick={() => void saveAndPost()} disabled={busy}>Save & post</Button>
        )}
      </PageHeader>
      {deleting && (
        <Modal title="Delete this draft?" icon={RiErrorWarningFill} onClose={() => setDeleting(false)}
          description="The draft has no number yet, so nothing is lost from the bill series. Its lines and any challans it picked are freed."
          footer={<>
            <Button onClick={() => setDeleting(false)}>Back</Button>
            <Button tone="danger" icon={RiDeleteBinLine} disabled={discard.isPending} onClick={() => discard.mutate()}>
              {discard.isPending ? 'Deleting…' : 'Delete draft'}</Button>
          </>}>
          <ErrorBanner error={discard.error} />
          <p className="text-paragraph-sm text-text-sub-600">
            Draft #{id}{invoice.data?.party_name ? ` for ${invoice.data.party_name}` : ''}, {form.lines.filter((l) => l.item).length} line(s).
          </p>
        </Modal>
      )}
      <ErrorBanner error={err instanceof Error ? gridLineNumbers(err.message, form.lines) : err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {preview.error && editable && <Notice tone="warning">Totals preview: {(preview.error as Error).message}</Notice>}
      {/* An order past its valid-until date: CMC warns and bills anyway, so do we. */}
      {(invoice.data?.order_warnings ?? []).map((w) => <Notice key={w} tone="warning">{w} You can still bill it.</Notice>)}

      <StageTabs stage={shownStage} onChange={setStage} invoice={status === 'P' ? invoice.data ?? null : null}
        cancelled={status === 'X' ? invoice.data ?? null : null} />

      {shownStage === 'bill' && <div className="flex flex-col gap-6">
        {/* Job work: the customer's order, challans and material receipts these parts came in on. */}
        {!isNew && form.job_work && invoice.data && <ProcessChain kind="invoice" id={invoice.data.id} />}
        {/* Posted or cancelled: the bill reads as a summary first; "Full form" shows the entry form as posted. */}
        {status !== 'D' && !fullForm && invoice.data ? (
          <BillDetail invoice={invoice.data} onShowForm={() => setFullForm(true)}
            onOpened={() => { setNotice(`${invoice.data?.number} is open for editing. Post it again when it is right; it keeps its number.`) }} />
        ) : <>
        {status !== 'D' && (
          <div className="flex items-center justify-between gap-3 rounded-xl bg-bg-weak-50 px-4 py-2.5 text-paragraph-sm text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">
            <span>The entry form as the bill was posted.</span>
            <Button size="xsmall" icon={RiArrowLeftLine} onClick={() => setFullForm(false)}>Back to summary</Button>
          </div>
        )}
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
                  <SeriesSelect list={seriesList} value={form.series} next={false} onChange={(id) => {
                    // A domestic sale series means it isn't job work, and a job work series means it is.
                    const picked = seriesList.find((x) => x.id === id)
                    const jw = picked ? isJob(picked) : Boolean(form.job_work)
                    const store = jw ? challanStore(openChallans.data, locations.data?.results ?? []) : undefined
                    set({ series: id, job_work: jw, ...(jw !== Boolean(form.job_work) && !posManual ? { place_of_supply: null } : {}), ...(store && jw && !form.job_work ? { location: store } : {}) })
                  }} />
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
                      onChange={(v) => {
                        const store = v ? challanStore(openChallans.data, locations.data?.results ?? []) : undefined
                        set({ job_work: v, ...(posManual ? {} : { place_of_supply: null }), ...(editable ? { series: seriesFor(seriesList, v) ?? form.series } : {}), ...(store ? { location: store } : {}) })
                      }} />
                    <label className="flex items-center gap-2 text-paragraph-sm text-text-sub-600">
                      Printed as
                      <select className="rounded-md border border-stroke-soft-200 bg-bg-white-0 px-2 py-1 text-paragraph-sm text-text-strong-950"
                        value={form.sale_type ?? ''} onChange={(e) => set({ sale_type: e.target.value as Form['sale_type'] })} aria-label="Sale type">
                        <option value="">Worked out{form.sale_type_shown ? ` (${SALE_TYPE_LABEL[form.sale_type_shown]})` : ''}</option>
                        <option value="TAX">Tax invoice</option>
                        <option value="JOB">Job work sale</option>
                        <option value="SERVICE">Service invoice</option>
                      </select>
                    </label>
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
            party={form.party} date={form.date} showCustomerCode showBoxes />
          <PackingRow form={form} editable={editable} set={set} isNew={isNew} />
        </Card>

        {form.job_work && (invoice.data || editable) && (
          <JobWorkAnnexure invoice={invoice.data} editable={editable} lines={form.lines} party={form.party ?? null} date={form.date ?? today()}
            onPicks={(i, picks) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, challan_picks: picks } : l)) })} />
        )}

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
          <StepFooter status={<>
            <span>{form.lines.filter((l) => l.item).length} line{form.lines.filter((l) => l.item).length === 1 ? '' : 's'}</span>
            <span aria-hidden>·</span>
            <span className="hidden sm:inline">Taxable <span className="tabular-nums text-text-strong-950">{money(Number(totals?.taxable_value ?? 0) - Number(totals?.freight_amount ?? 0))}</span></span>
            <span aria-hidden className="hidden sm:inline">·</span>
            <span className="hidden sm:inline">GST <span className="tabular-nums text-text-strong-950">{money(Number(totals?.cgst_amount ?? 0) + Number(totals?.sgst_amount ?? 0) + Number(totals?.igst_amount ?? 0))}</span></span>
            <span aria-hidden className="hidden sm:inline">·</span>
            <span className="whitespace-nowrap">Grand total <strong className="text-label-lg tabular-nums text-text-strong-950">₹&nbsp;{money(totals?.grand_total ?? 0)}</strong></span>
          </>}>
            <Button icon={RiSaveLine} onClick={saveDraft} disabled={busy}>Save draft</Button>
            {can('sales.post_salesinvoice') && (
              <Button tone="primary" icon={RiSendPlaneLine} onClick={() => void saveAndPost()} disabled={busy}>Save & post</Button>
            )}
          </StepFooter>
        )}
        </>}
        {/* Posted: the bill is done, so the bar points to the next step. */}
        {status === 'P' && invoice.data && (() => {
          const inv = invoice.data
          // The next tab in order, whatever is already made, so the bar always matches the step bar above.
          // Only a bill of services (no e-way bill step) goes straight to the IRN.
          const toEwb = needsTransport(inv)
          return (
            <StepFooter status={<>
              <RiCheckboxCircleFill className="size-5 text-success-base" />
              <span>Bill posted · <span className="whitespace-nowrap">Grand total <strong className="text-label-lg tabular-nums text-text-strong-950">₹&nbsp;{money(inv.grand_total)}</strong></span></span>
            </>}>
              <Button tone="primary" icon={RiArrowRightLine} onClick={() => setStage(toEwb ? 'transport' : 'irn')}>
                {toEwb ? 'Next: E-way bill' : 'Next: IRN'}</Button>
            </StepFooter>
          )
        })()}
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
            onBack={() => setStage('bill')}
            onSkip={() => setStage('irn')} />
        </div>
      )}
      {invoice.data && status === 'P' && shownStage === 'irn' && (
        <IrnStep invoice={invoice.data} onGoStage={setStage} onCancel={() => setCancelling('irn')} onChanged={() => void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', id] })}
          onEnterDistance={() => { setAskDistance((n) => n + 1); setStage('transport') }} />
      )}

      {cancelling && invoice.data && (
        <CancelInvoiceDialog invoice={invoice.data} fromIrn={cancelling === 'irn'}
          onClose={(cancelled) => {
            setCancelling(false)
            void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
            void queryClient.invalidateQueries({ queryKey: ['/gst/eway-bills'] })
            if (cancelled) { setStage('bill'); setNotice('Invoice cancelled.') }
          }} />
      )}
      {picking && form.party && <OrderPicker party={form.party} onClose={() => setPicking(false)} onPick={addOrderLines} />}
    </div>
  )
}

type StepState = 'wait' | 'now' | 'done' | 'failed'

/** Cancelling a posted invoice: first the reason, then each cancellation runs in turn on screen, in this order:
 *  e-way bills (each its own request), then the IRN and the invoice together (one request). Every step shows for at
 *  least GEN_STEP_MS, and a refusal is shown on the step that failed, with what was already done kept ticked. */
function CancelInvoiceDialog({ invoice, onClose, fromIrn }: { invoice: SalesInvoice; onClose: (cancelled: boolean) => void; fromIrn?: boolean }) {
  const { can } = useSession()
  const ci = invoice.cancel_info
  const also = ci?.also ?? []
  const withIrn = also.some((a) => a.kind === 'IRN')
  const ewbs = also.filter((a) => a.kind !== 'IRN')
  const steps = [
    ...also.map((a) => ({ label: a.kind, no: a.no, until: a.until, url: a.url })),
    { label: `Invoice ${invoice.number}`, no: 'Stock back, accounts reversed', until: null, url: null },
  ]
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  const [state, setState] = useState<StepState[]>(steps.map(() => 'wait'))
  const [error, setError] = useState('')
  const [run, setRun] = useState<'form' | 'running' | 'done' | 'failed'>('form')
  const mark = (i: number, st: StepState) => setState((x) => x.map((v, k) => (k === i ? st : v)))
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

  const go = async () => {
    setTouched(true)
    if (!reason.trim()) return
    setRun('running'); setError('')
    // Each e-way bill on its own (when this user may), then one request for whatever is left. `with_invoice` makes
    // the server check the whole bill (IRN deadline included) against its clock before cancelling the first one,
    // so a deadline that passed while this page was open stops the run before anything is cancelled.
    const own = can('gst.manage_ewaybill') ? steps.map((st, i) => (st.url ? i : -1)).filter((i) => i >= 0) : []
    const calls: { idx: number[]; send: () => Promise<unknown> }[] = [
      ...own.map((i) => ({ idx: [i], send: () => api(steps[i].url!, { method: 'POST', json: { reason_code: 2, remarks: reason.trim().slice(0, 50), with_invoice: true } }) })),
      { idx: steps.map((_, i) => i).filter((i) => !own.includes(i)),
        send: () => api(`/sales/invoices/${invoice.id}/cancel/`, { method: 'POST', json: { reason: reason.trim() } }) },
    ]
    for (const call of calls) {
      const started = Date.now()
      mark(call.idx[0], 'now')
      try {
        await call.send()
      } catch (e) {
        await pause(Math.max(0, GEN_STEP_MS - (Date.now() - started)))
        mark(call.idx[0], 'failed')
        setError(e instanceof ApiError ? e.message : 'The portal did not answer. Try again.')
        setRun('failed')
        return
      }
      await pause(Math.max(0, GEN_STEP_MS - (Date.now() - started)))
      // One request may have done several steps (IRN and invoice): tick them one after another.
      for (const [n, i] of call.idx.entries()) {
        if (n > 0) { mark(i, 'now'); await pause(GEN_STEP_MS) }
        mark(i, 'done')
      }
    }
    setRun('done')
  }

  const busy = run === 'running'
  return (
    <Modal title={run === 'done' ? (fromIrn ? 'IRN and invoice cancelled' : 'Invoice cancelled') : fromIrn ? 'Cancel this IRN?' : 'Cancel this invoice?'} icon={run === 'done' ? RiCheckboxCircleFill : RiErrorWarningFill}
      description={run === 'done' ? `${invoice.number} and everything below are cancelled.` : 'Cancelled documents stay in the register with this reason.'}
      onClose={() => { if (!busy) onClose(run === 'done') }}
      footer={run === 'form' ? <>
        <Button onClick={() => onClose(false)}>Back</Button>
        <Button tone="danger" icon={RiCloseCircleLine} onClick={() => void go()}>
          {(() => {
            const kinds = ['invoice', ...also.map((a) => (a.kind === 'IRN' ? 'IRN' : a.kind.toLowerCase())).filter((k, i, all) => all.indexOf(k) === i)]
            if (fromIrn) return `Cancel IRN${ewbs.length ? ', e-way bill' : ''} and invoice`
            return `Cancel ${kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}` : 'invoice'}`
          })()}</Button>
      </> : <Button tone={run === 'done' ? 'primary' : 'neutral'} disabled={busy} onClick={() => onClose(run === 'done')}>{busy ? 'Cancelling…' : 'Close'}</Button>}>
      <div className="flex flex-col gap-3">
        {/* The rule the user must know before an IRN goes: the bill goes with it, for good. */}
        {run === 'form' && withIrn && (
          <div role="alert" className="ewb-fade flex gap-3 rounded-xl bg-warning-lighter px-4 py-3 ring-1 ring-inset ring-warning-light">
            <RiErrorWarningFill className="mt-0.5 size-5 shrink-0 text-warning-base" />
            <div className="flex flex-col gap-1 text-paragraph-sm text-text-strong-950">
              <b className="text-label-sm">Cancelling the IRN cancels bill {invoice.number} too</b>
              <span>This bill number can never get another IRN, so the bill cannot be kept or edited without one.</span>
              {ewbs.length > 0 && <span>The e-way bill{ewbs.length > 1 ? 's' : ''} <span className="font-mono">{ewbs.map((e) => e.no).join(', ')}</span> made for it {ewbs.length > 1 ? 'are' : 'is'} cancelled as well.</span>}
              <span className="text-text-sub-600">To correct the bill, make a new one after this: it gets the next number, its own e-way bill and IRN.</span>
            </div>
          </div>
        )}
        {run === 'form' && <p className="m-0 text-paragraph-sm text-text-sub-600">
          {also.length ? 'These are cancelled on the government portals too, in this order:' : 'No IRN or e-way bill is live for this invoice: only the invoice is cancelled.'}</p>}
        <ol className="m-0 flex flex-col gap-2 p-0">
          {steps.map((st, i) => {
            const v = state[i]
            return (
              <li key={st.no + i} className={cn('flex items-center gap-3 rounded-xl px-3 py-2 ring-1 ring-inset transition-colors',
                v === 'done' ? 'bg-success-lighter ring-transparent' : v === 'failed' ? 'bg-error-lighter ring-transparent' : v === 'now' ? 'bg-primary-alpha-10 ring-primary-base' : 'bg-bg-weak-50 ring-stroke-soft-200')}>
                <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full text-label-xs',
                  v === 'done' ? 'ewb-pop bg-success-base text-static-white' : v === 'failed' ? 'bg-error-base text-static-white' : v === 'now' ? 'text-primary-base' : 'bg-error-lighter text-error-base')}>
                  {v === 'done' ? <RiCheckLine className="size-4" /> : v === 'failed' ? <RiCloseLine className="size-4" /> : v === 'now' ? <RiLoader4Line className="size-5 animate-spin" /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-label-sm text-text-strong-950">{st.label}</span>
                  <span className="block truncate font-mono text-paragraph-xs text-text-sub-600">{st.no}</span>
                </span>
                <span className="whitespace-nowrap text-paragraph-xs text-text-sub-600">
                  {v === 'done' ? 'Cancelled' : v === 'now' ? 'Cancelling…' : v === 'failed' ? 'Not cancelled' : st.until ? `${fromNow(st.until).replace(/^in /, '')} left` : ''}
                </span>
              </li>
            )
          })}
        </ol>
        {run === 'failed' && <Notice tone="error">{error}{state.some((x) => x === 'done') ? ' The steps ticked above are already cancelled on the portal.' : ''}</Notice>}
        {run === 'form' && also.length > 0 && <Notice tone="warning">This can't be undone. All the 24-hour limits are checked before any portal is told.</Notice>}
        {run === 'form' && (
          <Field label="Reason" error={touched && !reason.trim() ? 'Enter a reason.' : undefined}>
            {/* With an IRN the warning above must be read first, so the box doesn't grab focus and scroll it away. */}
            <TextInput autoFocus={!withIrn} value={reason} onChange={setReason} maxLength={200} />
          </Field>
        )}
      </div>
    </Modal>
  )
}

/** The customer's 57F4 challans this invoice sends parts back against (printed as the "Job work only" annexure). */
function JobWorkAnnexure({ invoice, editable, lines, party, date, onPicks }: {
  invoice?: SalesInvoice; editable: boolean; lines: DocLine[]; party: number | null; date: string
  onPicks: (index: number, picks: { receipt_line: number; qty: string }[]) => void
}) {
  const rows = invoice?.annexure ?? []
  const [choosing, setChoosing] = useState<number | null>(null)
  const unsaved = lines.some((l, i) => JSON.stringify(l.challan_picks ?? []) !== JSON.stringify(invoice?.lines?.[i]?.challan_picks ?? []))
  const isPhone = useIsPhone()
  const goods = rows.reduce((sum, r) => sum + Number(r.value), 0)
  return (
    <Card title="Job work annexure" icon={RiInboxArchiveLine}
      description={editable ? 'Your chosen challans first, the rest matched oldest challan first, when you save the draft' : "Customer's challans this invoice returns parts against"}>
      {editable && party && (
        <div className="mb-3 flex flex-col gap-1.5">
          {lines.map((l, i) => l.item && (
            <div key={l.id ?? l._k ?? i} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-bg-weak-50 px-3 py-2 text-paragraph-sm ring-1 ring-inset ring-stroke-soft-200">
              <span className="font-medium text-text-strong-950">Line {i + 1} · {l.item_code ?? ''}</span>
              <span className="text-text-sub-600">{qty(l.qty)}</span>
              <span className="text-paragraph-xs text-text-sub-600">
                {l.challan_picks?.length ? `Chosen: ${l.challan_picks.map((p) => `${qty(p.qty)}`).join(' + ')} from ${l.challan_picks.length} challan${l.challan_picks.length === 1 ? '' : 's'}` : 'Oldest challan first'}
              </span>
              <TextButton className="ml-auto" onClick={() => setChoosing(i)} aria-label={`Choose challans for line ${i + 1}`}>Choose challans</TextButton>
            </div>
          ))}
          {unsaved && <Notice tone="information">Save the draft to match the lines to the challans you chose.</Notice>}
        </div>
      )}
      {choosing !== null && lines[choosing]?.item && party && (
        <ChallanPicker line={lines[choosing]} lineNo={choosing + 1} party={party} date={date} onClose={() => setChoosing(null)}
          onPick={(picks) => { onPicks(choosing, picks); setChoosing(null) }} />
      )}
      {(invoice?.job_work_short ?? []).map((s) => (
        <Notice key={s.line_no} tone="warning">
          Line {s.line_no}: {qty(s.missing_qty)} {s.item_code} is more than is left on the customer's challans. The invoice can't be posted until the
          challan is received at the gate (job work receipt) or the quantity is reduced.
        </Notice>
      ))}
      {!invoice ? null : rows.length === 0 ? <p className="py-4 text-center text-paragraph-sm text-text-sub-600">{editable ? 'Save the draft to match the lines to challans.' : 'No challans matched.'}</p> : isPhone ? (
        <Cards items={rows} getKey={(r) => `${r.receipt_line}-${r.invoice_line_no}`} render={(r) => (
          <span className="flex min-w-0 flex-col gap-1 text-left">
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate text-label-md text-text-strong-950">{r.item_code} <span className="text-paragraph-xs font-normal text-text-sub-600">{r.uom}</span></span>
              <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(r.qty)} <span className="text-paragraph-xs font-normal text-text-sub-600">₹ {money(r.value)}</span></span>
            </span>
            <CardFigures items={[['Received', qty(r.received_qty)], ['Sent before', qty(r.previous_qty)], ['Balance', qty(r.balance_qty)]]} />
            <span className="text-paragraph-xs text-text-sub-600">57F4 {r.f57_no} · {fmtDate(r.f57_date)} · {r.receipt_number}</span>
          </span>
        )} />
      ) : (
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
          {invoice?.grand_total && <> · e-way bill value (parts + this invoice): <span className="font-medium text-text-strong-950">₹ {money(goods + Number(invoice.grand_total))}</span></>}
        </p>
      )}
    </Card>
  )
}

/** Pick which of the customer's open challans a job work line sends parts back against, and how many from each. */
function ChallanPicker({ line, lineNo, party, date, onClose, onPick }: {
  line: DocLine; lineNo: number; party: number; date: string
  onClose: () => void; onPick: (picks: { receipt_line: number; qty: string }[]) => void
}) {
  const open = useQuery({
    queryKey: ['/gate/pending-challans', 'pick', party, line.item, date],
    queryFn: () => api<OpenChallan[]>(`/gate/pending-challans/${qs({ party, item: line.item ?? undefined, as_on: date })}`),
  })
  const rows = (open.data ?? []).filter((r) => Number(r.balance_qty) > 0)
  const [take, setTake] = useState<Record<number, string>>(() => Object.fromEntries((line.challan_picks ?? []).map((p) => [p.receipt_line, String(p.qty)])))
  const total = Object.values(take).reduce((a, v) => a + (Number(v) || 0), 0)
  const need = Number(line.qty) || 0
  const over = rows.find((r) => Number(take[r.receipt_line] || 0) > Number(r.balance_qty))
  const picks = rows.filter((r) => Number(take[r.receipt_line] || 0) > 0).map((r) => ({ receipt_line: r.receipt_line, qty: String(Number(take[r.receipt_line])) }))
  const isPhone = useIsPhone()
  const setTakeFor = (line: number, v: string) => setTake((t) => ({ ...t, [line]: v.replace(/[^\d.]/g, '') }))
  return (
    <Modal title={`Choose challans for line ${lineNo}`} wide onClose={onClose}
      description={`${line.item_code ?? ''} · ${qty(line.qty)} on this line. Anything not chosen here is taken from the oldest challans.`}
      footer={
        <>
          <span className={cn('mr-auto text-paragraph-sm', total > need ? 'text-error-base' : 'text-text-sub-600')}>Chosen {qty(String(total))} of {qty(line.qty)}</span>
          <Button onClick={() => onPick([])}>Oldest first</Button>
          <Button tone="primary" disabled={total > need || Boolean(over)} onClick={() => onPick(picks)}>Use these</Button>
        </>
      }>
      <ErrorBanner error={open.error} />
      {over && <Notice tone="error">Challan {over.f57_no} has only {qty(over.balance_qty)} left.</Notice>}
      {open.isLoading ? <Loading /> : rows.length === 0 ? <p className="py-10 text-center text-paragraph-sm text-text-sub-600">No open challans for this item.</p> : isPhone ? (
        // Phones: one card per challan, with a big box for how many to take from it.
        <div className="flex flex-col gap-2">
          {rows.map((r) => (
            <div key={r.receipt_line} className={cn('list-card', Number(take[r.receipt_line] || 0) > 0 && 'is-picked')}>
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">57F4 {r.f57_no}</span>
                <span className="shrink-0 text-paragraph-sm tabular-nums text-text-sub-600">Left {qty(r.balance_qty)}</span>
              </span>
              <span className="block text-paragraph-sm text-text-sub-600">
                {[fmtDate(r.f57_date), r.challan_no && `Challan ${r.challan_no}`, r.receipt_number, r.location_code, `₹ ${money(r.rate)}`].filter(Boolean).join(' · ')}
              </span>
              <TextInput className="mt-2 w-full" size="medium" align="right" inputMode="decimal" value={take[r.receipt_line] ?? ''} placeholder="Take 0"
                onChange={(v) => setTakeFor(r.receipt_line, v)} aria-label={`Take from challan ${r.f57_no}`} />
            </div>
          ))}
        </div>
      ) : (
        <Table dense>
          <thead><tr><Th>57F4 no. / date</Th><Th>Party challan</Th><Th>Receipt</Th><Th>Store</Th><Th align="right">Left</Th><Th align="right">Rate</Th><Th align="right">Take</Th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Tr key={r.receipt_line}>
                <Td className="whitespace-nowrap">{r.f57_no} <span className="text-paragraph-xs text-text-sub-600">{fmtDate(r.f57_date)}</span></Td>
                <Td className="whitespace-pre">{r.challan_no}</Td>
                <Td className="whitespace-nowrap">{r.receipt_number} <span className="text-paragraph-xs text-text-sub-600">{fmtDate(r.receipt_date)}</span></Td>
                <Td>{r.location_code}</Td>
                <Td align="right">{qty(r.balance_qty)}</Td>
                <Td align="right">{money(r.rate)}</Td>
                <Td align="right">
                  <TextInput className="w-24" align="right" inputMode="decimal" value={take[r.receipt_line] ?? ''} placeholder="0"
                    onChange={(v) => setTakeFor(r.receipt_line, v)} aria-label={`Take from challan ${r.f57_no}`} />
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Modal>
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

/** Packing note and total packages under the lines: packages add up the lines' boxes unless typed. */
function PackingRow({ form, editable, set, isNew }: { form: Form; editable: boolean; set: (patch: Partial<Form>) => void; isNew: boolean }) {
  const fromLines = form.lines.reduce((s, l) => s + (l.item ? Number(l.packets || 0) : 0), 0)
  const manual = Boolean(form.packages_manual) || (!fromLines && Number(form.packages) > 0)
  const shown = manual ? form.packages ?? 0 : fromLines
  return (
    <FormGrid as="fieldset" disabled={!editable} className="mt-3 px-2">
      <Field label="Packages" hint={manual ? 'Typed by hand' : 'The boxes on the lines added up'}>
        <TextInput type="number" min={0} step={1} value={String(shown)}
          onChange={(v) => set({ packages: Math.max(0, Math.round(Number(v) || 0)), packages_manual: true })}
          suffix={manual && fromLines && editable
            ? <TextButton tone="gray" onClick={() => set({ packages: fromLines, packages_manual: false })}>Use {fromLines}</TextButton>
            : undefined} />
      </Field>
      <Field label="Packing" hint="Printed with the packages, e.g. 13 BIN">
        <TextInput value={form.packing_note ?? ''} maxLength={40} onChange={(v) => set({ packing_note: v })} />
      </Field>
      <DocThroughField base="/sales/invoices" isNew={isNew} kind="bill" value={form.doc_through} onChange={(v) => set({ doc_through: v })} />
    </FormGrid>
  )
}

function OrderPicker({ party, onClose, onPick }: { party: number; onClose: () => void; onPick: (rows: PendingOrderLine[]) => void }) {
  const pending = useQuery({
    queryKey: ['pending-lines', party],
    queryFn: () => api<PendingOrderLine[]>(`/sales/orders/pending-lines/?party=${party}`),
  })
  const [chosen, setChosen] = useState<Set<number>>(new Set())
  const rows = pending.data ?? []
  const isPhone = useIsPhone()
  const toggle = (id: number, on: boolean) => {
    const next = new Set(chosen)
    if (on) next.add(id)
    else next.delete(id)
    setChosen(next)
  }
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
      {pending.isLoading ? <Loading /> : rows.length === 0 ? <p className="py-10 text-center text-paragraph-sm text-text-sub-600">No open order lines for this customer.</p> : isPhone ? (
        <Cards items={rows} getKey={(r) => r.order_line} picked={(r) => chosen.has(r.order_line)} onOpen={(r) => toggle(r.order_line, !chosen.has(r.order_line))}
          render={(r) => (
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
              <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}</span>
              <CardFigures items={[
                ['Ordered', r.open_ended ? 'Open' : qty(r.ordered_qty)],
                ['Balance', r.open_ended ? 'No limit' : qty(r.balance_qty)],
                ['Rate', money(r.rate)],
              ]} />
              <span className="truncate text-paragraph-sm text-text-sub-600">{[r.order_number, fmtDate(r.order_date), r.customer_po_no && `PO ${r.customer_po_no}`].filter(Boolean).join(' · ')}</span>
            </span>
          )} />
      ) : (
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
                <Td className="whitespace-nowrap">{r.order_number} <span className="text-paragraph-xs text-text-sub-600">{fmtDate(r.order_date)}</span>
                  {r.expired && <span className="ml-1.5" title="The order's validity has ended; you can still bill it"><StatusBadge status="PENDING" label={`Valid until ${fmtDate(r.valid_upto)}`} /></span>}</Td>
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
  // Job work moves the customer's parts back even when the lines carry the plating SAC (99xx).
  return Boolean(inv.job_work) || inv.lines.some((l) => !String(l.hsn_code ?? '').startsWith('99'))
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
function StageTabs({ stage, onChange, invoice, cancelled }: { stage: Stage; onChange: (s: Stage) => void; invoice: SalesInvoice | null; cancelled?: SalesInvoice | null }) {
  if (cancelled) return <CancelledStages invoice={cancelled} />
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
      // Ticked only once an e-way bill exists (or none is needed); filled-in details alone are not done.
      done: Boolean(invoice && (noGoods || invoice.ewb_numbers?.length)),
    },
    {
      key: 'irn', label: 'IRN', open: transportOk,
      note: !invoice || !transportOk ? 'Opens after the e-way bill'
        : einv ? (einv.status === 'GENERATED' ? 'Generated' : einv.status === 'PENDING' ? 'To generate' : einv.status.toLowerCase())
        : invoice.irn_info?.needed ? 'Not generated' : 'Not needed',
      // Done when made, or when this bill needs none.
      done: Boolean(invoice && transportOk && (irnMade(invoice) || (!einv && !invoice.irn_info?.needed))),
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

/** The same bar at the foot of every step and sub-tab: Back on the left, where things stand in the middle,
 *  the next action on the right. It stays in view at the bottom of the screen. */
function StepFooter({ back, status, children }: { back?: { label: string; onClick: () => void }; status?: ReactNode; children?: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-2xl bg-bg-white-0/90 px-5 py-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 backdrop-blur">
      {back && <Button icon={RiArrowLeftLine} onClick={back.onClick}>{back.label}</Button>}
      <div className="flex min-w-0 flex-1 max-sm:basis-full flex-wrap items-center gap-x-3 gap-y-1 text-paragraph-sm text-text-sub-600">{status}</div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

/** The step bar of a cancelled bill: each step says what became of it, nothing opens. */
function CancelledStages({ invoice }: { invoice: SalesInvoice }) {
  // Every step is closed with the bill; each says what was cancelled on the portal, or that none was made.
  const gone = invoice.cancel_info?.cancelled ?? []
  const ewbs = gone.filter((g) => g.kind === 'E-way bill').map((g) => g.no)
  const irn = gone.find((g) => g.kind === 'IRN')
  const steps = [
    { label: 'Bill', note: `${invoice.number} · cancelled${invoice.cancelled_at ? ` ${dateTime(invoice.cancelled_at)}` : ''}` },
    { label: 'E-way bill', note: ewbs.length ? `${ewbs.join(', ')} · cancelled` : !needsTransport(invoice) ? 'Not needed: services only' : 'None made · cancelled with the bill' },
    { label: 'IRN', note: irn ? `Cancelled${irn.at ? ` ${dateTime(irn.at)}` : ''}` : 'None made · cancelled with the bill' },
  ]
  return (
    <div className="mb-6 grid gap-2 rounded-2xl bg-bg-white-0 p-2 ring-1 ring-inset ring-stroke-soft-200 sm:grid-cols-3" aria-label="Stages of the bill">
      {steps.map((t, i) => (
        <div key={t.label} className="flex items-center gap-3 rounded-xl bg-error-lighter px-3 py-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-error-base text-static-white">
            <RiCloseLine className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block text-label-sm text-text-strong-950">{i + 1}. {t.label}</span>
            <span className="block truncate text-paragraph-xs text-error-base" title={t.note}>{t.note}</span>
          </span>
        </div>
      ))}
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

function PlaceBox({ title, place, note, onChange, onAdd, addLabel, children }: { title: string; place?: EwayPlace; note?: ReactNode; onChange?: () => void; onAdd?: () => void; addLabel?: string; children?: ReactNode }) {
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
      {onAdd && (
        <button type="button" onClick={onAdd} className="mt-2.5 inline-flex items-center gap-1 text-label-xs text-primary-base hover:underline">
          <RiAddLine className="size-3.5" />{addLabel ?? 'Add address'}
        </button>
      )}
    </div>
  )
}

/** A new address straight from the route page: one of our plants (goods leave from) or a customer delivery address. */
function AddAddressDialog({ side, invoice, onClose, onAdded }: {
  side: 'from' | 'to'; invoice: SalesInvoice; onClose: () => void; onAdded: (id: number) => void
}) {
  const states = useStates()
  const ours = side === 'from'
  const [f, setF] = useState({ code: '', name: ours ? '' : invoice.party_name ?? '', gstin: '', address1: '', address2: '', city: '', state: null as number | null, pincode: '' })
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }))
  const save = useMutation({
    mutationFn: async () => {
      if (ours) {
        const p = await api<Plant>('/masters/plants/', { method: 'POST', json: { ...f, code: f.code.trim().toUpperCase(), gstin: f.gstin.trim().toUpperCase() } })
        return p.id
      }
      // Addresses are saved with the customer: send the ones it has plus the new one.
      const party = await api<Party>(`/masters/parties/${invoice.party}/`)
      const mine: PartyAddress = { name: f.name, gstin: f.gstin.trim().toUpperCase(), address1: f.address1, address2: f.address2, city: f.city, state: f.state, pincode: f.pincode }
      const after = await api<Party>(`/masters/parties/${invoice.party}/`, { method: 'PATCH', json: { addresses: [...(party.addresses ?? []), mine] } })
      const known = new Set((party.addresses ?? []).map((a) => a.id))
      return (after.addresses ?? []).find((a) => !known.has(a.id))?.id ?? 0
    },
    onSuccess: (id) => onAdded(id),
  })
  // A plant's errors come per field; a customer address's come as one message for the address list.
  const err = (name: string) => fieldError(save.error, name)
  const FIELDS = ['code', 'name', 'address1', 'address2', 'city', 'pincode', 'state', 'gstin']
  const general = save.error != null && !(save.error instanceof ApiError && FIELDS.some((k) => save.error instanceof ApiError && save.error.fields[k]))
  return (
    <Modal title={ours ? 'Add a plant' : `Add a delivery address`} icon={RiMapPin2Line}
      description={ours ? 'Saved in the plant master. Goods can then leave from it.' : `Saved with ${invoice.party_name ?? 'the customer'}. Goods can then go to it.`}
      onClose={onClose}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button tone="primary" icon={RiSaveLine} disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save and use it'}</Button>
      </>}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        {general && <ErrorBanner error={save.error} />}
        <div className={cn('grid gap-3', ours && 'grid-cols-[110px_1fr]')}>
          {ours && <Field label="Code" required error={err('code')}><TextInput value={f.code} maxLength={10} placeholder="U3" onChange={(v) => set({ code: v })} /></Field>}
          <Field label={ours ? 'Plant name' : 'Name'} required error={err('name')}><TextInput value={f.name} onChange={(v) => set({ name: v })} /></Field>
        </div>
        <Field label="Address" required error={err('address1') ?? err('address2')}>
          <AddressBox address1={f.address1} address2={f.address2} onChange={(l) => set(l)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="City" required error={err('city')}><TextInput value={f.city} onChange={(v) => set({ city: v })} /></Field>
          <Field label="PIN code" required error={err('pincode')}><TextInput value={f.pincode} maxLength={6} inputMode="numeric" onChange={(v) => set({ pincode: v.replace(/\D/g, '') })} /></Field>
        </div>
        <Field label="State" required error={err('state')}>
          <Select value={f.state ?? ''} placeholder="Choose state" options={(states.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
            onChange={(v) => set({ state: v ? Number(v) : null })} />
        </Field>
        <Field label="GSTIN" error={err('gstin')} hint={ours ? 'Only if this plant has its own GST registration. Needed for a plant in another state.' : 'If this place has its own GSTIN.'}>
          <TextInput value={f.gstin} maxLength={15} onChange={(v) => set({ gstin: v.toUpperCase() })} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

function TransportStep({ invoice, locked, addressFixed, onSaved, onNext, onBack, onSkip, askDistance, onChangeAddress, page, setPage }: {
  /** locked: an e-way bill is live. addressFixed: the IRN is made, which carries the addresses. */
  invoice: SalesInvoice; locked: boolean; addressFixed: boolean; onSaved: (generated: boolean) => void; onNext: () => void; onBack: () => void; onSkip: () => void; askDistance: number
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
  const queryClient = useQueryClient()
  // Adding a plant or a delivery address from here, without leaving the bill.
  const [adding, setAdding] = useState<'from' | 'to' | null>(null)
  const [added, setAdded] = useState('')
  const canAddFrom = editable && !addressFixed && can('masters.add_plant')
  const canAddTo = editable && !addressFixed && can('masters.change_party')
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

  const navigate = useNavigate()
  // Once an e-way bill is live, step 2 shows what was sent; the three pages open only on request (read only).
  const live = invoice.ewb_numbers?.[0]
  const [showForm, setShowForm] = useState(false)
  const [ewbDialog, setEwbDialog] = useState<'vehicle' | 'cancel' | null>(null)
  useEffect(() => { if (!live) setShowForm(false) }, [live])
  // While generating: which step the request is on, for the progress panel. justMade: the number just arrived.
  const [phase, setPhase] = useState<GenPhase | null>(null)
  const [justMade, setJustMade] = useState(false)
  // Why the last try to generate failed; shown in a red bar until the next try.
  const [failed, setFailed] = useState('')
  useEffect(() => { if (invoice.ewb_numbers?.length) setPhase(null) }, [invoice.ewb_numbers?.length])
  useEffect(() => { if (!justMade) return; const t = setTimeout(() => setJustMade(false), 6000); return () => clearTimeout(t) }, [justMade])
  // Save the transport details and, unless "save only", generate the e-way bill from them.
  const save = useMutation({
    mutationFn: async (generate: boolean = true) => {
      // Each step ticks when its real request returns, and stays at least 0.3 s (GEN_STEP_MS).
      const step = generate ? atLeastAStep : <T,>(w: () => Promise<T>) => w()
      if (generate) { setPhase('saving'); setFailed('') }
      // Locked (IRN made): the saved details are final, so only generate.
      await step(async () => {
        if (!locked) await api<SalesInvoice>(`/sales/invoices/${invoice.id}/transport/`, {
          method: 'POST',
          json: { ...form, removal_at: form.removal_at || null, lr_date: form.lr_date || null, gross_weight_kg: form.gross_weight_kg || '0', distance_km: form.distance_auto ? 0 : form.distance_km },
        })
      })
      if (form.lr_date) rememberDocDate(form.lr_date)
      if (generate) {
        setPhase('sending')
        await step(() => api(`/sales/invoices/${invoice.id}/eway-bill/`, { method: 'POST' }))
        setPhase('answered')
        await showAnswer()
      }
      return generate
    },
    onSuccess: (generated) => {
      if (generated) setJustMade(true)
      onSaved(generated)
      // Made with the IRN, the number can come a little later from the queue: don't hold the panel for ever.
      setTimeout(() => setPhase(null), 5000)
    },
    // On success the panel stays until the new number has loaded, so the old bar never flashes back.
    onSettled: (_d, e) => { if (e) { setPhase(null); onSaved(false) } },
    onMutate: () => setEdited(new Set()),
    onError: (e, generate) => {
      if (generate !== false) setFailed(e instanceof ApiError ? e.message : 'The portal did not answer. Try again.')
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
    <div className="flex flex-col gap-6">
    <Card title="E-way bill" icon={RiTruckLine} bodyClassName="p-0"
      description={invoice.ewb_numbers?.length ? undefined : 'Fill the route and the truck (* must be filled), then generate'}
      >
      {/* The result, once made: number, truck, validity, and where to go next. */}
      {invoice.ewb_numbers?.map((e) => (
        <div key={e.no} className="px-5 pt-5"><div className={cn('flex flex-wrap items-center gap-3 rounded-xl bg-success-lighter px-4 py-3', justMade && 'ewb-made',
          showForm && 'cursor-pointer hover:brightness-[0.97]')}
          // Looking at what was sent: the whole green bar goes back to the summary.
          onClick={showForm ? () => setShowForm(false) : undefined} title={showForm ? 'Back to summary' : undefined}>
          {justMade ? <DrawnCheck /> : <RiCheckboxCircleFill className="size-6 text-success-base" />}
          <div className="min-w-0 flex-1">
            <div className="text-label-md text-success-base">E-way bill generated · <span className="ewb-no font-mono">{e.no}</span></div>
            <div className="text-paragraph-xs text-text-sub-600">
              {[e.vehicle_no || 'Transporter will add vehicle', e.date && `made ${dateTime(e.date)}`, e.valid_until && `valid until ${dateTime(e.valid_until)} (${fromNow(e.valid_until)})`].filter(Boolean).join(' · ')}
            </div>
          </div>
          {showForm && <span className="inline-flex items-center gap-1 text-label-sm text-success-base"><RiArrowLeftLine className="size-4" />Back to summary</span>}
        </div></div>
      ))}
      {/* One clear action while there is no e-way bill yet, on every page of this step. */}
      {phase && !invoice.ewb_numbers?.length && (
        <EwbGenerating phase={phase} from={[fromPlace?.place, fromPlace?.pincode].filter(Boolean).join(' ')} to={[toPlace?.place, toPlace?.pincode].filter(Boolean).join(' ')} />
      )}
      {!phase && failed && !invoice.ewb_numbers?.length && (
        <div className="ewb-fade flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 bg-error-lighter px-5 py-3" role="alert">
          <RiErrorWarningFill className="size-6 text-error-base" />
          <div className="min-w-0 flex-1">
            <div className="text-label-md text-error-base">E-way bill not generated</div>
            <div className="text-paragraph-xs text-text-sub-600">{failed}</div>
          </div>
          <Button onClick={() => setFailed('')}>Dismiss</Button>
          <Button tone="primary" icon={RiTruckLine} onClick={() => save.mutate(true)} disabled={save.isPending}>Try again</Button>
        </div>
      )}
      {!phase && !failed && !invoice.ewb_numbers?.length && can('gst.manage_ewaybill') && (
        <div className="flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 bg-primary-alpha-10 px-5 py-3">
          <RiTruckLine className="size-5 text-primary-base" />
          <div className="min-w-0 flex-1">
            <div className="text-label-sm text-text-strong-950">
              No e-way bill yet
              {invoice.ewb_need && (
                <span data-testid="ewb-need" className={`ml-2 rounded px-1.5 py-0.5 text-label-xs ${invoice.ewb_need.needed ? 'bg-warning-lighter text-warning-dark' : 'bg-bg-weak-50 text-text-sub-600'}`}>
                  {invoice.ewb_need.needed ? 'Needed' : 'Not needed'}
                </span>
              )}
            </div>
            {invoice.ewb_need && <div className="text-paragraph-xs text-text-sub-600">{invoice.ewb_need.why}</div>}
            {servicesLeftOut(invoice) && <div data-testid="ewb-services-note" className="text-paragraph-xs text-text-sub-600">{SERVICES_NOTE}</div>}
            <div className="text-paragraph-xs text-text-sub-600">
              {[invoice.vehicle_no || form.vehicle_no || (form.transporter_gstin ? 'Transporter will add vehicle' : 'No vehicle'),
                form.distance_auto ? 'distance by portal' : `${form.distance_km} km`].join(' · ')}
            </div>
          </div>
          {/* Generating happens only on the last page (Gate details), after every page has been seen. */}
          <span className="text-paragraph-xs text-text-sub-600 max-sm:basis-full max-sm:pl-8">
            {page === 'check' ? 'Generate it below' : <>Route → Vehicle → Gate details, then generate</>}
          </span>
        </div>
      )}
      {live && !showForm && (
        <EwbMadeSummary invoice={invoice} live={live} from={fromPlace} to={toPlace} distance={form.distance_km}
          onShowForm={() => navigate(`/sales/invoices/${invoice.id}`)} onDialog={setEwbDialog} />
      )}
      {live && ewbDialog === 'vehicle' && (
        <VehicleDialog url={live.id ? `/gst/eway-bills/${live.id}/vehicle/` : `/gst/einvoices/${invoice.einvoice?.id}/vehicle/`}
          ewbNo={live.no} vehicleNo={live.vehicle_no} validUntil={live.valid_until}
          onClose={() => setEwbDialog(null)} onDone={() => { setEwbDialog(null); onSaved(false) }} />
      )}
      {live && ewbDialog === 'cancel' && (
        <CancelDialog url={live.id ? `/gst/eway-bills/${live.id}/cancel/` : `/gst/einvoices/${invoice.einvoice?.id}/cancel-e-way-bill/`}
          ewbNo={live.no} ewbDate={live.date}
          onClose={() => setEwbDialog(null)} onDone={() => { setEwbDialog(null); setPage('route'); onSaved(false) }} />
      )}
      {(!live || showForm) && <>
      {live && (
        <div className="flex items-center gap-3 border-b border-stroke-soft-200 bg-bg-weak-50 px-5 py-2 text-paragraph-xs text-text-sub-600">
          <RiInformationLine className="size-4" />
          <span className="flex-1">What was sent for e-way bill {live.no}. Read only while it is live: change the vehicle, or cancel it to correct the rest.</span>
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
                  {/* From the addresses picked on this page, saved or not. */}
                  {(() => {
                    const inter = Boolean(fromPlace?.state && toPlace?.state && fromPlace.state !== toPlace.state)
                    return (
                      <span className={cn('rounded-lg px-2.5 py-1 text-paragraph-xs', inter ? 'bg-primary-alpha-10 text-primary-base' : 'bg-bg-weak-50 text-text-sub-600')}>
                        {inter ? `Inter-state · ${fromPlace?.state} → ${toPlace?.state}` : `Within ${fromPlace?.state || 'the state'}`}
                      </span>
                    )
                  })()}
                </div>
              )}
              {routeError && <Notice tone="warning">{routeError}</Notice>}
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
                <PlaceBox title={`Dispatch from · ${route?.from_store ?? ''}`} place={fromPlace}
                  onChange={onChangeAddress && (() => onChangeAddress('location'))}
                  onAdd={canAddFrom ? () => setAdding('from') : undefined} addLabel="Add a plant"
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
                  onAdd={canAddTo ? () => setAdding('to') : undefined} addLabel="Add a delivery address"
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
              {adding && (
                <AddAddressDialog side={adding} invoice={invoice} onClose={() => setAdding(null)}
                  onAdded={(newId) => {
                    const side = adding
                    setAdding(null)
                    void queryClient.invalidateQueries({ queryKey: ['/masters/parties/'] })
                    void queryClient.invalidateQueries({ queryKey: ['/sales/invoices', String(invoice.id)] }).then(() => {
                      // Pick the new address, unless it would change the tax on the bill (then it stays listed as not offered).
                      const fresh = queryClient.getQueryData<SalesInvoice>(['/sales/invoices', String(invoice.id)])?.eway_route
                      const choice = (side === 'from' ? fresh?.from_choices : fresh?.to_choices)?.find((c) => c.id === newId)
                      if (newId && choice && !choice.why_not) set(side === 'from' ? { dispatch_plant: newId } : { ship_to: newId })
                      setAdded(choice?.why_not ? `Saved, but not usable on this bill: ${choice.why_not}` : `Saved and chosen: ${choice?.label ?? 'new address'}.`)
                    })
                  }} />
              )}
              {added && <Notice tone={added.startsWith('Saved and') ? 'success' : 'warning'}>{added}</Notice>}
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
                  <Field label="Packages" error={fe('packages')}><TextInput type="number" min={0} value={form.packages || ''} placeholder="0" onChange={(v) => set({ packages: Math.max(0, Number(v) || 0) })} /></Field>
                  <Field label="Gross weight (kg)" error={fe('gross_weight_kg')}><TextInput type="number" step="any" value={form.gross_weight_kg} onChange={(v) => set({ gross_weight_kg: v })} /></Field>
                </FormGrid>
              </div>
            </div>
          )}
        </fieldset>

      </div>
      </>}
    </Card>
    {/* The same two cards as at the bottom of the IRN step. */}
    {live && !showForm && (
      // Both cards one fixed height, side by side; the goods list scrolls inside its card.
      <div className="grid gap-6 lg:grid-cols-2">
        <BillAtGlance invoice={invoice} className="flex flex-col overflow-hidden lg:h-[23rem]" bodyClassName="min-h-0 flex-1 overflow-y-auto" />
        <GoodsAtGlance invoice={invoice} ewbId={live.id} className="flex h-[23rem] flex-col overflow-hidden" />
      </div>
    )}
    {/* Back / where we are / next, the same on every sub-tab. Generating is only on the last one. */}
    {live ? (
      <StepFooter back={{ label: 'Back: Bill', onClick: onBack }}
        status={<><RiCheckboxCircleFill className="size-5 text-success-base" /><span>E-way bill <span className="font-mono text-text-strong-950">{live.no}</span> generated</span></>}>
        <Button tone="primary" icon={RiArrowRightLine} onClick={onNext}>Next: IRN</Button>
      </StepFooter>
    ) : (
      <StepFooter back={{ label: idx === 0 ? 'Back: Bill' : `Back: ${TRANSPORT_PAGES[idx - 1].label}`, onClick: () => (idx === 0 ? onBack() : setPage(TRANSPORT_PAGES[idx - 1].key)) }}
        status={<span>Step {idx + 1} of 3 · <span className="text-text-strong-950">{TRANSPORT_PAGES[idx].label}</span></span>}>
        {page === 'route' ? (
          <Button tone="primary" icon={RiArrowRightLine} onClick={() => setPage('vehicle')}>Next: Vehicle</Button>
        ) : page === 'vehicle' ? (
          <Button tone="primary" icon={RiArrowRightLine} onClick={() => setPage('check')}>Next: Gate details</Button>
        ) : <>
          {editable && <Button onClick={() => save.mutate(false)} disabled={save.isPending}>Save only</Button>}
          {editable && can('gst.manage_ewaybill') && (
            <Button tone="primary" icon={RiTruckLine} onClick={() => save.mutate(true)} disabled={save.isPending}>
              {save.isPending ? 'Generating…' : 'Save and generate e-way bill'}</Button>
          )}
        </>}
      </StepFooter>
    )}
    </div>
  )
}

/** The portal's error is about the distance or the PIN codes (e.g. both PIN codes the same, or one it doesn't know). */
function distanceError(error?: string | null) {
  return Boolean(error && /distance|pin ?-?code/i.test(error))
}



/** Step 2 once the e-way bill is live: what went to the portal, and what can still be done with it. */
/** Said wherever an e-way bill is made from a bill with service lines (job work SAC 998898, freight, development). */
const SERVICES_NOTE = 'Services on the invoice and IRN are left out of the e-way bill: an e-way bill is only for goods, not for services.'
const servicesLeftOut = (invoice: SalesInvoice) =>
  Boolean(invoice.job_work) || invoice.lines.some((l) => String(l.hsn_code ?? '').startsWith('99'))

function EwbMadeSummary({ invoice, live, from, to, distance, onShowForm, onDialog }: {
  invoice: SalesInvoice; live: NonNullable<SalesInvoice['ewb_numbers']>[number]; from?: EwayPlace | null; to?: EwayPlace | null
  distance: number; onShowForm: () => void; onDialog: (d: 'vehicle' | 'cancel') => void
}) {
  const { can } = useSession()
  const [printErr, setPrintErr] = useState<unknown>(null)
  const [copied, setCopied] = useState(false)
  const manage = can('gst.manage_ewaybill')
  const partBDone = Boolean(live.valid_until)
  const canCancel = manage && stillOpen(plusHours(live.date, 24))

  const end = (p: EwayPlace | null | undefined, side: 'from' | 'to') => (
    <div className={side === 'to' ? 'sm:text-right' : ''}>
      <div className="text-paragraph-xs uppercase tracking-wide text-text-soft-400">{side === 'from' ? 'From' : 'To'}</div>
      <div className="text-label-sm text-text-strong-950">{p?.name}</div>
      <div className="text-paragraph-xs text-text-sub-600">{[p?.place, p?.pincode].filter(Boolean).join(' ')} · {p?.state}</div>
    </div>
  )
  const facts: [string, ReactNode][] = [
    ['Vehicle', live.vehicle_no ? <span className="font-mono">{live.vehicle_no}</span> : <span className="text-warning-base">Transporter will add (Part B)</span>],
    ['Transporter', [invoice.transporter_name, invoice.transporter_gstin].filter(Boolean).join(' · ') || '—'],
    ['Driver', [invoice.driver_name, invoice.driver_mobile].filter(Boolean).join(' · ') || '—'],
    ['LR', [invoice.lr_no, invoice.lr_date && fmtDate(invoice.lr_date)].filter(Boolean).join(' · ') || '—'],
    ['Made', live.date ? `${dateTime(live.date)} (${fromNow(live.date)})` : '—'],
    ['Valid until', partBDone ? `${dateTime(live.valid_until)} (${fromNow(live.valid_until)})` : 'Starts when the vehicle is added'],
    ...(servicesLeftOut(invoice) ? [['Note', SERVICES_NOTE] as [string, ReactNode]] : []),
  ]
  const ewbPage = live.id ? `/gst/eway-bills/${live.id}` : `/sales/invoices/${invoice.id}/irn`
  const cancelUntil = plusHours(live.date, 24)
  const fact = (k: string, v: ReactNode, wide = false) => (
    <div className={wide ? 'sm:col-span-2' : ''}><dt className="text-paragraph-xs text-text-sub-600">{k}</dt><dd className="m-0 text-text-strong-950">{v}</dd></div>
  )
  return (
    <div className="flex flex-col gap-5 p-5">
      <ErrorBanner error={printErr} />
      {/* Same order as the IRN page: the number, when, the QR, how long it can be cancelled. */}
      <dl className="m-0 grid gap-x-6 gap-y-3 rounded-xl bg-bg-weak-50 p-4 text-paragraph-sm ring-1 ring-inset ring-stroke-soft-200 sm:grid-cols-2">
        {fact('E-way bill no.', (
          <span className="flex items-center gap-2 font-mono">{live.no}
            <button type="button" aria-label="Copy e-way bill no." className="text-primary-base"
              onClick={() => { void navigator.clipboard.writeText(live.no); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>
              {copied ? <RiCheckLine className="size-4" /> : <RiFileCopyLine className="size-4" />}
            </button>
          </span>), true)}
        {/* Like the IRN's "Acknowledgement · Issued under": when it was made, and under which GSTIN. */}
        {fact('Generated', live.date ? `${dateTime(live.date)} (${fromNow(live.date)})` : '—')}
        {fact('Generated by', <span className="font-mono">{invoice.irn_info?.seller_gstin || '—'}</span>)}
        <QrBlock src={live.id ? `/gst/eway-bills/${live.id}/qr/` : `/gst/einvoices/${invoice.einvoice?.id}/ewb-qr/`}
          note="QR code as printed on the e-way bill: number, GSTIN and time made. Officers scan it on the road to check the e-way bill."
          share={<ShareMenu pdf={live.id ? `/gst/eway-bills/${live.id}/pdf/` : `/gst/einvoices/${invoice.einvoice?.id}/ewb-pdf/`} fileName={`E-way bill ${live.no}`} onError={setPrintErr} />}
          link={{ href: EWB_PORTAL_PRINT, label: 'Print on e-way bill portal', title: 'The official print, on the government portal' }} />
        {live.date && fact('Cancelling the e-way bill', canCancel
          ? <>Until {dateTime(cancelUntil)} ({fromNow(cancelUntil)}). To correct the route, distance or anything else: cancel it, fix it, and generate a new one.</>
          : <>Closed (24 hours over). The vehicle can still be changed while it is valid.</>, true)}
      </dl>

      {/* The trip itself comes after: route, truck, and what can still be changed. */}
      <div className="flex flex-col gap-4 rounded-xl p-4 ring-1 ring-inset ring-stroke-soft-200">
        <div className="text-label-sm text-text-strong-950">Trip</div>
        <EwbRoute from={end(from, 'from')} to={end(to, 'to')} middle={`${distance} km · Road`} />
        <dl className="m-0 grid gap-x-6 gap-y-3 border-t border-stroke-soft-200 pt-3 text-paragraph-sm sm:grid-cols-3 xl:grid-cols-5">
          {facts.slice(0, 4).map(([k, v]) => <div key={k}>{fact(k, v)}</div>)}
          {fact('Valid until', partBDone ? `${dateTime(live.valid_until)} (${fromNow(live.valid_until)})` : 'Starts when the vehicle is added')}
        </dl>
        <div className="flex flex-wrap items-center gap-2 border-t border-stroke-soft-200 pt-3">
          <Button icon={RiFileList3Line} onClick={onShowForm}>See what was sent</Button>
          <Link className="inline-flex items-center gap-1 px-2 text-label-sm text-primary-base hover:underline" to={ewbPage}>Open e-way bill <RiArrowRightLine className="size-4" /></Link>
          <span className="flex-1" />
          {manage && <ChangeVehicleButton made={live.date} validUntil={live.valid_until} onClick={() => onDialog('vehicle')} />}
          {manage && <CancelEwbButton made={live.date} onClick={() => onDialog('cancel')} />}
        </div>
      </div>
    </div>
  )
}

/** The bill at a glance: the same card under the e-way bill and the IRN, so both steps end alike. */
function BillAtGlance({ invoice, className, bodyClassName }: { invoice: SalesInvoice; className?: string; bodyClassName?: string }) {
  return (
    <Card title="Bill" icon={RiReceiptLine} className={className} bodyClassName={bodyClassName}>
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
  )
}

/** What the truck carries: the items on the e-way bill, beside the bill card. For job work the
 *  stand-alone e-way bill values the customer's parts too, so its own lines are shown, not the bill's. */
function GoodsAtGlance({ invoice, ewbId, className }: { invoice: SalesInvoice; ewbId: number | null; className?: string }) {
  const ewb = useQuery({ queryKey: ['/gst/eway-bills', ewbId], queryFn: () => api<EwayBillDoc>(`/gst/eway-bills/${ewbId}/`), enabled: ewbId != null })
  const rows = ewb.data
    ? ewb.data.lines.map((l, i) => ({ key: l.id ?? i, name: l.product_name, hsn: l.hsn_code, qty: `${l.qty} ${l.unit}`, value: l.taxable_value }))
    : invoice.lines.map((l, i) => ({ key: l.id ?? i, name: l.description || l.item_code || '', hsn: l.hsn_code, qty: `${l.qty} ${l.uqc ?? ''}`, value: l.taxable_value }))
  const total = ewb.data ? ewb.data.total_inv_value : invoice.grand_total
  return (
    <Card title="Goods" icon={RiShoppingCart2Line} className={className} bodyClassName="flex min-h-0 flex-1 flex-col p-3"
      description={ewb.data && Number(total) !== Number(invoice.grand_total) ? "As on the e-way bill: valued with the customer's parts" : `${rows.length} item${rows.length === 1 ? '' : 's'}`}>
      {/* Fixed height beside the Bill card: many items scroll here, the header and the total stay put. */}
      <div className="goods-scroll min-h-0 flex-1 overflow-y-auto">
        {/* The table's own sideways scroll would stop the headings sticking, so it is turned off here. */}
        <Table dense className="overflow-visible [&_th]:sticky [&_th]:top-0 [&_th]:z-[1]">
          <thead><tr><Th>Item</Th><Th>HSN</Th><Th align="right">Qty</Th><Th align="right">Taxable (₹)</Th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Tr key={r.key}>
                <Td><span className="block max-w-64 truncate" title={r.name}>{r.name}</span></Td>
                <Td className="font-mono">{r.hsn || '—'}</Td>
                <Td align="right" className="whitespace-nowrap tabular-nums">{r.qty}</Td>
                <Td align="right" className="tabular-nums">{money(r.value)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
      <div className="mt-2 flex shrink-0 items-center justify-end gap-6 rounded-lg bg-bg-weak-50 px-3 py-2 text-paragraph-sm">
        <span className="text-text-sub-600">Value of goods incl. tax</span>
        <span className="font-medium tabular-nums text-text-strong-950">{money(total)}</span>
      </div>
    </Card>
  )
}

/** The government's e-invoice page where a signed QR (as text) or signed JSON is checked. */
const IRN_VERIFY_URL = 'https://einvoice1.gst.gov.in/Others/VSignedInvoice'

/** A QR picture beside a line on what it is, its Share menu and a portal link: the IRN and e-way bill steps both use it. */
function QrBlock({ src, note, share, link }: { src: string; note: string; share: ReactNode; link: { href: string; label: string; title?: string } }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let made = ''
    void fetchFile(src).then((b) => { made = URL.createObjectURL(b); setUrl(made) }).catch(() => setUrl(''))
    return () => { if (made) URL.revokeObjectURL(made) }
  }, [src])
  return (
    <div className="flex flex-wrap items-center gap-4 border-t border-stroke-soft-200 pt-3 sm:col-span-2">
      <div className="size-28 shrink-0 rounded-lg bg-static-white p-1.5 ring-1 ring-inset ring-stroke-soft-200">
        {url ? <img src={url} alt="QR code" className="size-full" /> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="text-paragraph-xs text-text-sub-600">{note}</div>
        <div className="flex flex-wrap gap-2">
          {share}
          <a className="inline-flex items-center gap-1 px-2 text-label-sm text-primary-base hover:underline" href={link.href} target="_blank" rel="noreferrer"
            title={link.title}>{link.label} <RiExternalLinkLine className="size-4" /></a>
        </div>
      </div>
    </div>
  )
}

/** The signed QR the IRP sent back, with print and verify. */
function SignedQr({ einvId, invoiceId }: { einvId: number; invoiceId: number }) {
  const [copied, setCopied] = useState(false)
  const copyQr = async () => {
    await navigator.clipboard.writeText(await (await fetchFile(`/gst/einvoices/${einvId}/qr/?text=1`)).text())
    setCopied(true); setTimeout(() => setCopied(false), 1500)
  }
  return (
    <QrBlock src={`/gst/einvoices/${einvId}/qr/`}
      note="Signed QR code from the IRP. It is printed on the invoice; scanning it shows the IRN is genuine."
      share={<ShareMenu pdf={`/sales/invoices/${invoiceId}/pdf/?copies=1`} fileName="E-invoice"
        extra={[{ label: copied ? 'Copied' : 'Copy signed QR', icon: copied ? RiCheckLine : RiFileCopyLine, onSelect: () => void copyQr() }]} />}
      link={{ href: IRN_VERIFY_URL, label: 'Verify on e-invoice portal', title: 'Paste the signed QR there to check it' }} />
  )
}

/** The e-way bill no. typed from the portal, when it was made there by hand. Saved through the transport step. */
function ManualEwbCard({ invoice, onChanged }: { invoice: SalesInvoice; onChanged: () => void }) {
  const { can } = useSession()
  const [no, setNo] = useState(invoice.manual_ewb_no ?? '')
  const [on, setOn] = useState(invoice.manual_ewb_date ?? '')
  useEffect(() => { setNo(invoice.manual_ewb_no ?? ''); setOn(invoice.manual_ewb_date ?? '') }, [invoice.manual_ewb_no, invoice.manual_ewb_date])
  const save = useMutation({
    mutationFn: () => api(`/sales/invoices/${invoice.id}/transport/`, { method: 'POST', json: { manual_ewb_no: no.replace(/\s/g, ''), manual_ewb_date: on || null } }),
    onSuccess: onChanged,
  })
  const editable = invoice.status === 'P' && can('sales.change_salesinvoice')
  const dirty = no !== (invoice.manual_ewb_no ?? '') || on !== (invoice.manual_ewb_date ?? '')
  return (
    <Card title="E-way bill made on the portal" icon={RiTruckLine}
      description="Made by hand on the e-way bill portal? Type its number here: it is printed on the bill.">
      <ErrorBanner error={save.error} />
      <FormGrid as="fieldset" disabled={!editable}>
        <Field label="E-way bill no." hint="12 digits" error={fieldError(save.error, 'manual_ewb_no')}>
          <TextInput value={no} maxLength={14} onChange={setNo} />
        </Field>
        <Field label="E-way bill date" error={fieldError(save.error, 'manual_ewb_date')}>
          <TextInput type="date" value={on} onChange={setOn} />
        </Field>
      </FormGrid>
      {editable && dirty && (
        <div className="mt-3"><Button tone="primary" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></div>
      )}
    </Card>
  )
}

function IrnStep({ invoice, onChanged, onEnterDistance, onGoStage, onCancel }: {
  invoice: SalesInvoice; onChanged: () => void; onEnterDistance: () => void; onGoStage: (stage: Stage) => void; onCancel?: () => void
}) {
  const { can } = useSession()
  const einv = invoice.einvoice
  const info = invoice.irn_info
  // One press makes the IRN: queue it if the bill has no e-invoice entry yet, then send it at once.
  // The progress stays up at least 2 seconds; then the strip shows the IRN, or the red bar says why not.
  const [phase, setPhase] = useState<GenPhase | null>(null)
  const [justMade, setJustMade] = useState(false)
  const [failed, setFailed] = useState('')
  const generate = useMutation({
    mutationFn: async () => {
      // Each step ticks when its real request returns, and stays at least 0.3 s (GEN_STEP_MS).
      setFailed(''); setPhase('saving')
      const id = await atLeastAStep(async () => einv?.id ?? (await api<SalesInvoice>(`/sales/invoices/${invoice.id}/einvoice/`, { method: 'POST' })).einvoice?.id)
      setPhase('sending')
      const r = await atLeastAStep(() => api<EInvoiceBrief>(`/gst/einvoices/${id}/retry/`, { method: 'POST' }))
      setPhase('answered')
      await showAnswer()
      return r
    },
    onSuccess: (r) => {
      if (r.status === 'GENERATED') { setJustMade(true); setTimeout(() => setJustMade(false), 6000) }
      else setFailed(r.error || 'The IRP did not issue the IRN. It will be tried again on its own.')
    },
    onError: (e) => setFailed(e instanceof ApiError ? e.message : 'The IRP did not answer. Try again.'),
    onSettled: () => { setPhase(null); onChanged() },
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
          {/* Where it stands: while generating, the progress instead. */}
          {phase && (
            <div className="overflow-hidden rounded-xl ring-1 ring-inset ring-stroke-soft-200">
              <EwbGenerating phase={phase} text={IRN_TEXT} icon={RiQrCodeLine} from={info?.seller_gstin} to={invoice.bill_gstin || invoice.party_name} />
            </div>
          )}
          {!phase && failed && !made && (
            <div className="ewb-fade flex flex-wrap items-center gap-3 rounded-xl bg-error-lighter px-4 py-3" role="alert">
              <RiErrorWarningFill className="size-6 text-error-base" />
              <div className="min-w-0 flex-1">
                <div className="text-label-md text-error-base">IRN not generated</div>
                <div className="text-paragraph-xs text-text-sub-600">{failed}</div>
              </div>
              <Button onClick={() => setFailed('')}>Dismiss</Button>
            </div>
          )}
          {!phase && <div className={cn('flex flex-wrap items-center gap-3 rounded-xl px-4 py-3', toneClass, made && justMade && 'ewb-made')}>
            {made && justMade ? <DrawnCheck /> : made ? <RiCheckboxCircleFill className="size-6" /> : state.tone === 'error' ? <RiErrorWarningFill className="size-6" /> : <RiInformationLine className="size-6" />}
            <div className="min-w-0 flex-1">
              <div className="text-label-md">{state.title}</div>
              {state.note && <div className="text-paragraph-xs opacity-90">{state.note}</div>}
            </div>
            {!info?.needed && !einv && info?.reason.startsWith('E-invoicing is off') && can('core.change_company') && (
              <ButtonLink to="/admin/company">Company settings</ButtonLink>
            )}
          </div>}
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
              {made && <SignedQr einvId={einv.id} invoiceId={invoice.id} />}
              {made && info?.cancel_until && (
                <div className="sm:col-span-2">
                  <dt className="text-paragraph-xs text-text-sub-600">Cancelling the IRN</dt>
                  <dd className="m-0 flex flex-wrap items-center gap-3">{new Date(info.cancel_until) > new Date()
                    ? <>
                      <span className="flex-1">Until {dateTime(info.cancel_until)} ({fromNow(info.cancel_until)}). The bill is cancelled with it.</span>
                      {onCancel && invoice.cancel_info?.allowed && can('sales.cancel_salesinvoice') && (
                        <Button size="xsmall" tone="danger" icon={RiCloseCircleLine} onClick={onCancel}>Cancel IRN</Button>
                      )}
                    </>
                    : <>Closed (24 hours over)</>}</dd>
                </div>
              )}
              {made && !ewbMade && !einv.ewb_no && invoice.ewb_numbers?.length ? (
                <div className="sm:col-span-2">
                  <dt className="text-paragraph-xs text-text-sub-600">E-way bill</dt>
                  <dd className="m-0">{invoice.ewb_numbers.map((e) => (
                    <span key={e.no} className="inline-flex items-center gap-2">
                      <a className="font-mono text-primary-base hover:underline" href={e.id ? `/gst/eway-bills/${e.id}` : '#'}>{e.no}</a>
                      {e.id && <button type="button" className="inline-flex items-center gap-1 text-label-xs text-primary-base hover:underline"
                        onClick={() => void openFile(`/gst/eway-bills/${e.id}/pdf/`)}><RiPrinterLine className="size-3.5" />Print</button>}
                    </span>
                  ))}{[invoice.ewb_numbers[0].vehicle_no, invoice.ewb_numbers[0].value != null && `goods ₹ ${money(invoice.ewb_numbers[0].value)}`,
                    invoice.ewb_numbers[0].valid_until && `valid until ${dateTime(invoice.ewb_numbers[0].valid_until)} (${fromNow(invoice.ewb_numbers[0].valid_until)})`]
                    .filter(Boolean).map((t) => ` · ${t}`).join('')}
                  <div className="text-paragraph-xs text-text-sub-600">Made without the IRN{invoice.job_work ? "; its goods value includes the customer's parts sent back with this bill" : ''}.</div></dd>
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
                    {!einv.ewb_active && ' · cancelled'}
                    <button type="button" className="ml-2 inline-flex items-center gap-1 text-label-xs text-primary-base hover:underline"
                      onClick={() => void openFile(`/gst/einvoices/${einv.id}/ewb-pdf/`)}><RiPrinterLine className="size-3.5" />Print</button></dd>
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
        <BillAtGlance invoice={invoice} />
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
            ['Packages', invoice.packages ? `${invoice.packages}${invoice.packing_note ? ` (${invoice.packing_note})` : ''}${Number(invoice.gross_weight_kg) ? ` · ${invoice.gross_weight_kg} kg` : ''}` : '—'],
          ]} />
        </Card>
      </div>

      {/* An e-way bill made by hand on the portal (CMC ST38_NO): kept and printed when the app made none. */}
      {!ewbMade && !invoice.ewb_numbers?.length && <ManualEwbCard invoice={invoice} onChanged={onChanged} />}


      {/* Once an e-way bill exists its details are in the IRN box above, so this card only offers to make one. */}
      {(invoice.job_work || !einv || services) && !invoice.ewb_numbers?.length && (
        <InvoiceEwayBills invoiceId={invoice.id} liveElsewhere={ewbMade} />
      )}

      <StepFooter back={{ label: 'Back: E-way bill', onClick: () => onGoStage('transport') }}
        status={made
          ? <><RiCheckboxCircleFill className="size-5 text-success-base" /><span>IRN generated · all three steps done</span></>
          : <span>Step 3 of 3 · <span className="text-text-strong-950">IRN</span>{info && !info.needed && !einv ? ' · not needed for this bill' : ''}</span>}>
        {!made && (info?.can_start || (einv && (einv.status === 'PENDING' || einv.status === 'FAILED'))) && can('gst.retry_einvoice') && (
          <Button tone="primary" icon={RiQrCodeLine} onClick={() => generate.mutate()} disabled={generate.isPending || !info?.ready}
            title={info?.ready ? undefined : 'Fix the items marked above first'}>{withEwb ? 'Generate IRN and e-way bill' : 'Generate IRN'}</Button>
        )}
      </StepFooter>
    </div>
  )
}
