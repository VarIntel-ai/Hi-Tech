import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine, RiArrowLeftLine, RiAttachment2, RiCameraLine, RiCloseCircleLine, RiDeleteBinLine, RiDoorOpenLine,
  RiEditLine, RiFileList3Line, RiInboxArchiveLine, RiSaveLine, RiSearchLine, RiTruckLine,
} from '@remixicon/react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, ApiError, authHeaders, qs, type Page, fromThisUnit } from '../../api/client'
import { apiUrl } from '../../platform/server'
import { shrinkPhoto } from '../../platform/photo'
import { useIsPhone } from '../../platform/screen'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Sheet } from '../../components/Sheet'
import { ScanChallanBanner, ScanChallanDialog } from './ScanChallan'
import type { GateEntry, GateEntryLine, GateEntryType, Item, NumberSeries, Party, PendingOrderLine, Uom } from '../../api/types'
import { useSession } from '../../auth/session'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import {
  Button, ButtonLink, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, HintText, IconButton, InlineField,
  Loading, Modal, Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, Th, TextInput, Tr, useDebounced,
} from '../../components/ui'
import { CopiesDialog, useCopies } from './Copies'
import { NewItemDialog } from './NewItemDialog'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'
import { ProcessChain } from '../../components/ProcessChain'
import { cn } from '../../alignui/utils/cn'
import { SeriesSelect, useDocSeries } from '../../series'

export const ENTRY_TYPES: { value: GateEntryType; label: string }[] = [
  { value: 'PUR', label: 'Purchase' },
  { value: 'RET', label: 'Returnable receipt' },
  { value: 'SRT', label: 'Sale return' },
  { value: 'JOB', label: 'Job work challan' },
  { value: 'WAR', label: 'Warranty' },
  { value: 'CON', label: 'Consumable' },
  { value: 'WRT', label: 'Warranty return' },
  { value: 'NRG', label: 'NRGP' },
]

const PACKAGE_TYPES = [
  { value: 'BOX', label: 'Box' }, { value: 'BAG', label: 'Bag' }, { value: 'CRT', label: 'Crate / bin' },
  { value: 'DRM', label: 'Drum' }, { value: 'PLT', label: 'Pallet' }, { value: 'BDL', label: 'Bundle' }, { value: 'LSE', label: 'Loose' },
]

/** ISO timestamp → value for <input type="datetime-local"> in the browser's time zone. */
function toLocalInput(iso: string | null | undefined) {
  const d = iso ? new Date(iso) : new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Native radio styled as a pill; keeps browser keyboard behaviour and fieldset disabling. */
function RadioPill({ name, checked, onChange, children }: { name: string; checked: boolean; onChange: () => void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-bg-white-0 px-3 py-1.5 text-paragraph-sm text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200 transition has-[:checked]:bg-primary-alpha-10 has-[:checked]:ring-primary-base has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60">
      <input type="radio" name={name} checked={checked} onChange={onChange} className="size-4 accent-primary-base" />
      {children}
    </label>
  )
}

const STATUSES = [{ value: 'O', label: 'Awaiting receipt' }, { value: 'R', label: 'Received' }, { value: 'X', label: 'Cancelled' }]

// The register's columns: what each shows, and how its filter box works (the server knows the same keys).
const GATE_COLUMNS: GridColumn<GateEntry>[] = [
  { key: 'number', label: 'Entry no.', width: 130, fixed: true, filter: 'text',
    text: (g) => g.number, cell: (g) => <Link to={`/gate/entries/${g.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-primary-base hover:underline">{g.number}<UnitTag row={g} className="ml-1.5" /></Link> },
  { key: 'date', label: 'Date & time', width: 150, filter: 'date', text: (g) => dateTime(g.entry_at), cell: (g) => <span className="text-text-sub-600">{dateTime(g.entry_at)}</span> },
  { key: 'type', label: 'Type', width: 140, filter: { options: ENTRY_TYPES }, cell: (g) => g.entry_type_display },
  { key: 'party', label: 'Party', width: 230, filter: 'text', text: (g) => g.party_name, cell: (g) => <span title={g.party_name}>{g.party_name}</span> },
  { key: 'challan', label: 'Challan', width: 140, filter: 'text', cell: (g) => g.challan_no },
  { key: 'challan_date', label: 'Challan date', width: 120, filter: 'date', cell: (g) => (g.challan_date ? date(g.challan_date) : '') },
  { key: 'bill', label: 'Bill', width: 140, filter: 'text', cell: (g) => g.bill_no },
  { key: 'vehicle', label: 'Vehicle no.', width: 120, filter: 'text', on: false, cell: (g) => g.vehicle_no },
  { key: 'value', label: 'Invoice value (₹)', width: 130, align: 'right', filter: 'number', on: false, text: (g) => g.invoice_value ?? '', cell: (g) => money(g.invoice_value ?? '0') },
  { key: 'ewb', label: 'E-way bill', width: 140, filter: 'text', on: false,
    text: (g) => g.eway_bill_no || (g.no_eway_bill ? 'None' : ''), cell: (g) => g.eway_bill_no || (g.no_eway_bill ? <span className="text-text-sub-600">None</span> : '') },
  { key: 'lines', label: 'Lines', width: 80, align: 'right', filter: 'number', cell: (g) => g.lines.length },
  { key: 'qty', label: 'Challan qty', width: 110, align: 'right', filter: 'number', text: (g) => g.total_challan_qty, cell: (g) => qty(g.total_challan_qty) },
  { key: 'status', label: 'Status', width: 150, filter: { options: STATUSES }, text: (g) => g.status_display, cell: (g) => <StatusBadge status={g.status} label={g.status_display} /> },
  { key: 'receipt', label: 'Receipt', width: 130, filter: 'text', sortable: false,
    text: (g) => g.receipt?.number ?? '', cell: (g) => (g.receipt ? g.receipt.number : <span className="text-text-soft-400">—</span>) },
]

function GateEntriesByEntry({ switcher }: { switcher: ReactNode }) {
  const navigate = useNavigate()
  const { can } = useSession()
  // Opened from the dashboard ("waiting", a status): every such entry is listed, whatever its date.
  const [params] = useSearchParams()
  const anyDate = params.has('status') || params.has('waiting') || params.has('f_status')
  // "waiting" comes from the dashboard's "loads waiting at the gate": open job work and purchase entries no receipt was made from yet.
  const grid = useGrid(GATE_COLUMNS, { status: '', waiting: '', from: anyDate ? '' : firstOfMonth(), to: anyDate ? '' : today() })
  const { f, page, size } = grid
  const { status, waiting, from, to } = f.applied
  const [trayOpen, setTrayOpen] = useState(false)
  // Photos waiting in the tray, not yet attached to an entry: shown as a count on the button.
  const waitingPhotos = useCopies(undefined, can('gate.view_gateentry')).data?.length ?? 0
  const fetchPage = (p: number, n: number) =>
    api<Page<GateEntry>>(`/gate/entries/${qs({ ...grid.params, from: undefined, to: undefined, date_from: from, date_to: to, status, waiting, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/gate/entries', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = [
    ...(can('gate.view_gateentry') ? [{ label: waitingPhotos ? `Photo tray (${waitingPhotos > 99 ? '99+' : waitingPhotos})` : 'Photo tray', icon: RiInboxArchiveLine, hotkey: 'p', onClick: () => setTrayOpen(true) }] : []),
    ...(can('gate.add_gateentry') ? [{ label: 'New gate entry', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/gate/entries/new') }] : []),
  ]
  return (
    <div>
      <PageHeader title="Gate inward register" code="S3002" icon={RiDoorOpenLine} description="Material arriving at the gate against challans and bills.">{switcher}</PageHeader>
      {trayOpen && <CopiesDialog canEdit={can('gate.change_gateentry')} onClose={() => setTrayOpen(false)} />}
      {waiting && (
        <Notice>
          Loads waiting at the gate: no receipt made yet.{' '}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => f.apply({ waiting: '', from: firstOfMonth(), to: today() })}>Show all entries</button>
        </Notice>
      )}
      <DataGrid listKey="gate-entries" title="Gate inward register" fetchPage={fetchPage} grid={grid} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(g) => g.id} onOpen={(g) => navigate(`/gate/entries/${g.id}`)} actions={actions} noun="entries"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty="No gate entries match. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-40" value={f.draft.status} placeholder="Any status" onChange={(v) => f.apply({ status: v })} options={STATUSES} />
        </>} />
    </div>
  )
}

/* ------------------------------------------------------------------ the register by item line (the old program's layout) */

type GateLineRow = {
  id: number; entry: number; number: string; entry_at: string; entry_type_display: string; status: 'O' | 'R' | 'X'; status_display: string
  party_code: string; party_name: string; party_city: string; challan_no: string; challan_date: string | null; bill_no: string; bill_date: string | null
  order_no: string; order_date: string | null; line_no: number; item_code: string; item_name: string; uom: string
  challan_qty: string; rate: string; amount: string; delivery_person: string; contact_no: string; vehicle_no: string
  pdir_received: boolean; entry_remarks: string
}
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
const paper = (r: GateLineRow) =>
  r.challan_no ? `${r.challan_no}${r.challan_date ? ` · ${date(r.challan_date)}` : ''}` : r.bill_no ? `${r.bill_no}${r.bill_date ? ` · ${date(r.bill_date)}` : ''}` : ''
const filled = (v: string) => (v && !/^(na|n\/a|n\/s|n\/|\.|0+|-)$/i.test(v.trim()) ? v : '')

// Same columns, in the same order, as the old program's gate register (S3002 → Register): one row per item received.
const LINE_COLUMNS: GridColumn<GateLineRow>[] = [
  { key: 'number', label: 'Entry no.', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <Link to={`/gate/entries/${r.entry}`} onClick={(e) => e.stopPropagation()} className="font-medium text-primary-base hover:underline">{r.number}</Link> },
  { key: 'date', label: 'Date', width: 105, filter: 'date', text: (r) => date(r.entry_at), cell: (r) => date(r.entry_at) },
  { key: 'time', label: 'Time', width: 70, sortable: false, text: (r) => time(r.entry_at), cell: (r) => <span className="text-text-sub-600">{time(r.entry_at)}</span> },
  { key: 'challan', label: 'Challan / invoice no.', width: 170, filter: 'text', text: paper, cell: (r) => <span title={paper(r)}>{paper(r)}</span> },
  { key: 'order', label: 'Our PO / SO no.', width: 140, filter: 'text', text: (r) => r.order_no, cell: (r) => r.order_no || <span className="text-text-soft-400">—</span> },
  { key: 'party', label: 'Party', width: 230, filter: 'text', text: (r) => `${r.party_name}${r.party_city ? `, ${r.party_city}` : ''}`,
    cell: (r) => <span title={`${r.party_code} · ${r.party_name}${r.party_city ? `, ${r.party_city}` : ''}`}>{r.party_name}{r.party_city && <span className="text-text-sub-600">, {r.party_city}</span>}</span> },
  { key: 'item_name', label: 'Description of goods', width: 260, filter: 'text', text: (r) => r.item_name, cell: (r) => <span title={r.item_name}>{r.item_name}</span> },
  { key: 'item_code', label: 'Item code', width: 140, filter: 'text', text: (r) => r.item_code, cell: (r) => <span className="font-medium">{r.item_code}</span> },
  { key: 'qty', label: 'Qty', width: 90, align: 'right', filter: 'number', text: (r) => r.challan_qty, cell: (r) => qty(r.challan_qty) },
  { key: 'rate', label: 'Rate', width: 80, align: 'right', filter: 'number', text: (r) => r.rate, cell: (r) => (Number(r.rate) ? money(r.rate) : <span className="text-text-soft-400">—</span>) },
  { key: 'amount', label: 'Amount', width: 100, align: 'right', filter: 'number', text: (r) => r.amount, cell: (r) => (Number(r.amount) ? money(r.amount) : <span className="text-text-soft-400">—</span>) },
  { key: 'driver', label: 'Driver', width: 120, filter: 'text', text: (r) => filled(r.delivery_person), cell: (r) => filled(r.delivery_person) },
  { key: 'pdir', label: 'PDIR', width: 70, filter: { options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }, text: (r) => (r.pdir_received ? 'Yes' : 'No'), cell: (r) => (r.pdir_received ? 'Yes' : '') },
  { key: 'mobile', label: 'Driver mobile', width: 120, filter: 'text', text: (r) => filled(r.contact_no), cell: (r) => filled(r.contact_no) },
  { key: 'vehicle', label: 'Vehicle no.', width: 120, filter: 'text', text: (r) => r.vehicle_no, cell: (r) => r.vehicle_no },
  { key: 'remarks', label: 'Remarks', width: 180, filter: 'text', text: (r) => r.entry_remarks, cell: (r) => <span title={r.entry_remarks}>{r.entry_remarks}</span> },
  { key: 'type', label: 'Type', width: 140, filter: { options: ENTRY_TYPES }, on: false, text: (r) => r.entry_type_display, cell: (r) => r.entry_type_display },
  { key: 'status', label: 'Status', width: 150, filter: { options: STATUSES }, on: false, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

function GateEntriesByItem({ switcher }: { switcher: ReactNode }) {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(LINE_COLUMNS, { status: '', from: firstOfMonth(), to: today() })
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<GateLineRow>>(`/gate/entry-lines/${qs({ ...grid.params, from: undefined, to: undefined, view: undefined, date_from: from, date_to: to, status, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({ queryKey: ['/gate/entry-lines', grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  const actions: GridAction[] = can('gate.add_gateentry') ? [{ label: 'New gate entry', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/gate/entries/new') }] : []
  return (
    <div>
      <PageHeader title="Gate inward register" code="S3002" icon={RiDoorOpenLine} description="Every item received at the gate, one row per item.">{switcher}</PageHeader>
      <DataGrid listKey="gate-entry-lines" title="Gate register by item" fetchPage={fetchPage} grid={grid} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/gate/entries/${r.entry}`)} actions={actions} noun="items"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty="No items received in this period. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-40" value={f.draft.status} placeholder="Pending and received" onChange={(v) => f.apply({ status: v })} options={STATUSES} />
        </>} />
    </div>
  )
}

/** The gate register, by item (the old program's layout, the default) or by entry. Dashboard links open it by entry. */
export function GateEntryList() {
  const isPhone = useIsPhone()
  const [params, setParams] = useSearchParams()
  const byEntry = params.get('view') === 'entries' || params.has('waiting') || params.has('status')
  const go = (entries: boolean) => setParams(entries ? { view: 'entries' } : {})
  const tab = (on: boolean) => cn('h-8 rounded-md px-3 text-paragraph-xs font-medium transition', on ? 'bg-bg-white-0 text-text-strong-950 shadow-regular-xs' : 'text-text-sub-600 hover:text-text-strong-950')
  const switcher = (
    <div role="tablist" aria-label="Show the register" className="ml-auto flex rounded-lg bg-bg-weak-50 p-0.5 ring-1 ring-inset ring-stroke-soft-200">
      <button type="button" role="tab" aria-selected={!byEntry} onClick={() => go(false)} className={tab(!byEntry)}>By item</button>
      <button type="button" role="tab" aria-selected={byEntry} onClick={() => go(true)} className={tab(byEntry)}>By entry</button>
    </div>
  )
  if (isPhone) return <PhoneGateEntries />
  return byEntry ? <GateEntriesByEntry switcher={switcher} /> : <GateEntriesByItem switcher={switcher} />
}

/** The gate register on a phone: one card per entry, 30 at a time as you scroll. */
function PhoneGateEntries() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [params, setParams] = useSearchParams()
  const waiting = params.get('waiting') ?? ''
  const anyDate = params.has('status') || params.has('waiting')
  const [status, setStatus] = useState(params.get('status') ?? '')
  const [from, setFrom] = useState(anyDate ? '' : firstOfMonth())
  const [to, setTo] = useState(anyDate ? '' : today())
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const [trayOpen, setTrayOpen] = useState(false)
  const cards = useLoadMore<GateEntry>('/gate/entries/', { search: debounced, status, waiting, date_from: from, date_to: to })
  return (
    <div>
      <PageHeader title="Gate inward register" code="S3002" icon={RiDoorOpenLine} description="Material arriving at the gate against challans and bills.">
        {can('gate.add_gateentry') && <ButtonLink tone="primary" icon={RiAddLine} to="/gate/entries/new">New entry</ButtonLink>}
        {can('gate.view_gateentry') && <Button icon={RiInboxArchiveLine} onClick={() => setTrayOpen(true)}>Photo tray</Button>}
      </PageHeader>
      {trayOpen && <CopiesDialog canEdit={can('gate.change_gateentry')} onClose={() => setTrayOpen(false)} />}
      {waiting && (
        <Notice>
          Loads waiting at the gate: no receipt made yet.{' '}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => { setParams({}); setFrom(firstOfMonth()); setTo(today()) }}>Show all entries</button>
        </Notice>
      )}
      <ErrorBanner error={cards.error} />
      <div className="mb-3 flex flex-col gap-2">
        <TextInput icon={RiSearchLine} className="w-full" placeholder="Entry no., party, challan, vehicle" aria-label="Search" value={search} onChange={setSearch} />
        <div className="grid grid-cols-2 gap-2">
          <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={setFrom} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={setTo} /></InlineField>
        </div>
        <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={setStatus} options={STATUSES} />
      </div>
      <CardList list={cards} noun="gate entries" getKey={(g) => g.id} empty="No gate entries for these dates." onOpen={(g) => navigate(`/gate/entries/${g.id}`)}
        render={(g) => (
          <ListCard title={g.number} right={`${g.lines.length} item${g.lines.length === 1 ? '' : 's'}`}
            subtitle={`${g.party_name}${g.challan_no ? ` · challan ${g.challan_no}` : ''}`}
            meta={`${dateTime(g.entry_at)} · ${g.entry_type_display}`} status={<StatusBadge status={g.status} label={g.status_display} />} />
        )} />
    </div>
  )
}

/** Invoice value at which an e-way bill number (or a "no e-way bill" reason) is needed; same as the server. */
const EWAY_BILL_LIMIT = 50000

type Form = Omit<Partial<GateEntry>, 'lines'> & { lines: GateEntryLine[] }

const blank = (): Form => ({
  entry_at: new Date().toISOString(), entry_type: 'JOB', delivery_mode: 'HAND', invoice_value: '0', packets: 0,
  pdir_received: false, package_type: '', lines: [], shipping_at: '', bill_no: '', challan_no: '', transporter_name: '',
  vehicle_no: '', lr_no: '', delivery_person: '', contact_no: '', eway_bill_no: '', no_eway_bill: false, no_eway_bill_reason: '', remarks: '',
  consignee: null, lr_date: null, driver_licence_no: '', vehicle_insurance_no: '', is_service: false,
  original_invoice: null, original_invoice_no: '', original_invoice_date: null,
  bill_date: null, challan_date: null, eway_bill_date: null,
})

export function GateEntryEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>(blank)
  const [entryAt, setEntryAt] = useState(toLocalInput(null))
  const [cancelling, setCancelling] = useState(false)
  const [notice, setNotice] = useState('')
  const [itemSearch, setItemSearch] = useState<number | null>(null)
  // "Add new item": material that isn't in the item master yet
  const [newItemOpen, setNewItemOpen] = useState(false)
  // An item searched for that is on an open order of this party: the guard is shown those order lines to tick.
  const [orderMatch, setOrderMatch] = useState<{ item: Item; rows: PendingOrderLine[] } | null>(null)
  // The last searched item ticked on its only fitting order line, so the guard can still keep it off the order.
  const [autoTicked, setAutoTicked] = useState<{ item: Item; key: string; order: string } | null>(null)
  const [copiesOpen, setCopiesOpen] = useState(false)
  // photos ticked on a new entry, attached right after its first save
  const [pendingCopies, setPendingCopies] = useState<number[]>([])
  const copies = useCopies(isNew ? undefined : Number(id), !isNew)
  const isPhone = useIsPhone()
  const cameraInput = useRef<HTMLInputElement>(null)
  // The line open in the phone sheet: an order line (by its key) or an item not on an order (by item id).
  const [sheet, setSheet] = useState<{ key?: string; item?: number } | null>(null)
  // "Scan challan" on a new entry: the picked challan becomes one of the entry's copies once the entry is saved.
  const [scanning, setScanning] = useState(false)
  const [scanFile, setScanFile] = useState<File | null>(null)

  const entry = useQuery({ queryKey: ['/gate/entries', id], queryFn: () => api<GateEntry>(`/gate/entries/${id}/`), enabled: !isNew })
  const uoms = useQuery({
    queryKey: ['/masters/uoms/', 'all'],
    queryFn: async () => {
      const res = await api<Page<Uom> | Uom[]>('/masters/uoms/?page_size=500')
      return Array.isArray(res) ? res : res.results
    },
  })
  const uomOptions = (uoms.data ?? []).map((u) => ({ value: String(u.id), label: u.code }))
  const series = useQuery({ queryKey: ['/number-series', 'GE'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=GE&is_active=true') })
  const party = useQuery({
    queryKey: ['/masters/parties/', 'one', form.party],
    queryFn: () => api<Party>(`/masters/parties/${form.party}/`),
    enabled: Boolean(form.party),
  })
  const status = entry.data?.status ?? 'O'
  const canEdit = status === 'O' && !entry.data?.receipt && (isNew ? can('gate.add_gateentry') : can('gate.change_gateentry'))
  // A saved entry opens to read; Edit unlocks it, so nothing is changed by a stray click or keystroke.
  const [editing, setEditing] = useState(false)
  const editable = canEdit && (isNew || editing)
  const discard = () => {
    if (entry.data) { setForm({ ...entry.data }); setEntryAt(toLocalInput(entry.data.entry_at)) }
    save.reset(); setEditing(false)
  }
  // A purchase entry is received against the party's purchase-order lines; every other type against customer order lines.
  const isPurchase = form.entry_type === 'PUR'
  const pending = useQuery({
    queryKey: ['pending-lines', form.party, isPurchase, entryAt.slice(0, 10)],
    queryFn: async () => isPurchase
      ? (await api<{ po_line: number; order: number; order_number: string; order_date: string; item: number; item_code: string; item_name: string; ordered_qty: string; balance_qty: string; rate: string; discount_pct: string; open_ended: boolean }[]>(`/purchase/orders/pending-lines/?party=${form.party}&on=${entryAt.slice(0, 10)}`))
        .map((r): PendingOrderLine => ({ ...r, order_line: 0, customer_po_no: '', customer_po_date: null }))
      : api<PendingOrderLine[]>(`/sales/orders/pending-lines/?party=${form.party}&all=1`),
    enabled: Boolean(form.party) && editable,
  })

  useEffect(() => {
    if (entry.data) {
      setForm({ ...entry.data })
      setEntryAt(toLocalInput(entry.data.entry_at))
    }
  }, [entry.data])
  // CMC keeps purchase gate entries on their own series (PQ) and everything else on GE: the entry type decides it.
  const typeSeries = useMemo(() => {
    const all = series.data ?? []
    const isPurchaseSeries = (s: NumberSeries) => s.code === 'PQ' || /purchase/i.test(s.name)
    const match = all.filter((s) => isPurchaseSeries(s) === isPurchase)
    return match.length ? match : all
  }, [series.data, isPurchase])
  const seriesList = useDocSeries(typeSeries, form.entry_at, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  // An order row and the entry line picked from it share a key: "p<id>" for a purchase-order line, "o<id>" for a customer order line.
  const rowKey = (r: PendingOrderLine) => (r.po_line ? `p${r.po_line}` : `o${r.order_line}`)
  const lineKey = (l: GateEntryLine) => (l.po_line ? `p${l.po_line}` : l.order_line ? `o${l.order_line}` : '')
  const byOrderLine = useMemo(() => new Map(form.lines.filter((l) => l.order_line || l.po_line).map((l) => [lineKey(l), l])), [form.lines])
  const freeLines = form.lines.filter((l) => !l.order_line && !l.po_line)
  // Ticked order lines the order list no longer shows (the date was changed, or the order closed): kept visible so
  // they can be removed instead of being saved unseen.
  const shownKeys = new Set((pending.data ?? []).map(rowKey))
  const unlistedLines = pending.data ? form.lines.filter((l) => (l.order_line || l.po_line) && !shownKeys.has(lineKey(l))) : []
  const totalQty = form.lines.reduce((s, l) => s + Number(l.challan_qty || 0), 0)

  function toggleOrderLine(row: PendingOrderLine, on: boolean) {
    if (on) {
      set({ lines: [...form.lines, { item: row.item, item_code: row.item_code, item_name: row.item_name, order_line: row.po_line ? null : row.order_line, po_line: row.po_line ?? null, order_number: row.customer_po_no || row.order_number, challan_qty: '', rate: row.rate }] })
    } else {
      set({ lines: form.lines.filter((l) => lineKey(l) !== rowKey(row)) })
    }
  }
  /** Adds an item that isn't on an order (picked in the search, or just made with "Add new item"). */
  function addFreeItem(rec: Item) {
    setForm((f) => (f.lines.some((l) => !l.order_line && !l.po_line && l.item === rec.id) ? f : {
      ...f, lines: [...f.lines, { item: rec.id, item_code: rec.code, item_name: rec.name, order_line: null, challan_qty: '' }],
    }))
  }
  /** A searched item that is on an open order is offered as that order line first, so the entry stays linked to the
   *  order; the guard can still say it isn't on an order (CMC allows free items). */
  function pickSearchedItem(rec: Item) {
    if (!pending.isSuccess) {
      // Not known yet whether the item is on an order: don't add it as a free line on a guess.
      setNotice(pending.isError ? "The party's order lines could not be loaded. Reload the page, then search the item again." : "The party's order lines are still loading. Search the item again in a moment.")
      return
    }
    const rows = pending.data.filter((r) => r.item === rec.id && !byOrderLine.has(rowKey(r)))
    if (rows.length === 1) {
      // Only one order line fits: it is ticked at once (the guard can untick it above if it isn't right).
      toggleOrderLine(rows[0], true)
      setAutoTicked({ item: rec, key: rowKey(rows[0]), order: rows[0].customer_po_no || rows[0].order_number })
    } else if (rows.length) setOrderMatch({ item: rec, rows })
    else addFreeItem(rec)
  }
  function setLine(match: (l: GateEntryLine) => boolean, patch: Partial<GateEntryLine>) {
    set({ lines: form.lines.map((l) => (match(l) ? { ...l, ...patch } : l)) })
  }
  const setLineQty = (match: (l: GateEntryLine) => boolean, value: string) => setLine(match, { challan_qty: value })
  /** Rate, assessable rate and second-unit cells, the same for order lines and free lines. */
  function lineExtras(line: GateEntryLine | undefined, label: string, match: (l: GateEntryLine) => boolean) {
    const num = (key: 'rate' | 'assessable_rate' | 'alt_qty', name: string) => (
      <Td align="right">
        <TextInput aria-label={`${name} for ${label}`} size="xsmall" align="right" className="ml-auto w-24" type="number" step="any"
          disabled={!line} value={line?.[key] ?? ''} onChange={(v) => setLine(match, { [key]: v })} />
      </Td>
    )
    return (
      <>
        {num('rate', 'Rate')}
        {num('assessable_rate', 'Assessable rate')}
        {num('alt_qty', 'Second unit quantity')}
        <Td>
          <Select size="xsmall" className="w-24" aria-label={`Second unit for ${label}`} disabled={!line} placeholder="—" options={uomOptions}
            value={line?.alt_uom ? String(line.alt_uom) : ''} onChange={(v) => setLine(match, { alt_uom: v ? Number(v) : null })} />
        </Td>
      </>
    )
  }

  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        entry_at: entryAt,
        lines: form.lines.map(({ item, order_line, po_line, challan_qty, rate, assessable_rate, alt_qty, alt_uom, remarks }) => ({
          item, order_line, po_line: po_line ?? null, challan_qty: challan_qty || '0', rate: rate || '0',
          assessable_rate: assessable_rate || '0', alt_qty: alt_qty || '0', alt_uom: alt_uom ?? null, remarks: remarks ?? '',
        })),
      }
      return isNew ? api<GateEntry>('/gate/entries/', { method: 'POST', json: body }) : api<GateEntry>(`/gate/entries/${id}/`, { method: 'PUT', json: body })
    },
    onSuccess: async (saved) => {
      queryClient.setQueryData(['/gate/entries', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries'] })
      void queryClient.invalidateQueries({ queryKey: ['/number-series'] })
      let note = `Gate entry ${saved.number} saved.`
      if (isNew && pendingCopies.length) {
        let failed = 0
        for (const cid of pendingCopies) {
          try { await api(`/gate/copies/${cid}/attach/`, { method: 'POST', json: { entry: saved.id } }) } catch { failed += 1 }
        }
        const ok = pendingCopies.length - failed
        note += ok ? ` ${ok} ${ok === 1 ? 'photo' : 'photos'} attached.` : ''
        if (failed) note += ` ${failed} could not be attached: someone attached ${failed === 1 ? 'it' : 'them'} to another entry first. Open Copies to add others.`
        setPendingCopies([])
        void queryClient.invalidateQueries({ queryKey: ['/gate/copies'] })
      }
      if (isNew && scanFile) {
        const file = scanFile
        setScanFile(null)
        try {
          await uploadCopy(saved.id, file)
          note += ' The scanned challan is attached.'
        } catch {
          note += ' The scanned challan could not be attached: attach it again under Copies.'
        }
        void queryClient.invalidateQueries({ queryKey: ['/gate/copies'] })
      }
      setNotice(note)
      setEditing(false)
      if (isNew) navigate(`/gate/entries/${saved.id}`, { replace: true })
    },
  })
  const cancel = useMutation({
    mutationFn: (reason: string) => api<GateEntry>(`/gate/entries/${id}/cancel/`, { method: 'POST', json: { reason } }),
    onSuccess: () => {
      setCancelling(false)
      setNotice('Gate entry cancelled.')
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries'] })
    },
  })
  // A photo of the bill or challan taken on a phone, added to a saved entry's copies.
  const photo = useMutation({
    mutationFn: (picked: File) => uploadCopy(Number(id), picked),
    onSuccess: () => {
      setNotice('Photo attached to the entry.')
      void queryClient.invalidateQueries({ queryKey: ['/gate/copies'] })
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries', id] })
    },
  })
  if (!isNew && entry.isLoading) return <Loading />
  // Not found (another unit's entry, or deleted): say so instead of showing an empty form that could be saved.
  if (!isNew && entry.error) {
    return (
      <div>
        <PageHeader title="Gate entry" code="S3002" icon={RiDoorOpenLine}><ButtonLink icon={RiArrowLeftLine} to="/gate/entries">List</ButtonLink></PageHeader>
        <ErrorBanner error={entry.error} />
      </div>
    )
  }
  const err = save.error ?? cancel.error ?? photo.error
  const g = entry.data

  const savedLines = g?.lines ?? []
  const shownCols = {
    rate: savedLines.some((l) => Number(l.rate)),
    ass: savedLines.some((l) => Number(l.assessable_rate)),
    alt: savedLines.some((l) => Number(l.alt_qty)),
  }
  return (
    <div>
      <PageHeader
        title={isNew ? 'New gate inward entry' : `Gate entry ${g?.number}`}
        code="S3002"
        icon={RiDoorOpenLine}
        badge={!isNew ? <StatusBadge status={status} label={g?.status_display} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/gate/entries">List</ButtonLink>
        {!isNew && status === 'O' && !g?.receipt && can('gate.cancel_gateentry') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel entry</Button>}
        {g?.receipt && <ButtonLink icon={RiFileList3Line} to={`/gate/receipts/${g.receipt.id}`}>Material receipt (job work) {g.receipt.number}</ButtonLink>}
        {!isNew && g?.entry_type === 'JOB' && status === 'O' && !g.receipt && can('gate.add_jobworkreceipt') && (
          <ButtonLink tone="primary" icon={RiInboxArchiveLine} to={fromThisUnit(`/gate/receipts/new?gate_entry=${id}`)}>Make material receipt</ButtonLink>
        )}
        {!isNew && canEdit && !editing && <Button icon={RiEditLine} onClick={() => { setNotice(''); setEditing(true) }}>Edit</Button>}
        {!isNew && editing && <Button onClick={discard} disabled={save.isPending}>Discard changes</Button>}
        {editable && <Button tone="primary" icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {status === 'X' && <Notice tone="warning">Cancelled: {g?.cancel_reason}</Notice>}
      {isNew && editable && <ScanChallanBanner file={scanFile} onScan={() => setScanning(true)} onRemove={() => setScanFile(null)} />}
      {scanning && <ScanChallanDialog onClose={() => setScanning(false)} onUse={(f) => { setScanFile(f); setScanning(false) }} />}

      <div className="flex flex-col gap-6">
        {!isNew && g && <ProcessChain kind="gate_entry" id={g.id} />}
        {!isNew && !editable && g ? (
          <GateEntryView g={g} partyInfo={party.data} copiesButton={
            <div className="flex flex-wrap gap-2">
              {/* On a phone the camera comes first: the guard photographs the bill at the gate. */}
              {isPhone && status !== 'X' && can('gate.change_gateentry') && (
                <>
                  <Button size="xsmall" tone="primary" icon={RiCameraLine} onClick={() => cameraInput.current?.click()} disabled={photo.isPending}>
                    {photo.isPending ? 'Uploading…' : 'Take photo of bill'}
                  </Button>
                  <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) photo.mutate(f); e.target.value = '' }} />
                </>
              )}
              <Button size="xsmall" icon={RiAttachment2} onClick={() => setCopiesOpen(true)}>{copies.data?.length ? `Copies (${copies.data.length})` : 'Attach copy'}</Button>
            </div>
          } />
        ) : (<>
        <Card title="Entry details" icon={RiDoorOpenLine}
          actions={(isNew ? can('gate.change_gateentry') : true) && (
            <Button size="xsmall" icon={RiAttachment2} onClick={() => setCopiesOpen(true)} className="ml-auto">
              {isNew
                ? pendingCopies.length ? `Photos (${pendingCopies.length})` : 'Attach copy'
                : copies.data?.length ? `Copies (${copies.data.length})` : 'Attach copy'}
            </Button>
          )}>
          <fieldset disabled={!editable} className={`${!editable && !isNew ? 'read-view ' : ''}m-0 flex min-w-0 flex-col gap-5 border-0 p-0`}>
            <FormGrid>
              <Field label="Series" error={fieldError(err, 'series')}>
                <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
              </Field>
              <Field label="Entry no."><TextInput readOnly value={form.number || '(on saving)'} /></Field>
              <Field label="Date & time" error={fieldError(err, 'entry_at')}>
                <TextInput type="datetime-local" value={entryAt} onChange={setEntryAt} />
              </Field>
            </FormGrid>
            <div className="flex flex-col gap-2">
              <span className="text-label-sm text-text-strong-950">Entry type</span>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Entry type">
                {ENTRY_TYPES.map((t) => (
                  <RadioPill key={t.value} name="entry_type" checked={form.entry_type === t.value} onChange={() => set({ entry_type: t.value })}>
                    {t.label}
                  </RadioPill>
                ))}
              </div>
            </div>
            <FormGrid>
              <Field label="Party" error={fieldError(err, 'party')} wide>
                <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`}
                  onChange={(pid) => set({ party: pid ?? undefined, lines: [] })} aria-label="Party" />
              </Field>
              <Field label="Shipping at"><TextInput value={form.shipping_at} onChange={(v) => set({ shipping_at: v })} /></Field>
              <Field label="Consignee" hint="Only if the goods are for another party" error={fieldError(err, 'consignee')}>
                <Lookup<Party> endpoint="/masters/parties/" value={form.consignee ?? null} display={(p) => `${p.code} - ${p.name}`}
                  onChange={(pid) => set({ consignee: pid ?? null })} aria-label="Consignee" />
              </Field>
              <Field label="Bill no." error={fieldError(err, 'bill_no')}><TextInput value={form.bill_no} onChange={(v) => set({ bill_no: v })} /></Field>
              <Field label="Bill date"><TextInput type="date" value={form.bill_date} onChange={(v) => set({ bill_date: v || null })} /></Field>
              <Field label="Challan no." error={fieldError(err, 'challan_no')}><TextInput value={form.challan_no} onChange={(v) => set({ challan_no: v })} /></Field>
              <Field label="Challan date"><TextInput type="date" value={form.challan_date} onChange={(v) => set({ challan_date: v || null })} /></Field>
              {form.entry_type === 'SRT' && (
                <>
                  <Field label="Our original invoice no." error={fieldError(err, 'original_invoice')}><TextInput value={form.original_invoice_no} maxLength={50} onChange={(v) => set({ original_invoice_no: v })} /></Field>
                  <Field label="Original invoice date"><TextInput type="date" value={form.original_invoice_date} onChange={(v) => set({ original_invoice_date: v || null })} /></Field>
                </>
              )}
              <Field label="Invoice / challan value (₹)"><TextInput type="number" step="any" align="right" value={form.invoice_value} onChange={(v) => set({ invoice_value: v })} /></Field>
            </FormGrid>
            {party.data && <HintText>{party.data.gstin || party.data.registration_display} · {party.data.city}, {party.data.state_name}</HintText>}
          </fieldset>
        </Card>

        <Card title="Delivery" icon={RiTruckLine}>
          <fieldset disabled={!editable} className={`${!editable && !isNew ? 'read-view ' : ''}m-0 flex min-w-0 flex-col gap-5 border-0 p-0`}>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Delivery mode">
              {([['HAND', 'By hand'], ['TRANS', 'Transporter'], ['COUR', 'Courier']] as const).map(([v, l]) => (
                <RadioPill key={v} name="delivery_mode" checked={form.delivery_mode === v} onChange={() => set({ delivery_mode: v })}>
                  {l}
                </RadioPill>
              ))}
            </div>
            <FormGrid>
              {form.delivery_mode !== 'HAND' && (
                <>
                  <Field label={form.delivery_mode === 'COUR' ? 'Courier company' : 'Transporter'}><TextInput value={form.transporter_name} onChange={(v) => set({ transporter_name: v })} /></Field>
                  <Field label={form.delivery_mode === 'COUR' ? 'Docket no.' : 'LR no.'}><TextInput value={form.lr_no} onChange={(v) => set({ lr_no: v })} /></Field>
                  <Field label={form.delivery_mode === 'COUR' ? 'Docket date' : 'LR date'}><TextInput type="date" value={form.lr_date} onChange={(v) => set({ lr_date: v || null })} /></Field>
                </>
              )}
              {form.delivery_mode !== 'COUR' && <Field label="Vehicle no."><TextInput value={form.vehicle_no} maxLength={15} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>}
              {form.delivery_mode === 'TRANS' && (
                <>
                  <Field label="Driver licence no."><TextInput value={form.driver_licence_no} maxLength={50} onChange={(v) => set({ driver_licence_no: v.toUpperCase() })} /></Field>
                  <Field label="Vehicle insurance no."><TextInput value={form.vehicle_insurance_no} maxLength={50} onChange={(v) => set({ vehicle_insurance_no: v })} /></Field>
                </>
              )}
              <Field label="Delivery person"><TextInput value={form.delivery_person} onChange={(v) => set({ delivery_person: v })} /></Field>
              <Field label="Contact no."><TextInput value={form.contact_no} onChange={(v) => set({ contact_no: v })} /></Field>
              {form.no_eway_bill ? (
                <Field label="Why no e-way bill" error={fieldError(err, 'no_eway_bill_reason')}>
                  <TextInput value={form.no_eway_bill_reason} maxLength={100} placeholder="e.g. job work challan" onChange={(v) => set({ no_eway_bill_reason: v })} />
                </Field>
              ) : (
                <>
                  <Field label="E-way bill no." error={fieldError(err, 'eway_bill_no')}
                    hint={Number(form.invoice_value) >= EWAY_BILL_LIMIT && !form.is_service ? `Needed: invoice value is ₹${EWAY_BILL_LIMIT.toLocaleString('en-IN')} or more` : undefined}>
                    <TextInput value={form.eway_bill_no} maxLength={12} onChange={(v) => set({ eway_bill_no: v.replace(/\D/g, '') })} />
                  </Field>
                  <Field label="E-way bill date"><TextInput type="date" value={form.eway_bill_date} onChange={(v) => set({ eway_bill_date: v || null })} /></Field>
                </>
              )}
              {!form.is_service && <div className="flex items-end">
                <Checkbox label="No e-way bill" checked={Boolean(form.no_eway_bill)}
                  onChange={(v) => set(v ? { no_eway_bill: true, eway_bill_no: '', eway_bill_date: null } : { no_eway_bill: false, no_eway_bill_reason: '' })} />
              </div>}
              <Field label="No. of packets"><TextInput type="number" align="right" value={form.packets || ''} placeholder="0" onChange={(v) => set({ packets: Number(v) || 0 })} /></Field>
              <Field label="Package type">
                <Select value={form.package_type ?? ''} placeholder="—" options={PACKAGE_TYPES} onChange={(v) => set({ package_type: v })} />
              </Field>
              <div className="flex items-end">
                <Checkbox label="Service (no e-way bill needed)" checked={Boolean(form.is_service)}
                  onChange={(v) => set(v ? { is_service: true, no_eway_bill: false, no_eway_bill_reason: '' } : { is_service: false })} />
              </div>
              <div className="flex items-end"><Checkbox label="PDIR received" checked={Boolean(form.pdir_received)} onChange={(v) => set({ pdir_received: v })} /></div>
              <Field label="Remarks" wide><TextInput value={form.remarks} maxLength={300} onChange={(v) => set({ remarks: v })} /></Field>
            </FormGrid>
          </fieldset>
        </Card>

        </>)}

        <Card
          title="Items received"
          icon={RiInboxArchiveLine}
          description={editable ? (isPhone ? 'Tap each order line that arrived and enter the challan quantity.' : 'Tick the open order lines that arrived and enter the challan quantity.') : undefined}
          actions={isPhone ? undefined :
            <span className="text-paragraph-sm text-text-sub-600">
              Total item lines: <span className="font-medium tabular-nums text-text-strong-950">{form.lines.length}</span>
              {' · '}Total challan qty: <span className="font-medium tabular-nums text-text-strong-950">{qty(totalQty)}</span>
            </span>
          }
          bodyClassName="p-2"
        >
          {fieldError(err, 'lines') && <p className="px-3 pt-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {editable ? (
            <>
              {!form.party && (
                <div className="flex flex-col items-center gap-2 py-10 text-paragraph-sm text-text-sub-600">
                  <RiInboxArchiveLine className="size-8 text-text-disabled-300" />
                  Choose the party to see their open order lines.
                </div>
              )}
              {form.party && isPhone && (
                <PhoneGateLines pending={pending.data ?? []} loading={pending.isLoading} lines={form.lines} rowKey={rowKey} byOrderLine={byOrderLine}
                  freeLines={freeLines} unlisted={unlistedLines} open={sheet} setOpen={setSheet} toggleOrderLine={toggleOrderLine} setLine={setLine}
                  remove={(l) => set({ lines: form.lines.filter((x) => x !== l) })} totalQty={totalQty} uomOptions={uomOptions} />
              )}
              {form.party && !isPhone && (
                <Table dense>
                  <thead><tr><Th className="w-10" /><Th>PO / order no.</Th><Th>Date</Th><Th>Item code</Th><Th>Item name</Th><Th align="right">Balance on order</Th><Th align="right">Challan qty</Th><Th align="right">Rate</Th><Th align="right">Assessable rate</Th><Th align="right">Qty in 2nd unit</Th><Th>2nd unit</Th></tr></thead>
                  <tbody>
                    {(pending.data ?? []).map((row) => {
                      const line = byOrderLine.get(rowKey(row))
                      return (
                        <Tr key={rowKey(row)} selected={Boolean(line)} data-order-line={rowKey(row)}>
                          <Td><input type="checkbox" className="size-4 cursor-pointer accent-primary-base" aria-label={`Select ${row.item_code}`} checked={Boolean(line)} onChange={(e) => toggleOrderLine(row, e.target.checked)} /></Td>
                          <Td>{row.customer_po_no || row.order_number}</Td>
                          <Td muted className="whitespace-nowrap">{date(row.order_date)}</Td>
                          <Td strong>{row.item_code}</Td>
                          <Td>{row.item_name}</Td>
                          <Td align="right" className="tabular-nums">{row.open_ended ? <span className="text-text-sub-600">Open order</span> : qty(row.balance_qty)}</Td>
                          <Td align="right">
                            <TextInput aria-label={`Challan quantity for ${row.item_code}`} size="xsmall" align="right" className="ml-auto w-28" type="number" step="any"
                              disabled={!line} value={line?.challan_qty ?? ''} onChange={(v) => setLineQty((l) => lineKey(l) === rowKey(row), v)} />
                          </Td>
                          {lineExtras(line, row.item_code, (l) => lineKey(l) === rowKey(row))}
                        </Tr>
                      )
                    })}
                    {pending.data?.length === 0 && <EmptyRow colSpan={11} icon={RiFileList3Line}>{isPurchase ? 'No authorised purchase-order lines with a balance for this party.' : 'No open order lines for this party.'} Add items below.</EmptyRow>}
                    {unlistedLines.map((l) => (
                      <Tr key={`unlisted-${lineKey(l)}`} selected>
                        <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove ${l.item_code}`} onClick={() => set({ lines: form.lines.filter((x) => x !== l) })} /></Td>
                        <Td>{l.order_number}</Td>
                        <Td colSpan={4} className="text-paragraph-xs text-error-base">{l.item_code} · this order line is no longer in the open list for this date (date changed, order closed or used up): remove it, or change the date back.</Td>
                        <Td align="right" className="tabular-nums">{qty(l.challan_qty || '0')}</Td><Td colSpan={4} />
                      </Tr>
                    ))}
                    {freeLines.map((l) => (
                      <Tr key={`free-${l.item}`} selected data-free-item={l.item}>
                        <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove ${l.item_code}`} onClick={() => set({ lines: form.lines.filter((x) => x !== l) })} /></Td>
                        <Td muted>Not on an order</Td><Td />
                        <Td strong>{l.item_code}</Td><Td>{l.item_name}</Td><Td />
                        <Td align="right">
                          <TextInput aria-label={`Challan quantity for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-28" type="number" step="any"
                            value={l.challan_qty} onChange={(v) => setLineQty((x) => x === l, v)} />
                        </Td>
                        {lineExtras(l, l.item_code ?? '', (x) => x === l)}
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {form.party && (
                <div className="flex flex-wrap items-center gap-3 border-t border-stroke-soft-200 px-3 pb-2 pt-4">
                  <span className="text-label-sm text-text-sub-600">{isPhone ? 'Item not in the list? Find it here:' : 'Search item (not on an order):'}</span>
                  <div className="w-full max-w-[420px] sm:w-[420px]">
                    <Lookup<Item> endpoint="/masters/items/" params={{ is_active: 'true' }} value={itemSearch} display={(r) => `${r.code} - ${r.name}`} aria-label="Search item"
                      onChange={(iid, rec) => {
                        setItemSearch(null)
                        if (iid && rec) pickSearchedItem(rec)
                      }} />
                  </div>
                  <Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => setNewItemOpen(true)}>Add new item</Button>
                  {autoTicked && byOrderLine.has(autoTicked.key) && (
                    <span className="flex basis-full flex-wrap items-center gap-2 text-paragraph-sm text-text-sub-600">
                      {autoTicked.item.code} is on one open order, {autoTicked.order}: ticked there. Enter its challan quantity above.
                      <Button size="xsmall" tone="neutral" onClick={() => {
                        setForm((f) => ({ ...f, lines: f.lines.filter((l) => lineKey(l) !== autoTicked.key) }))
                        addFreeItem(autoTicked.item)
                        setAutoTicked(null)
                      }}>Not on an order</Button>
                    </span>
                  )}
                </div>
              )}
            </>
          ) : isPhone ? (
            <Cards items={g?.lines ?? []} getKey={(l) => l.id ?? l.item ?? 0}
              render={(l) => (
                <span className="flex min-w-0 flex-col gap-0.5 text-left">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                    <span className="shrink-0 text-label-md tabular-nums">{qty(l.challan_qty)} {l.uom}</span>
                  </span>
                  <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                  <span className="text-paragraph-sm text-text-sub-600">
                    {l.order_number || 'Not on an order'} · received {qty(l.received_qty)}{Number(l.rate) ? ` · ₹${money(l.rate ?? '0')}` : ''}
                  </span>
                </span>
              )} />
          ) : (
            <Table dense>
              <thead><tr><Th>#</Th><Th>PO / order no.</Th><Th>Item code</Th><Th>Item name</Th><Th>Unit</Th><Th align="right">Challan qty</Th><Th align="right">Received</Th>
                {/* Rate, assessable rate and the second unit are filled only on some purchase entries: shown only when this entry has them. */}
                {shownCols.rate && <Th align="right">Rate</Th>}{shownCols.ass && <Th align="right">Assessable rate</Th>}{shownCols.alt && <Th align="right">Qty in 2nd unit</Th>}</tr></thead>
              <tbody>
                {(g?.lines ?? []).map((l) => (
                  <Tr key={l.id}><Td muted>{l.line_no}</Td><Td>{l.order_number}</Td><Td strong>{l.item_code}</Td><Td>{l.item_name}</Td><Td muted>{l.uom}</Td>
                    <Td align="right" className="tabular-nums">{qty(l.challan_qty)}</Td><Td align="right" className="tabular-nums">{qty(l.received_qty)}</Td>
                    {shownCols.rate && <Td align="right" className="tabular-nums">{Number(l.rate) ? money(l.rate ?? '0') : '—'}</Td>}
                    {shownCols.ass && <Td align="right" className="tabular-nums">{Number(l.assessable_rate) ? money(l.assessable_rate ?? '0') : '—'}</Td>}
                    {shownCols.alt && <Td align="right" className="tabular-nums">{Number(l.alt_qty) ? `${qty(l.alt_qty ?? '0')} ${(uoms.data ?? []).find((u) => u.id === l.alt_uom)?.code ?? ''}` : '—'}</Td>}</Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

      </div>
      {copiesOpen && isNew && (
        <CopiesDialog canEdit pending={pendingCopies} onPending={setPendingCopies} onClose={() => setCopiesOpen(false)} />
      )}
      {copiesOpen && g && (
        <CopiesDialog entry={g.id} entryNumber={g.number} legacy={g.has_legacy_bill_copy} canEdit={status !== 'X' && can('gate.change_gateentry')} onClose={() => setCopiesOpen(false)} />
      )}
      {newItemOpen && (
        <NewItemDialog onClose={() => setNewItemOpen(false)}
          onCreated={(item) => {
            setNewItemOpen(false)
            addFreeItem(item)
            setNotice(`${item.code} - ${item.name} added to the lines. Enter its challan quantity.`)
          }} />
      )}
      {orderMatch && (
        <Modal wide icon={RiFileList3Line} title={`${orderMatch.item.code} is on an open order`}
          description="Tick the order line this material came against, so the gate entry stays linked to the order."
          onClose={() => setOrderMatch(null)}
          footer={<>
            <Button tone="neutral" onClick={() => setOrderMatch(null)}>Cancel</Button>
            <Button tone="soft" onClick={() => { addFreeItem(orderMatch.item); setOrderMatch(null) }}>Not on an order</Button>
          </>}>
          <Table dense>
            <thead><tr><Th>{isPurchase ? 'PO no.' : 'Customer PO no.'}</Th><Th>Our order no.</Th><Th>Date</Th><Th align="right">Balance on order</Th><Th align="right">Rate</Th><Th /></tr></thead>
            <tbody>
              {orderMatch.rows.map((r) => (
                <Tr key={rowKey(r)}>
                  <Td strong>{r.customer_po_no || r.order_number}</Td>
                  <Td muted>{r.order_number}</Td>
                  <Td muted className="whitespace-nowrap">{date(r.order_date)}</Td>
                  <Td align="right" className="tabular-nums">{r.open_ended ? <span className="text-text-sub-600">Open order</span> : qty(r.balance_qty)}</Td>
                  <Td align="right" className="tabular-nums">{money(r.rate)}</Td>
                  <Td align="right"><Button size="xsmall" onClick={() => {
                    toggleOrderLine(r, true)
                    setOrderMatch(null)
                    setNotice(`${orderMatch.item.code} ticked on order ${r.customer_po_no || r.order_number}. Enter its challan quantity.`)
                  }}>Use this order line</Button></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Modal>
      )}
      {cancelling && <ReasonDialog title="Cancel this gate entry?" busy={cancel.isPending} onClose={() => setCancelling(false)} onSubmit={(r) => cancel.mutate(r)} />}
    </div>
  )
}

/* ---------------------------------------------------------------- a saved entry, to read */

/** A labelled value; left out when there is nothing to show. */
function Fact({ label, children, mono, wide }: { label: string; children: ReactNode; mono?: boolean; wide?: boolean }) {
  if (children === null || children === undefined || children === '' || children === false) return null
  return (
    <div className={wide ? 'min-w-0 sm:col-span-2' : 'min-w-0'}>
      <dt className="text-paragraph-xs text-text-sub-600">{label}</dt>
      <dd className={`mt-0.5 break-words text-paragraph-sm font-medium text-text-strong-950 ${mono ? 'tabular-nums' : ''}`}>{children}</dd>
    </div>
  )
}

function Flag({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'warning' | 'success' }) {
  const c = tone === 'warning' ? 'bg-warning-lighter text-warning-dark' : tone === 'success' ? 'bg-success-lighter text-success-dark' : 'bg-bg-weak-50 text-text-sub-600'
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-paragraph-xs font-medium ${c}`}>{children}</span>
}

const MODE_LABEL = { HAND: 'By hand', TRANS: 'Transporter', COUR: 'Courier' } as const
const rupees = (v: string | number | null | undefined) =>
  `₹${Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function GateEntryView({ g, partyInfo, copiesButton }: { g: GateEntry; partyInfo?: Party; copiesButton: ReactNode }) {
  const consignee = useQuery({
    queryKey: ['/masters/parties/', 'one', g.consignee],
    queryFn: () => api<Party>(`/masters/parties/${g.consignee}/`),
    enabled: Boolean(g.consignee),
  })
  const pack = PACKAGE_TYPES.find((p) => p.value === g.package_type)?.label
  const card = 'app-card rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200'
  const grid = 'grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2'
  return (
    <>
      {/* Summary: who, what, when, how much */}
      <section className={`${card} p-5`}>
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <div className="min-w-0 flex-1 basis-80">
            <div className="text-paragraph-xs text-text-sub-600">From</div>
            <div className="mt-0.5 text-title-h6 font-semibold text-text-strong-950">{g.party_name}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-paragraph-xs text-text-sub-600">
              <span className="font-mono">{g.party_code}</span>
              {partyInfo && <span>{partyInfo.gstin || partyInfo.registration_display}</span>}
              {partyInfo && <span>{partyInfo.city}, {partyInfo.state_name}</span>}
            </div>
            {consignee.data && <div className="mt-2 text-paragraph-xs text-text-sub-600">For <b className="font-medium text-text-strong-950">{consignee.data.name}</b></div>}
            <div className="mt-3">{copiesButton}</div>
          </div>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
            <Fact label="Type">{g.entry_type_display}</Fact>
            <Fact label="Arrived">{dateTime(g.entry_at)}</Fact>
            <Fact label="Value" mono>{rupees(g.invoice_value)}</Fact>
            <Fact label="Items" mono>{g.lines.length} {g.lines.length === 1 ? 'line' : 'lines'} · {qty(g.total_challan_qty)}</Fact>
          </dl>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* The papers that came with the load */}
        <section className={card}>
          <header className="flex items-center gap-2 border-b border-stroke-soft-200 px-5 py-3">
            <RiFileList3Line className="size-[18px] text-text-sub-600" /><h3 className="text-label-md text-text-strong-950">Papers</h3>
          </header>
          <dl className={`${grid} p-5`}>
            <Fact label="Challan no.">{g.challan_no}</Fact>
            <Fact label="Challan date">{g.challan_date ? date(g.challan_date) : ''}</Fact>
            <Fact label="Bill no.">{g.bill_no}</Fact>
            <Fact label="Bill date">{g.bill_date ? date(g.bill_date) : ''}</Fact>
            <Fact label="Original invoice">{g.original_invoice_no ? `${g.original_invoice_no}${g.original_invoice_date ? ` · ${date(g.original_invoice_date)}` : ''}` : ''}</Fact>
            <Fact label="E-way bill">{g.eway_bill_no ? `${g.eway_bill_no}${g.eway_bill_date ? ` · ${date(g.eway_bill_date)}` : ''}` : ''}</Fact>
            <Fact label="Shipping at">{g.shipping_at}</Fact>
            <Fact label="Entry">{g.number} <span className="font-normal text-text-sub-600">· series {g.series_code}</span></Fact>
          </dl>
          {(g.no_eway_bill || g.is_service || g.pdir_received) && (
            <div className="flex flex-wrap gap-2 px-5 pb-5">
              {g.no_eway_bill && <Flag tone="warning">No e-way bill{g.no_eway_bill_reason ? `: ${g.no_eway_bill_reason}` : ''}</Flag>}
              {g.is_service && <Flag>Service, no e-way bill needed</Flag>}
              {g.pdir_received && <Flag tone="success">PDIR received</Flag>}
            </div>
          )}
        </section>

        {/* How it came */}
        <section className={card}>
          <header className="flex items-center gap-2 border-b border-stroke-soft-200 px-5 py-3">
            <RiTruckLine className="size-[18px] text-text-sub-600" /><h3 className="text-label-md text-text-strong-950">Delivery</h3>
            <span className="ml-auto"><Flag>{MODE_LABEL[g.delivery_mode]}</Flag></span>
          </header>
          <dl className={`${grid} p-5`}>
            <Fact label={g.delivery_mode === 'COUR' ? 'Courier company' : 'Transporter'}>{g.transporter_name}</Fact>
            <Fact label={g.delivery_mode === 'COUR' ? 'Docket no.' : 'LR no.'}>{g.lr_no ? `${g.lr_no}${g.lr_date ? ` · ${date(g.lr_date)}` : ''}` : ''}</Fact>
            <Fact label="Vehicle no.">{g.vehicle_no}</Fact>
            <Fact label="Delivery person">{g.delivery_person}</Fact>
            <Fact label="Contact no.">{g.contact_no && g.contact_no !== '0' ? g.contact_no : ''}</Fact>
            <Fact label="Driver licence">{g.driver_licence_no}</Fact>
            <Fact label="Vehicle insurance">{g.vehicle_insurance_no}</Fact>
            <Fact label="Packing">{g.packets ? `${g.packets} ${pack ? pack.toLowerCase() : 'packets'}` : pack}</Fact>
            <Fact label="Remarks" wide>{g.remarks}</Fact>
          </dl>
        </section>
      </div>
    </>
  )
}

/** Adds a photo or file to a saved gate entry's copies (photos are shrunk first). */
async function uploadCopy(entryId: number, picked: File) {
  const file = await shrinkPhoto(picked)
  const data = new FormData()
  data.append('files', file)
  data.append('entry', String(entryId))
  const res = await fetch(apiUrl('/gate/copies/'), { method: 'POST', body: data, headers: authHeaders(undefined, '/gate/copies/', 'POST') })
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => res.statusText))
  const result = (await res.json()) as { added: unknown[]; refused: { name: string; reason: string }[] }
  if (!result.added.length) throw new ApiError(400, { detail: result.refused[0]?.reason ?? 'The file was not accepted.' })
}

/** Items received on a phone: the party's open order lines as cards (tap one to say it arrived and how many),
 *  then items not on an order. A sheet takes the challan quantity, rate and second unit. */
function PhoneGateLines({ pending, loading, lines, rowKey, byOrderLine, freeLines, unlisted, open, setOpen, toggleOrderLine, setLine, remove, totalQty, uomOptions }: {
  pending: PendingOrderLine[]; loading: boolean; lines: GateEntryLine[]; rowKey: (r: PendingOrderLine) => string
  byOrderLine: Map<string, GateEntryLine>; freeLines: GateEntryLine[]; unlisted: GateEntryLine[]
  open: { key?: string; item?: number } | null; setOpen: (v: { key?: string; item?: number } | null) => void
  toggleOrderLine: (row: PendingOrderLine, on: boolean) => void; setLine: (match: (l: GateEntryLine) => boolean, patch: Partial<GateEntryLine>) => void
  remove: (l: GateEntryLine) => void; totalQty: number; uomOptions: { value: string; label: string }[]
}) {
  const row = open?.key ? pending.find((r) => rowKey(r) === open.key) : undefined
  const free = open?.item != null ? freeLines.find((l) => l.item === open.item) : undefined
  const line = row ? byOrderLine.get(rowKey(row)) : free
  const match = (l: GateEntryLine) => l === line
  const num = (key: 'challan_qty' | 'rate' | 'assessable_rate' | 'alt_qty', label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" placeholder="0" autoFocus={key === 'challan_qty'}
        value={line?.[key] ?? ''} onChange={(v) => setLine(match, { [key]: v })} />
    </Field>
  )
  return (
    <div className="px-1 pt-1">
      {pending.length > 0 && <p className="mb-2 px-1 text-paragraph-sm text-text-sub-600">Tap each order line that arrived.</p>}
      <Cards items={pending} getKey={rowKey} marked={(r) => byOrderLine.has(rowKey(r))}
        empty={loading ? 'Loading…' : 'No open order lines for this party. Find the items below.'}
        onOpen={(r) => { if (!byOrderLine.has(rowKey(r))) toggleOrderLine(r, true); setOpen({ key: rowKey(r) }) }}
        render={(r) => {
          const l = byOrderLine.get(rowKey(r))
          return (
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                {l && <span className="shrink-0 text-label-md tabular-nums text-primary-base">{l.challan_qty ? `Arrived ${qty(l.challan_qty)}` : 'Arrived'}</span>}
              </span>
              <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}</span>
              <span className="text-paragraph-sm text-text-sub-600">{r.customer_po_no || r.order_number} · {date(r.order_date)} · balance {r.open_ended ? 'open' : qty(r.balance_qty)}</span>
            </span>
          )
        }} />
      {unlisted.length > 0 && (
        <div className="mt-3 flex flex-col gap-2">
          {unlisted.map((l, i) => (
            <div key={i} className="flex items-start gap-3 rounded-xl bg-error-lighter px-3 py-2.5 text-paragraph-sm text-error-base">
              <span className="min-w-0 flex-1">{l.item_code} ({l.order_number}) is no longer in the open order list for this date. Remove it, or change the date back.</span>
              <IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove ${l.item_code}`} onClick={() => remove(l)} />
            </div>
          ))}
        </div>
      )}
      {freeLines.length > 0 && (
        <>
          <p className="mb-2 mt-4 px-1 text-label-sm text-text-sub-600">Not on an order</p>
          <Cards items={freeLines} getKey={(l) => l.item ?? 0} marked={() => true} onOpen={(l) => setOpen({ item: l.item ?? undefined })}
            render={(l) => <ListCard title={l.item_code} right={l.challan_qty ? qty(l.challan_qty) : 'Add quantity'} subtitle={l.item_name} />} />
        </>
      )}
      {lines.length > 0 && (
        <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950">
          <span>{lines.length} item{lines.length === 1 ? '' : 's'} arrived</span><span className="tabular-nums">{qty(totalQty)}</span>
        </p>
      )}
      <Sheet open={Boolean(line)} onClose={() => setOpen(null)} icon={RiInboxArchiveLine} title={line?.item_code ?? ''}
        footer={line && (
          <>
            <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { if (row) toggleOrderLine(row, false); else remove(line); setOpen(null) }}>
              {row ? 'Did not arrive' : 'Remove'}
            </Button>
            <Button tone="primary" onClick={() => setOpen(null)}>Done</Button>
          </>
        )}>
        {line && (
          <div className="flex flex-col gap-4 pb-2">
            <p className="m-0 text-paragraph-md text-text-sub-600">{line.item_name}{row ? <><br />{row.customer_po_no || row.order_number} · {date(row.order_date)}</> : <><br />Not on an order</>}</p>
            {row && (
              <div className="rounded-2xl bg-bg-white-0 px-4 pb-4 pt-3 ring-1 ring-inset ring-stroke-soft-200">
                <CardFigures items={[['Balance on order', row.open_ended ? 'Open' : qty(row.balance_qty)], ['Order rate', `₹${money(row.rate)}`]]} />
              </div>
            )}
            {num('challan_qty', 'Challan quantity', "As written on the party's challan")}
            <div className="grid grid-cols-2 gap-3">
              {num('rate', 'Rate (₹)')}
              {num('assessable_rate', 'Assessable rate')}
              {num('alt_qty', 'Qty in 2nd unit')}
              <Field label="2nd unit">
                <Select placeholder="—" options={uomOptions} value={line.alt_uom ? String(line.alt_uom) : ''} onChange={(v) => setLine(match, { alt_uom: v ? Number(v) : null })} />
              </Field>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  )
}
