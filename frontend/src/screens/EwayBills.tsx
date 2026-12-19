import { ShareMenu } from '../components/ShareMenu'
import {
  RiAddLine, RiArrowLeftLine, RiCalculatorLine, RiCloseCircleLine, RiDeleteBinLine, RiFileTextLine, RiMapPinLine, RiRoadsterLine,
  RiSaveLine, RiSearchLine, RiSendPlaneLine, RiShoppingCart2Line, RiTruckLine, RiCheckLine, RiFileCopyLine, RiHistoryLine, RiExternalLinkLine,
  RiArrowRightLine, RiArrowRightSLine, RiCheckboxCircleLine, RiDraftLine, RiTimerLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { EwayBillDoc, EwayBillLine, Party } from '../api/types'
import { useSession } from '../auth/session'
import { atLeastAStep, CancelEwbButton, ChangeVehicleButton, DrawnCheck, EwbGenerating, EwbRoute, showAnswer, type GenPhase } from '../components/EwbMotion'
import { ColumnsMenu, useColumns } from '../components/ColumnsMenu'
import { QrBox } from '../components/QrBox'
import { Lookup } from '../components/Lookup'
import { useStates } from '../components/MasterScreen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Facts, Field, fieldError, FilterBar, HintText, IconButton, Loading, Notice,
  PageHeader, Select, Table, Td, TextInput, Th, Tr, useDebounced, useParamState,
} from '../components/ui'
import { date, dateTime, fromNow, money, stillOpen } from '../format'
import { CancelDialog, MODES, VehicleDialog } from './EwayBill'
import { CardList, Cards, ListCard, useLoadMore } from '../components/CardList'
import { AddLineButton, Sheet, useLineSheet } from '../components/Sheet'
import { useIsPhone } from '../platform/screen'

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

/** A numbered block of a portal-style form, as on the government portals. */
export function PortalSection({ n, title, note, actions, children, bodyClassName = 'p-5' }: { n: number; title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode; bodyClassName?: string }) {
  return (
    <section className="overflow-hidden rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
      <header className="flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 px-5 py-3.5">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-alpha-10 text-label-sm text-primary-base">{n}</span>
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-label-md text-text-strong-950">{title}</h2>
          {note && <div className="text-paragraph-xs text-text-sub-600">{note}</div>}
        </div>
        {actions}
      </header>
      <div className={bodyClassName}>{children}</div>
    </section>
  )
}

export function SubHead({ icon: Icon, children }: { icon: typeof RiMapPinLine; children: ReactNode }) {
  return <h3 className="m-0 flex items-center gap-2 text-label-sm uppercase tracking-wide text-text-sub-600"><Icon className="size-4" />{children}</h3>
}

/** Radio-like choice in one row, like the portal's radio buttons. */
export function Segmented({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div role="radiogroup" className="flex h-9 w-full rounded-lg bg-bg-weak-50 p-1 ring-1 ring-inset ring-stroke-soft-200">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={`flex-1 whitespace-nowrap rounded-md px-2 text-label-sm transition ${value === o.value ? 'bg-bg-white-0 text-text-strong-950 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200' : 'text-text-sub-600 hover:text-text-strong-950'}`}>
          {o.label}</button>
      ))}
    </div>
  )
}

const label = (opts: { value: string; label: string }[], v: unknown) => opts.find((o) => o.value === String(v))?.label ?? String(v ?? '')

/** A generated (or cancelled) e-way bill, laid out to read: no form. */
/** Where an e-way bill stands, as people say it: the same words on the list and on its page. */
function ewbState(d: Pick<EwayBillDoc, 'status' | 'valid_until'>): { label: string; cls: string; dot: string } {
  if (d.status === 'DRAFT') return { label: 'Draft', cls: 'bg-bg-weak-50 text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200', dot: 'bg-text-soft-400' }
  if (d.status === 'CANCELLED') return { label: 'Cancelled', cls: 'bg-error-lighter text-error-base', dot: 'bg-error-base' }
  if (!d.valid_until) return { label: 'Vehicle to come', cls: 'bg-warning-lighter text-warning-base', dot: 'bg-warning-base' }
  if (!stillOpen(d.valid_until)) return { label: 'Expired', cls: 'bg-bg-soft-200 text-text-sub-600', dot: 'bg-text-soft-400' }
  return { label: 'Live', cls: 'bg-success-lighter text-success-base', dot: 'bg-success-base' }
}

function EwbChip({ d }: { d: Pick<EwayBillDoc, 'status' | 'valid_until'> }) {
  const st = ewbState(d)
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-label-xs ${st.cls}`}>
      <span className={`size-1.5 rounded-full ${st.dot}`} />{st.label}
    </span>
  )
}

function EwbSummary({ d, stateName, justMade, onAddVehicle, actions }: { d: EwayBillDoc; stateName: (id: number | null) => string; justMade?: boolean; onAddVehicle?: () => void; actions?: ReactNode }) {
  const isPhone = useIsPhone()
  const { can } = useSession()
  const [copied, setCopied] = useState(false)
  const live = d.status === 'GENERATED'
  // Part A only (the transporter adds the vehicle later): no validity yet, so not expired either.
  const partB = Boolean(d.valid_until)
  const expired = live && partB && !stillOpen(d.valid_until)
  const tax = n(d.cgst_value) + n(d.sgst_value) + n(d.igst_value) + n(d.cess_value)
  const road = (d.trans_mode || '1') === '1'
  const jobWork = /job work/i.test(d.sub_supply_type_display || '')
  const state = (sid: number | null) => stateName(sid).replace(/^\d+ - /, '')
  const end = (who: 'from' | 'to') => {
    const g = (k: string) => (d as unknown as Record<string, string>)[`${who}_${k}`]
    return (
      <div className="flex flex-col gap-0.5">
        <div className="text-label-xs uppercase tracking-wide text-text-soft-400">{who === 'from' ? 'From' : 'To'}</div>
        <div className="truncate text-label-md text-text-strong-950">{g('name') || '—'}</div>
        <div className="text-paragraph-sm text-text-strong-950">{g('place')} <span className="font-mono">{g('pincode')}</span></div>
        <div className="text-paragraph-xs text-text-sub-600">{state(who === 'from' ? d.from_state : d.to_state)}</div>
      </div>
    )
  }
  const party = (who: 'from' | 'to') => {
    const g = (k: string) => (d as unknown as Record<string, string>)[`${who}_${k}`]
    return (
      <div className="flex flex-col gap-0.5 text-paragraph-sm">
        <div className="text-label-md text-text-strong-950">{g('name') || '—'}</div>
        <div className="font-mono text-paragraph-xs text-text-sub-600">{g('gstin')}</div>
        {g('address') && <div className="text-text-sub-600">{g('address')}</div>}
        <div className="text-text-strong-950">{[g('place'), g('pincode')].filter(Boolean).join(' ')} · {state(who === 'from' ? d.from_state : d.to_state)}</div>
      </div>
    )
  }
  // Everything that happened to this e-way bill: made, vehicle changes, cancelled.
  const history = useQuery({
    queryKey: ['/audit-logs', 'gst.EwayBill', d.id],
    queryFn: () => api<Page<AuditRow>>(`/audit-logs/${qs({ model: 'gst.EwayBill', object_id: String(d.id), page_size: '50' })}`),
    enabled: can('core.view_auditlog'),
  })
  const events = (history.data?.results ?? []).filter((r) => r.action === 'EWAYBILL').slice().reverse()
  return (
    <div className="flex flex-col gap-6">
      {/* Top card, laid out as the IRN page: the QR, the number and the four facts that matter; then the route.
          The details (Part A, Part B, goods, history) follow below. */}
      <div className={`overflow-hidden rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 ${justMade ? 'ewb-made' : ''}`}>
        <div className="flex flex-col gap-5 p-5 sm:flex-row">
          {d.ewb_no ? <QrBox path={`/gst/eway-bills/${d.id}/qr/`} alt="E-way bill QR code" /> : null}
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="flex items-center gap-3">
              {justMade && <DrawnCheck className="size-7" />}
              <div className="min-w-0">
                <div className="text-paragraph-xs text-text-sub-600">E-way bill no.</div>
                <div className="flex items-center gap-2">
                  <span className="ewb-no font-mono text-title-h5 tracking-wide text-text-strong-950">{d.ewb_no}</span>
                  <button type="button" aria-label="Copy e-way bill number" className="rounded-md p-1 text-primary-base hover:bg-primary-alpha-10"
                    onClick={() => { void navigator.clipboard.writeText(d.ewb_no); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>
                    {copied ? <RiCheckLine className="size-4" /> : <RiFileCopyLine className="size-4" />}</button>
                </div>
              </div>
            </div>
            <dl className="m-0 grid gap-x-6 gap-y-3 text-paragraph-sm sm:grid-cols-2 xl:grid-cols-4">
              <div><dt className="text-paragraph-xs text-text-sub-600">Generated</dt><dd className="m-0 text-text-strong-950">{dateTime(d.ewb_date)}</dd></div>
              <div><dt className="text-paragraph-xs text-text-sub-600">{live ? 'Valid until' : 'Cancelled'}</dt>
                <dd className={`m-0 ${!live || expired ? 'text-error-base' : 'text-text-strong-950'}`}>{live && !partB ? 'Starts when the vehicle is added' : dateTime(live ? d.valid_until : d.cancelled_at)}</dd></div>
              <div><dt className="text-paragraph-xs text-text-sub-600">Value</dt><dd className="m-0 text-text-strong-950">₹ {money(d.total_inv_value)}</dd></div>
              <div><dt className="text-paragraph-xs text-text-sub-600">Document</dt><dd className="m-0 text-text-strong-950">{d.doc_no} · {date(d.doc_date)}</dd></div>
            </dl>
            <EwbRoute from={end('from')} to={end('to')}
              middle={<>{d.distance_km ? `${d.distance_km} km` : 'Distance by portal'} · {label(MODES, d.trans_mode || '1')}{road ? <> · {d.vehicle_no ? <span className="font-mono text-text-strong-950">{d.vehicle_no}</span> : 'vehicle to come'}</> : d.trans_doc_no ? ` · ${d.trans_doc_no}` : ''}</>} />
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 border-t border-stroke-soft-200 bg-bg-weak-50 px-5 py-3">{actions}</div>}
      </div>

      {/* What went to the portal: Part A and Part B side by side, the same height. */}
      <div className="grid overflow-hidden rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 lg:grid-cols-2">
        <section className="flex flex-col gap-5 p-5">
          <h3 className="m-0 flex items-center gap-2 text-label-md text-text-strong-950"><RiFileTextLine className="size-5 text-text-sub-600" />Part A · Goods and parties</h3>
          <Facts items={[
            ['Document', `${label(DOC_TYPES, d.doc_type)} ${d.doc_no} · ${date(d.doc_date)}`],
            ['Supply', `${d.supply_type === 'I' ? 'Inward' : 'Outward'} · ${d.sub_supply_type_display}${d.sub_supply_desc ? ` (${d.sub_supply_desc})` : ''}`],
            ['Transaction', label(TRANSACTION_TYPES, d.transaction_type)],
          ]} />
          <div className="grid gap-4 border-t border-stroke-soft-200 pt-4 sm:grid-cols-2">
            <div><div className="mb-1 text-paragraph-xs text-text-sub-600">From</div>{party('from')}</div>
            <div><div className="mb-1 text-paragraph-xs text-text-sub-600">To</div>{party('to')}</div>
          </div>
        </section>
        <section className="flex flex-col gap-5 border-t border-stroke-soft-200 p-5 lg:border-l lg:border-t-0">
          <h3 className="m-0 flex items-center gap-2 text-label-md text-text-strong-950"><RiTruckLine className="size-5 text-text-sub-600" />Part B · Transport</h3>
          {live && !d.vehicle_no && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-warning-lighter px-4 py-3">
              <RiTruckLine className="size-5 text-warning-base" />
              <div className="min-w-0 flex-1">
                <div className="text-label-sm text-text-strong-950">Vehicle not added yet</div>
                <div className="text-paragraph-xs text-text-sub-600">
                  {d.transporter_name || d.transporter_id ? `${d.transporter_name || d.transporter_id} can add it on the portal, or add it here.` : 'Add it before the goods move.'} Validity starts then.
                </div>
              </div>
              {onAddVehicle && <Button tone="primary" icon={RiRoadsterLine} onClick={onAddVehicle}>Change vehicle</Button>}
            </div>
          )}
          <Facts items={[
            ['Mode', label(MODES, d.trans_mode || '1')],
            ['Vehicle', d.vehicle_no ? <span className="font-mono">{d.vehicle_no}{d.vehicle_type === 'O' ? ' (over dimensional)' : ''}</span> : '—'],
            ['Transporter', [d.transporter_name, d.transporter_id].filter(Boolean).join(' · ') || '—'],
            ['Distance', d.distance_km ? `${d.distance_km} km` : 'Worked out by the portal'],
            ['LR / doc', d.trans_doc_no ? `${d.trans_doc_no}${d.trans_doc_date ? ` · ${date(d.trans_doc_date)}` : ''}` : '—'],
          ]} />
        </section>
      </div>

      <Card title="Goods" icon={RiShoppingCart2Line} bodyClassName="p-3" description={d.remarks || undefined}>
        {isPhone ? (
          <Cards items={d.lines} getKey={(l) => `${l.product_name}-${l.hsn_code}-${l.taxable_value}`} render={(l) => (
            <ListCard title={l.product_name} right={`₹${money(l.taxable_value)}`} subtitle={l.product_desc || undefined}
              meta={`HSN ${l.hsn_code} · ${n(l.qty)} ${l.unit} · ${n(l.igst_rate) ? `IGST ${n(l.igst_rate)}%` : `GST ${n(l.cgst_rate) + n(l.sgst_rate)}%`}`} />
          )} />
        ) : (
        <Table dense>
          <thead><tr>
            <Th>Product</Th><Th>HSN</Th><Th align="right">Qty</Th><Th align="right">{jobWork ? "Value of parts" : 'Taxable value'}</Th><Th align="right">GST %</Th>
          </tr></thead>
          <tbody>
            {d.lines.map((l, i) => (
              <Tr key={i}>
                <Td strong>{l.product_name}{l.product_desc && <span className="font-normal text-text-sub-600"> · {l.product_desc}</span>}</Td>
                <Td className="font-mono">{l.hsn_code}</Td>
                <Td align="right" className="tabular-nums">{n(l.qty)} {l.unit}</Td>
                <Td align="right" className="tabular-nums">{money(l.taxable_value)}</Td>
                <Td align="right" className="tabular-nums">{n(l.igst_rate) ? `IGST ${n(l.igst_rate)}` : `${n(l.cgst_rate) + n(l.sgst_rate)}`}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        )}
        <div className="ml-auto mt-3 w-full max-w-sm px-2">
          <Facts className="[&_dd]:text-right [&_dd]:tabular-nums" items={[
            [jobWork ? "Customer's parts" : 'Taxable value', money(d.total_value)],
            ...(n(d.other_value) ? [[jobWork ? 'Job work charges' : 'Other', money(d.other_value)] as [string, string]] : []),
            ...(n(d.igst_value) ? [[jobWork ? 'IGST on job work' : 'IGST', money(d.igst_value)] as [string, string]] : [['CGST', money(d.cgst_value)] as [string, string], ['SGST', money(d.sgst_value)] as [string, string]]),
            ...(n(d.cess_value) ? [['Cess', money(d.cess_value)] as [string, string]] : []),
            ['Total (tax ' + money(tax) + ')', <b>₹ {money(d.total_inv_value)}</b>],
          ]} />
        </div>
      </Card>

      {events.length > 0 && (
        <Card title="History" icon={RiHistoryLine}>
          <ol className="relative flex flex-col gap-4 border-l border-stroke-soft-200 pl-5">
            {events.map((r) => {
              const c = r.changes as Record<string, unknown>
              const veh = Array.isArray(c.vehicle) ? c.vehicle as string[] : null
              const what = veh ? <>Vehicle changed <span className="font-mono">{veh[0] || '—'}</span> → <span className="font-mono">{veh[1]}</span></>
                : c.result === 'cancelled' ? 'Cancelled' : c.result === 'recovered' ? 'Found on the portal after a failed reply' : 'Generated'
              const dot = veh ? 'bg-primary-base' : c.result === 'cancelled' ? 'bg-error-base' : 'bg-success-base'
              return (
                <li key={r.id} className="relative">
                  <span className={`absolute -left-[25px] top-1.5 size-2.5 rounded-full ring-4 ring-bg-white-0 ${dot}`} />
                  <div className="text-label-sm text-text-strong-950">{what}</div>
                  <div className="text-paragraph-xs text-text-sub-600">{dateTime(r.created_at)}{r.user_name ? ` · ${r.user_name}` : ''}</div>
                </li>
              )
            })}
          </ol>
        </Card>
      )}
    </div>
  )
}

interface AuditRow { id: number; created_at: string; user_name: string; action: string; changes: unknown }

/** The government portal's own e-way bill print: the number (and a captcha) gives the official copy. */
export const EWB_PORTAL_PRINT = 'https://ewaybillgst.gov.in/Others/EBPrintnew.aspx'

/** The same * the form fields use, for table headings. */
const Req = () => <span aria-hidden className="text-primary-base">*</span>

export function EwayBillList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // From the dashboard's "e-way bills end today" row.
  const [endsToday, setEndsToday] = useParamState('ends_today')
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<EwayBillDoc>('/gst/eway-bills/', { search: debounced, status, ends_today: endsToday }, isPhone)
  const list = useQuery({
    queryKey: ['/gst/eway-bills', debounced, status, endsToday],
    queryFn: () => api<Page<EwayBillDoc>>(`/gst/eway-bills/${qs({ search: debounced, status, ends_today: endsToday })}`),
    placeholderData: keepPreviousData,
    enabled: !isPhone,
  })
  // E-way bills made with the e-invoice are listed in the e-invoice queue; say so when some of those end today too.
  const withEinvoice = useQuery({
    queryKey: ['/gst/einvoices', 'ends_today'],
    queryFn: () => api<Page<unknown>>('/gst/einvoices/?ends_today=1'),
    enabled: Boolean(endsToday) && can('gst.view_einvoice'),
  })
  const alsoThere = withEinvoice.data?.count ?? 0
  // The counts on the tiles: one small query each.
  const useCount = (key: string, q: Record<string, string>) => useQuery({
    queryKey: ['/gst/eway-bills', 'count', key],
    queryFn: () => api<Page<unknown>>(`/gst/eway-bills/${qs({ ...q, page_size: '1' })}`),
  }).data?.count
  const live = useCount('live', { status: 'GENERATED' })
  const today = useCount('today', { ends_today: '1' })
  const drafts = useCount('drafts', { status: 'DRAFT' })
  const cancelled = useCount('cancelled', { status: 'CANCELLED' })
  const tiles: { key: string; label: string; value?: number; icon: typeof RiTruckLine; tone: string; on: boolean; pick: () => void }[] = [
    { key: 'live', label: 'Generated', value: live, icon: RiCheckboxCircleLine, tone: 'bg-success-lighter text-success-base', on: status === 'GENERATED' && !endsToday, pick: () => { setEndsToday(''); setStatus('GENERATED') } },
    { key: 'today', label: 'End today', value: today, icon: RiTimerLine, tone: 'bg-warning-lighter text-warning-base', on: Boolean(endsToday), pick: () => { setStatus(''); setEndsToday('1') } },
    { key: 'drafts', label: 'Drafts', value: drafts, icon: RiDraftLine, tone: 'bg-primary-alpha-10 text-primary-base', on: status === 'DRAFT', pick: () => { setEndsToday(''); setStatus('DRAFT') } },
    { key: 'cancelled', label: 'Cancelled', value: cancelled, icon: RiCloseCircleLine, tone: 'bg-error-lighter text-error-base', on: status === 'CANCELLED', pick: () => { setEndsToday(''); setStatus('CANCELLED') } },
  ]
  const rows = list.data?.results ?? []
  // The user picks and orders the columns; the e-way bill number always comes first, the arrow always last.
  const ewbCols = useColumns('eway-bills', [
    { key: 'ewb', label: 'E-way bill', fixed: true },
    { key: 'document', label: 'Document' },
    { key: 'route', label: 'Route' },
    { key: 'vehicle', label: 'Vehicle' },
    { key: 'value', label: 'Value' },
    { key: 'valid', label: 'Valid until' },
    { key: 'status', label: 'Status' },
  ])
  const ewbHead: Record<string, ReactNode> = {
    ewb: <Th>E-way bill</Th>, document: <Th>Document</Th>, route: <Th>Route</Th>, vehicle: <Th>Vehicle</Th>,
    value: <Th align="right">Value (₹)</Th>, valid: <Th>Valid until</Th>, status: <Th>Status</Th>, go: <Th />,
  }
  const ewbCell = (k: string, r: EwayBillDoc): ReactNode => {
    switch (k) {
      case 'ewb': return (
<Td>
                    <div className="whitespace-nowrap font-mono text-label-sm text-text-strong-950">{r.ewb_no || <span className="font-sans text-paragraph-sm text-text-soft-400">Not generated</span>}</div>
                    {r.ewb_date && <div className="whitespace-nowrap text-paragraph-xs text-text-sub-600">made {dateTime(r.ewb_date)}</div>}
                  </Td>
      )
      case 'document': return (
<Td>
                    <div className="whitespace-nowrap text-paragraph-sm text-text-strong-950">{r.doc_no}</div>
                    <div className="whitespace-nowrap text-paragraph-xs text-text-sub-600">{date(r.doc_date)} · {r.sub_supply_type_display}</div>
                  </Td>
      )
      case 'route': return (
<Td>
                    <div className="max-w-64 truncate text-paragraph-sm text-text-strong-950">{r.to_name}</div>
                    <div className="flex items-center gap-1 whitespace-nowrap text-paragraph-xs text-text-sub-600">
                      {r.from_place}<RiArrowRightLine className="size-3" />{r.to_place}{r.distance_km ? ` · ${r.distance_km} km` : ''}
                    </div>
                  </Td>
      )
      case 'vehicle': return (
<Td>{r.vehicle_no
                    ? <span className="whitespace-nowrap font-mono text-paragraph-sm text-text-strong-950">{r.vehicle_no}</span>
                    : <span className="whitespace-nowrap text-paragraph-xs text-text-soft-400">{r.status === 'GENERATED' ? 'Transporter adds' : '—'}</span>}</Td>
      )
      case 'value': return (
<Td align="right" strong className="whitespace-nowrap tabular-nums">{money(r.total_inv_value)}</Td>
      )
      case 'valid': return (
<Td>
                    {r.status === 'GENERATED' && r.valid_until ? <>
                      <div className="whitespace-nowrap text-paragraph-sm text-text-strong-950">{dateTime(r.valid_until)}</div>
                      <div className={`whitespace-nowrap text-paragraph-xs ${stillOpen(r.valid_until) ? 'text-text-sub-600' : 'text-error-base'}`}>{fromNow(r.valid_until)}</div>
                    </> : <span className="whitespace-nowrap text-paragraph-xs text-text-soft-400">{r.status === 'GENERATED' ? 'Starts with the vehicle' : '—'}</span>}
                  </Td>
      )
      case 'status': return (
<Td><EwbChip d={r} /></Td>
      )
      case 'go': return (
<Td align="right"><RiArrowRightSLine className="size-5 text-text-soft-400 transition group-hover:translate-x-0.5 group-hover:text-primary-base" /></Td>
      )
      default: return null
    }
  }
  return (
    <div>
      <PageHeader title="E-way bills" code="EWB" icon={RiTruckLine}
        description="Job work invoices, delivery challans and goods sent for job work.">
        {can('gst.manage_ewaybill') && <ButtonLink tone="primary" icon={RiAddLine} to="/gst/eway-bills/new">New e-way bill</ButtonLink>}
      </PageHeader>
      <HintText className="-mt-2 mb-4">
        Invoices for goods get their e-way bill with the e-invoice (IRN). Use this screen when there is no IRN, for example a job work
        invoice: open the posted invoice and press <i>Make e-way bill</i>, and the customer's parts and values are filled in.
      </HintText>
      <ErrorBanner error={list.error} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <button key={t.key} type="button" aria-pressed={t.on} onClick={() => (t.on ? (setStatus(''), setEndsToday('')) : t.pick())}
            className={`flex items-center gap-3 rounded-2xl bg-bg-white-0 p-4 text-left shadow-regular-xs ring-1 ring-inset transition hover:shadow-regular-md ${t.on ? 'ring-2 ring-primary-base' : 'ring-stroke-soft-200 hover:ring-stroke-sub-300'}`}>
            <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${t.tone}`}><t.icon className="size-5" /></span>
            <span className="min-w-0">
              <span className="block text-title-h5 tabular-nums text-text-strong-950">{t.value ?? '–'}</span>
              <span className="block text-paragraph-xs text-text-sub-600">{t.label}</span>
            </span>
          </button>
        ))}
      </div>
      {endsToday && (
        <Notice tone="warning">
          E-way bills that end today. Deliver the goods or extend them before midnight.{' '}
          {alsoThere > 0 && <>{alsoThere} more, made with the e-invoice, are in the <Link className="font-medium text-primary-base underline" to="/gst/einvoices?ends_today=1">e-invoice queue</Link>.{' '}</>}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => setEndsToday('')}>Show all</button>
        </Notice>
      )}
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" placeholder="E-way bill, document, party, vehicle" aria-label="Search" value={search} onChange={setSearch} />
            <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={setStatus}
              options={[{ value: 'DRAFT', label: 'Draft' }, { value: 'GENERATED', label: 'Generated' }, { value: 'CANCELLED', label: 'Cancelled' }]} />
          </div>
          <CardList list={cards} noun="e-way bills" getKey={(r) => r.id} empty="No e-way bills here."
            onOpen={(r) => navigate(`/gst/eway-bills/${r.id}`)}
            render={(r) => (
              <ListCard
                title={r.ewb_no ? <span className="font-mono">{r.ewb_no}</span> : <span className="font-normal text-text-sub-600">Not generated</span>}
                right={`₹${money(r.total_inv_value)}`}
                subtitle={<>{r.doc_no} · {r.to_name}</>}
                meta={<>{r.vehicle_no || date(r.doc_date)}{r.status === 'GENERATED' && r.valid_until ? ` · ends ${fromNow(r.valid_until)}` : ''}</>}
                status={<EwbChip d={r} />}
              />
            )} />
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" placeholder="E-way bill, document, party, vehicle" aria-label="Search" value={search} onChange={setSearch} />
          <Select aria-label="Status" className="w-44" value={status} placeholder="All" onChange={setStatus}
            options={[{ value: 'DRAFT', label: 'Draft' }, { value: 'GENERATED', label: 'Generated' }, { value: 'CANCELLED', label: 'Cancelled' }]} />
          <span className="flex-1" />
          <ColumnsMenu columns={ewbCols} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr>{[...ewbCols.visible, 'go'].map((k) => <Fragment key={k}>{ewbHead[k]}</Fragment>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/gst/eway-bills/${r.id}`)} className="group">
                  {[...ewbCols.visible, 'go'].map((k) => <Fragment key={k}>{ewbCell(k, r)}</Fragment>)}
                </Tr>
              ))}
              {list.data?.results.length === 0 && <EmptyRow colSpan={ewbCols.count + 1} icon={RiTruckLine}>No e-way bills here.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      )}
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
  const [justMade, setJustMade] = useState(false)
  const [printError, setPrintError] = useState<unknown>(null)
  const isPhone = useIsPhone()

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
  const [genPhase, setGenPhase] = useState<GenPhase>('saving')
  const generate = useMutation({
    mutationFn: async () => {
      // Each step ticks when its real request returns, and stays at least 0.3 s (GEN_STEP_MS).
      setGenPhase('saving')
      const saved = await atLeastAStep(() => save.mutateAsync())
      setGenPhase('sending')
      const done = await atLeastAStep(() => api<EwayBillDoc>(`/gst/eway-bills/${saved.id}/generate/`, { method: 'POST' }))
      setGenPhase('answered')
      await showAnswer()
      return done
    },
    onSuccess: (done) => {
      setNotice(`E-way bill ${done.ewb_no} generated.`)
      setJustMade(true)
      setTimeout(() => setJustMade(false), 6000)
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
        badge={!isNew && d ? <EwbChip d={d} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/gst/eway-bills">List</ButtonLink>
        {d?.invoice && <ButtonLink icon={RiFileTextLine} to={`/sales/invoices/${d.invoice}`}>Invoice {d.invoice_number}</ButtonLink>}
        {!isNew && editable && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => remove.mutate()} disabled={remove.isPending}>Delete draft</Button>}
      </PageHeader>
      {generate.error != null && !generate.isPending && (
        <Notice tone="error"><b>E-way bill not generated.</b> Fix what is marked below and press Generate again.</Notice>
      )}
      <ErrorBanner error={err ?? printError} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {d?.status === 'CANCELLED' && <Notice tone="warning">Cancelled {dateTime(d.cancelled_at)}: {d.cancel_reason}</Notice>}

      {generate.isPending && (
        <div className="mb-6 overflow-hidden rounded-2xl ring-1 ring-inset ring-stroke-soft-200">
          <EwbGenerating phase={genPhase} from={[form.from_place, form.from_pincode].filter(Boolean).join(' ')} to={[form.to_place, form.to_pincode].filter(Boolean).join(' ')} />
        </div>
      )}
      {d && d.status !== 'DRAFT' && <EwbSummary d={d} justMade={justMade}
        actions={<>
          <ShareMenu pdf={`/gst/eway-bills/${d.id}/pdf/`} fileName={`E-way bill ${d.ewb_no}`} onError={setPrintError}
            extra={[{ label: 'Official print', hint: 'on the e-way bill portal', icon: RiExternalLinkLine, onSelect: () => window.open(EWB_PORTAL_PRINT, '_blank', 'noreferrer') }]} />
          <span className="flex-1" />
          {status === 'GENERATED' && can('gst.manage_ewaybill') && <>
            <ChangeVehicleButton made={d.ewb_date} validUntil={d.valid_until} onClick={() => setDialog('vehicle')} />
            <CancelEwbButton made={d.ewb_date} onClick={() => setDialog('cancel')} />
          </>}
        </>}
        onAddVehicle={status === 'GENERATED' && can('gst.manage_ewaybill') ? () => setDialog('vehicle') : undefined} stateName={(sid) => stateOptions.find((o) => o.value === sid)?.label ?? ''} />}

      {(!d || d.status === 'DRAFT') && <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
        {/* Laid out in the portal's own order (EWB-01): transaction, bill from/to, items, transport, Part B. */}
        <PortalSection n={1} title="Transaction details" note={form.invoice ? `From invoice ${form.doc_no}` : 'The document the goods move under'}>
          <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Supply type" required>
              <Segmented value={form.supply_type ?? 'O'} options={[{ value: 'O', label: 'Outward' }, { value: 'I', label: 'Inward' }]} onChange={(v) => set({ supply_type: v as 'O' | 'I' })} />
            </Field>
            <Field label="Sub type" required><Select value={String(form.sub_supply_type ?? 1)} options={SUB_TYPES} onChange={(v) => set({ sub_supply_type: Number(v) })} /></Field>
            <Field label="Transaction type" required><Select value={String(form.transaction_type ?? 1)} options={TRANSACTION_TYPES} onChange={(v) => set({ transaction_type: Number(v) })} /></Field>
            {form.sub_supply_type === 8 ? (
              <Field label="Sub type description" required error={fieldError(err, 'sub_supply_desc')}><TextInput value={form.sub_supply_desc} maxLength={20} onChange={(v) => set({ sub_supply_desc: v })} /></Field>
            ) : <div className="hidden lg:block" />}
            <Field label="Document type" required><Select value={form.doc_type ?? 'INV'} options={DOC_TYPES} onChange={(v) => set({ doc_type: v })} /></Field>
            <Field label="Document no." required error={fieldError(err, 'doc_no')}><TextInput value={form.doc_no} maxLength={16} onChange={(v) => set({ doc_no: v })} /></Field>
            <Field label="Document date" required error={fieldError(err, 'doc_date')}><TextInput type="date" value={form.doc_date} onChange={(v) => set({ doc_date: v })} /></Field>
          </div>
        </PortalSection>

        <PortalSection n={2} title="Bill from and bill to" bodyClassName="p-0">
          <div className="grid lg:grid-cols-2">
            <div className="flex flex-col gap-5 p-5">
              <SubHead icon={RiMapPinLine}>Bill from</SubHead>
              <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
                <Field label="Name" wide><TextInput value={form.from_name} maxLength={100} onChange={(v) => set({ from_name: v })} /></Field>
                <Field label="GSTIN" required error={fieldError(err, 'from_gstin')}><TextInput className="font-mono" value={form.from_gstin} maxLength={15} onChange={(v) => set({ from_gstin: v.toUpperCase() })} /></Field>
                <Field label="State" required error={fieldError(err, 'from_state')}><Select value={form.from_state ?? ''} options={stateOptions} onChange={(v) => set({ from_state: Number(v) })} /></Field>
              </div>
              <SubHead icon={RiTruckLine}>Dispatch from</SubHead>
              <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
                <Field label="Address" wide><TextInput value={form.from_address} maxLength={120} onChange={(v) => set({ from_address: v })} /></Field>
                <Field label="Place"><TextInput value={form.from_place} maxLength={50} onChange={(v) => set({ from_place: v })} /></Field>
                <Field label="PIN code" required error={fieldError(err, 'from_pincode')}><TextInput className="font-mono" value={form.from_pincode} maxLength={6} onChange={(v) => set({ from_pincode: v })} /></Field>
              </div>
            </div>
            <div className="flex flex-col gap-5 border-t border-stroke-soft-200 p-5 lg:border-l lg:border-t-0">
              <SubHead icon={RiMapPinLine}>Bill to</SubHead>
              <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
                <Field label="Party" wide hint="Picks the name, GSTIN and address">
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => void pickParty(pid)} aria-label="Party" />
                </Field>
                <Field label="Name" wide><TextInput value={form.to_name} maxLength={100} onChange={(v) => set({ to_name: v })} /></Field>
                <Field label="GSTIN" required hint="URP when unregistered" error={fieldError(err, 'to_gstin')}><TextInput className="font-mono" value={form.to_gstin} maxLength={15} onChange={(v) => set({ to_gstin: v.toUpperCase() })} /></Field>
                <Field label="State" required error={fieldError(err, 'to_state')}><Select value={form.to_state ?? ''} options={stateOptions} onChange={(v) => set({ to_state: Number(v) })} /></Field>
              </div>
              <SubHead icon={RiTruckLine}>Ship to</SubHead>
              <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
                <Field label="Address" wide><TextInput value={form.to_address} maxLength={120} onChange={(v) => set({ to_address: v })} /></Field>
                <Field label="Place"><TextInput value={form.to_place} maxLength={50} onChange={(v) => set({ to_place: v })} /></Field>
                <Field label="PIN code" required error={fieldError(err, 'to_pincode')}><TextInput className="font-mono" value={form.to_pincode} maxLength={6} onChange={(v) => set({ to_pincode: v })} /></Field>
                <Field label="State" hint="Leave as bill to unless it differs"><Select value={form.ship_to_state ?? ''} placeholder="Same as bill to" options={stateOptions} onChange={(v) => set({ ship_to_state: v ? Number(v) : null })} /></Field>
              </div>
            </div>
          </div>
        </PortalSection>

        <PortalSection n={3} title="Item details" bodyClassName="p-0"
          note={form.invoice && form.remarks ? form.remarks : 'At least one line must be goods (HSN not starting 99)'}
          actions={editable && !isPhone ? <Button size="xsmall" icon={RiAddLine} onClick={() => set({ lines: [...form.lines, blankLine()] })}>Add item</Button> : undefined}>
          {fieldError(err, 'lines') && <p className="m-0 px-5 pt-3 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {isPhone ? (
            <div className="p-3">
              <EwbPhoneLines lines={form.lines} editable={editable} setLine={setLine}
                removeLine={(i) => set({ lines: form.lines.filter((_, j) => j !== i) })}
                addLine={() => { set({ lines: [...form.lines, blankLine()] }); return form.lines.length }} />
            </div>
          ) : (
          <div className="p-3">
            <Table dense>
              <thead><tr>
                <Th>#</Th><Th>Product name</Th><Th>Description</Th><Th>HSN<Req /></Th><Th align="right">Qty</Th><Th>Unit</Th><Th align="right">Taxable value (₹)<Req /></Th>
                <Th align="right">CGST %</Th><Th align="right">SGST %</Th><Th align="right">IGST %</Th><Th />
              </tr></thead>
              <tbody>
                {form.lines.map((l, i) => (
                  <Tr key={i}>
                    <Td muted className="w-8 tabular-nums">{i + 1}</Td>
                    <Td className="min-w-44"><TextInput aria-label="Product" value={l.product_name} maxLength={100} onChange={(v) => setLine(i, { product_name: v })} /></Td>
                    <Td className="min-w-36"><TextInput aria-label="Description" value={l.product_desc} maxLength={100} onChange={(v) => setLine(i, { product_desc: v })} /></Td>
                    <Td className="w-28"><TextInput aria-label="HSN" className="font-mono" value={l.hsn_code} maxLength={8} hasError={!l.hsn_code}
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
                {form.lines.length === 0 && <EmptyRow colSpan={11} icon={RiShoppingCart2Line}>No items yet. Add an item.</EmptyRow>}
              </tbody>
            </Table>
          </div>
          )}
          {/* The portal's totals strip under the items */}
          <div className="border-t border-stroke-soft-200 bg-bg-weak-50 px-5 py-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <span className="text-label-sm text-text-strong-950">Totals (₹)</span>
              {editable && <Button size="xsmall" icon={RiCalculatorLine} onClick={workOut}>Work out from items</Button>}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
              <Field label="Taxable" required error={fieldError(err, 'total_value')} hint={Math.abs(lineSum - n(form.total_value)) > 1 ? `Items: ${money(lineSum)}` : undefined}>
                <TextInput type="number" align="right" value={form.total_value} onChange={(v) => set({ total_value: v })} /></Field>
              <Field label="CGST"><TextInput type="number" align="right" value={form.cgst_value} onChange={(v) => set({ cgst_value: v })} /></Field>
              <Field label="SGST"><TextInput type="number" align="right" value={form.sgst_value} onChange={(v) => set({ sgst_value: v })} /></Field>
              <Field label="IGST"><TextInput type="number" align="right" value={form.igst_value} onChange={(v) => set({ igst_value: v })} /></Field>
              <Field label="Cess"><TextInput type="number" align="right" value={form.cess_value} onChange={(v) => set({ cess_value: v })} /></Field>
              <Field label="Other (+/−)"><TextInput type="number" align="right" value={form.other_value} onChange={(v) => set({ other_value: v })} /></Field>
              <Field label="Total invoice" required error={fieldError(err, 'total_inv_value')} hint={Math.abs(parts - n(form.total_inv_value)) > 1 ? `Adds up to ${money(parts)}` : undefined}>
                <TextInput type="number" align="right" className="font-medium" value={form.total_inv_value} onChange={(v) => set({ total_inv_value: v })} /></Field>
            </div>
          </div>
        </PortalSection>

        <PortalSection n={4} title="Transportation details" note="Who carries the goods and how far">
          <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Transporter name" wide><TextInput value={form.transporter_name} maxLength={100} onChange={(v) => set({ transporter_name: v })} /></Field>
            <Field label="Transporter ID" hint="GSTIN or TRANSIN; then the transporter can add the vehicle"><TextInput className="font-mono" value={form.transporter_id} maxLength={15} onChange={(v) => set({ transporter_id: v.toUpperCase() })} /></Field>
            <Field label="Approx. distance (km)" required hint="0 = the portal works it out" error={fieldError(err, 'distance_km')}>
              <TextInput type="number" min={0} max={4000} value={form.distance_km || ''} placeholder="0" onChange={(v) => set({ distance_km: Number(v) || 0 })} /></Field>
          </div>
        </PortalSection>

        <PortalSection n={5} title="Part B" note="The vehicle or the transport document">
          <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Mode" required wide>
              <Segmented value={form.trans_mode ?? '1'} options={MODES} onChange={(v) => set({ trans_mode: v })} />
            </Field>
            {(form.trans_mode ?? '1') === '1' ? (
              <Field label="Vehicle no." required={!form.transporter_id} wide hint={form.transporter_id ? 'Optional: the transporter can add it' : undefined} error={fieldError(err, 'vehicle_no')}>
                <TextInput className="font-mono" value={form.vehicle_no} maxLength={20} placeholder="HR55AB1234" onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
            ) : <div className="hidden lg:col-span-2 lg:block" />}
            <Field label="Transport doc no." required={(form.trans_mode ?? '1') !== '1'} hint="LR, RR, airway bill or bill of lading" error={fieldError(err, 'trans_doc_no')}>
              <TextInput value={form.trans_doc_no} maxLength={15} onChange={(v) => set({ trans_doc_no: v })} /></Field>
            <Field label="Transport doc date" required={(form.trans_mode ?? '1') !== '1'}><TextInput type="date" value={form.trans_doc_date ?? ''} onChange={(v) => set({ trans_doc_date: v || null })} /></Field>
          </div>
        </PortalSection>

        {editable && (
          <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-2xl bg-bg-white-0/90 px-5 py-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 backdrop-blur">
            <span className="flex-1 text-paragraph-sm text-text-sub-600">
              {form.lines.length} item{form.lines.length === 1 ? '' : 's'} · Total invoice <strong className="text-label-lg tabular-nums text-text-strong-950">₹ {money(form.total_inv_value ?? 0)}</strong>
            </span>
            <Button icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save draft</Button>
            <Button tone="primary" icon={RiSendPlaneLine} onClick={() => { setNotice(''); generate.mutate() }} disabled={generate.isPending}>
              {generate.isPending ? 'Generating…' : 'Generate e-way bill'}</Button>
          </div>
        )}
      </fieldset>}

      {d && dialog === 'vehicle' && <VehicleDialog url={`/gst/eway-bills/${d.id}/vehicle/`} ewbNo={d.ewb_no} vehicleNo={d.vehicle_no} validUntil={d.valid_until} onClose={() => setDialog(null)} onDone={refresh} />}
      {d && dialog === 'cancel' && <CancelDialog url={`/gst/eway-bills/${d.id}/cancel/`} ewbNo={d.ewb_no} ewbDate={d.ewb_date} onClose={() => setDialog(null)} onDone={refresh} />}
    </div>
  )
}

/** Stand-alone e-way bills of a posted invoice, with a button to make one (job work invoices). */
/** E-way bill items on a phone: a card per item; a tap opens the item's fields in a sheet. */
function EwbPhoneLines({ lines, editable, setLine, removeLine, addLine }: {
  lines: EwayBillLine[]; editable: boolean; setLine: (i: number, patch: Partial<EwayBillLine>) => void; removeLine: (i: number) => void; addLine: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.product_name && !lines[i]?.hsn_code, removeLine)
  const l = open ? lines[open.i] : undefined
  const ro = !editable
  return (
    <div>
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ i }) => i} empty="No items yet. Add an item."
        onOpen={({ i }) => setOpen({ i, isNew: false })}
        render={({ x }) => (
          <ListCard title={x.product_name || <span className="text-text-sub-600">Name the product</span>} right={`₹${money(x.taxable_value)}`}
            subtitle={x.product_desc || undefined}
            meta={[x.hsn_code ? `HSN ${x.hsn_code}` : 'No HSN', `${x.qty} ${x.unit}`,
              n(x.igst_rate) ? `IGST ${n(x.igst_rate)}%` : n(x.cgst_rate) + n(x.sgst_rate) ? `GST ${n(x.cgst_rate) + n(x.sgst_rate)}%` : ''].filter(Boolean).join(' · ')}
            status={!x.hsn_code ? <span className="text-label-sm text-error-base">HSN needed</span> : undefined} />
        )} />
      {editable && <AddLineButton label="Add item" onClick={() => setOpen({ i: addLine(), isNew: true })} />}
      <Sheet open={Boolean(l)} onClose={close} icon={RiShoppingCart2Line} title={open?.isNew ? 'New item' : l?.product_name || `Item ${(open?.i ?? 0) + 1}`}
        footer={l && (
          <>
            {editable && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(open!.i); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && open && (
          <fieldset disabled={ro} className="m-0 flex flex-col gap-4 border-0 p-0 pb-2">
            <Field label="Product name"><TextInput size="medium" value={l.product_name} maxLength={100} onChange={(v) => setLine(open.i, { product_name: v })} /></Field>
            <Field label="Description"><TextInput size="medium" value={l.product_desc} maxLength={100} onChange={(v) => setLine(open.i, { product_desc: v })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="HSN" required><TextInput size="medium" className="font-mono" inputMode="numeric" value={l.hsn_code} maxLength={8} hasError={!l.hsn_code}
                onChange={(v) => setLine(open.i, { hsn_code: v.replace(/\D/g, '') })} /></Field>
              <Field label="Taxable value (₹)" required><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.taxable_value} onChange={(v) => setLine(open.i, { taxable_value: v })} /></Field>
              <Field label="Quantity"><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.qty} onChange={(v) => setLine(open.i, { qty: v })} /></Field>
              <Field label="Unit"><TextInput size="medium" value={l.unit} maxLength={3} onChange={(v) => setLine(open.i, { unit: v.toUpperCase() })} /></Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label="CGST %"><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.cgst_rate} onChange={(v) => setLine(open.i, { cgst_rate: v })} /></Field>
              <Field label="SGST %"><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.sgst_rate} onChange={(v) => setLine(open.i, { sgst_rate: v })} /></Field>
              <Field label="IGST %"><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.igst_rate} onChange={(v) => setLine(open.i, { igst_rate: v })} /></Field>
            </div>
          </fieldset>
        )}
      </Sheet>
    </div>
  )
}

export function InvoiceEwayBills({ invoiceId, liveElsewhere }: { invoiceId: number; liveElsewhere?: boolean }) {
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
      {!active && !liveElsewhere && can('gst.manage_ewaybill') && (
        <div className="no-print pt-2">
          <ButtonLink size="xsmall" icon={RiTruckLine} to={`/gst/eway-bills/new?invoice=${invoiceId}`}>Make e-way bill</ButtonLink>
        </div>
      )}
    </Card>
  )
}
