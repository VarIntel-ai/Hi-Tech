import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine, RiArrowLeftLine, RiAttachment2, RiCameraLine, RiCloseCircleLine, RiDeleteBinLine, RiDoorOpenLine, RiEyeLine,
  RiFileList3Line, RiInboxArchiveLine, RiSaveLine, RiSearchLine, RiTruckLine, RiUploadCloud2Line,
} from '@remixicon/react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, authHeaders, openFile, qs, ApiError, type Page } from '../../api/client'
import { apiUrl } from '../../platform/server'
import { shrinkPhoto } from '../../platform/photo'
import { useIsPhone } from '../../platform/screen'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Sheet } from '../../components/Sheet'
import { ScanChallanBanner, ScanChallanDialog } from './ScanChallan'
import type { GateEntry, GateEntryLine, GateEntryType, Item, NumberSeries, Party, PendingOrderLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { Lookup } from '../../components/Lookup'
import {
  Button, ButtonLink, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FilterBar, FormGrid, HintText, IconButton, InlineField,
  Loading, Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, Th, TextInput, Tr, useDebounced, useParamState,
} from '../../components/ui'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'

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

export function GateEntryList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // From the dashboard's "loads waiting at the gate": open job work and purchase entries no receipt was made from yet.
  const [waiting, setWaiting] = useParamState('waiting')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status || waiting ? '' : firstOfMonth())
  const [to, setTo] = useState(status || waiting ? '' : today())
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<GateEntry>('/gate/entries/', { search: debounced, status, waiting, date_from: from, date_to: to }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/gate/entries', debounced, status, waiting, from, to],
    queryFn: () => api<Page<GateEntry>>(`/gate/entries/${qs({ search: debounced, status, waiting, date_from: from, date_to: to })}`),
    placeholderData: keepPreviousData,
  })
  return (
    <div>
      <PageHeader title="Gate inward register" code="S3002" icon={RiDoorOpenLine} description="Material arriving at the gate against challans and bills.">
        {can('gate.add_gateentry') && <ButtonLink tone="primary" icon={RiAddLine} to="/gate/entries/new">New gate entry</ButtonLink>}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {waiting && (
        <Notice>
          Loads waiting at the gate: no receipt made yet.{' '}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => setWaiting('')}>Show all entries</button>
        </Notice>
      )}
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" placeholder="Entry no., party, challan, vehicle" aria-label="Search" value={search} onChange={setSearch} />
            <div className="grid grid-cols-2 gap-2">
              <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={setFrom} /></InlineField>
              <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={setTo} /></InlineField>
            </div>
            <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={setStatus}
              options={[{ value: 'O', label: 'Awaiting receipt' }, { value: 'R', label: 'Received' }, { value: 'X', label: 'Cancelled' }]} />
          </div>
          <CardList list={cards} noun="gate entries" getKey={(g) => g.id} empty="No gate entries for these dates." onOpen={(g) => navigate(`/gate/entries/${g.id}`)}
            render={(g) => (
              <ListCard title={g.number} right={`${g.lines.length} item${g.lines.length === 1 ? '' : 's'}`}
                subtitle={`${g.party_name}${g.challan_no ? ` · challan ${g.challan_no}` : ''}`}
                meta={`${dateTime(g.entry_at)} · ${g.entry_type_display}`} status={<StatusBadge status={g.status} label={g.status_display} />} />
            )} />
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-80" placeholder="Entry no., party, challan, bill, vehicle, e-way bill" aria-label="Search" value={search} onChange={setSearch} />
          <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={setFrom} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-40" value={to} onChange={setTo} /></InlineField>
          <Select aria-label="Status" className="w-44" value={status} placeholder="All" onChange={setStatus}
            options={[{ value: 'O', label: 'Awaiting receipt' }, { value: 'R', label: 'Received' }, { value: 'X', label: 'Cancelled' }]} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>Entry no.</Th><Th>Date & time</Th><Th>Type</Th><Th>Party</Th><Th>Challan</Th><Th>Bill</Th><Th align="right">Lines</Th><Th align="right">Challan qty</Th><Th>Status</Th><Th>Receipt</Th></tr></thead>
            <tbody>
              {(list.data?.results ?? []).map((g) => (
                <Tr key={g.id} onClick={() => navigate(`/gate/entries/${g.id}`)}>
                  <Td strong>{g.number}</Td>
                  <Td className="whitespace-nowrap" muted>{dateTime(g.entry_at)}</Td>
                  <Td>{g.entry_type_display}</Td>
                  <Td>{g.party_name}</Td>
                  <Td>{g.challan_no} {g.challan_date && <span className="text-paragraph-xs text-text-sub-600">{date(g.challan_date)}</span>}</Td>
                  <Td>{g.bill_no}</Td>
                  <Td align="right" className="tabular-nums">{g.lines.length}</Td>
                  <Td align="right" className="tabular-nums">{qty(g.total_challan_qty)}</Td>
                  <Td><StatusBadge status={g.status} label={g.status_display} /></Td>
                  <Td>{g.receipt ? g.receipt.number : <span className="text-text-soft-400">—</span>}</Td>
                </Tr>
              ))}
              {list.data?.results.length === 0 && <EmptyRow colSpan={10} icon={RiDoorOpenLine}>No gate entries in this period.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      )}
    </div>
  )
}

type Form = Omit<Partial<GateEntry>, 'lines'> & { lines: GateEntryLine[] }

const blank = (): Form => ({
  entry_at: new Date().toISOString(), entry_type: 'JOB', delivery_mode: 'HAND', invoice_value: '0', packets: 0,
  pdir_received: false, package_type: '', lines: [], shipping_at: '', bill_no: '', challan_no: '', transporter_name: '',
  vehicle_no: '', lr_no: '', delivery_person: '', contact_no: '', eway_bill_no: '', remarks: '',
  bill_date: today(), challan_date: null, eway_bill_date: null,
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
  const fileInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const isPhone = useIsPhone()
  // The line open in the phone sheet: an order line (by its id) or an item not on an order (by item id).
  const [sheet, setSheet] = useState<{ orderLine?: number; item?: number } | null>(null)
  // "Scan challan" on a new entry: the picked challan is attached as the bill copy once the entry is saved.
  const [scanning, setScanning] = useState(false)
  const [scanFile, setScanFile] = useState<File | null>(null)

  const entry = useQuery({ queryKey: ['/gate/entries', id], queryFn: () => api<GateEntry>(`/gate/entries/${id}/`), enabled: !isNew })
  const series = useQuery({ queryKey: ['/number-series', 'GE'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=GE&is_active=true') })
  const party = useQuery({
    queryKey: ['/masters/parties/', 'one', form.party],
    queryFn: () => api<Party>(`/masters/parties/${form.party}/`),
    enabled: Boolean(form.party),
  })
  const status = entry.data?.status ?? 'O'
  const editable = status === 'O' && !entry.data?.receipt && (isNew ? can('gate.add_gateentry') : can('gate.change_gateentry'))
  const pending = useQuery({
    queryKey: ['pending-lines', form.party],
    queryFn: () => api<PendingOrderLine[]>(`/sales/orders/pending-lines/?party=${form.party}`),
    enabled: Boolean(form.party) && editable,
  })

  useEffect(() => {
    if (entry.data) {
      setForm({ ...entry.data })
      setEntryAt(toLocalInput(entry.data.entry_at))
    }
  }, [entry.data])
  useEffect(() => {
    if (isNew && series.data && !form.series) setForm((f) => ({ ...f, series: series.data.find((s) => s.is_default)?.id ?? series.data[0]?.id }))
  }, [isNew, series.data, form.series])

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const byOrderLine = useMemo(() => new Map(form.lines.filter((l) => l.order_line).map((l) => [l.order_line!, l])), [form.lines])
  const freeLines = form.lines.filter((l) => !l.order_line)
  const totalQty = form.lines.reduce((s, l) => s + Number(l.challan_qty || 0), 0)

  function toggleOrderLine(row: PendingOrderLine, on: boolean) {
    if (on) {
      set({ lines: [...form.lines, { item: row.item, item_code: row.item_code, item_name: row.item_name, order_line: row.order_line, order_number: row.customer_po_no || row.order_number, challan_qty: '' }] })
    } else {
      set({ lines: form.lines.filter((l) => l.order_line !== row.order_line) })
    }
  }
  function setLineQty(match: (l: GateEntryLine) => boolean, value: string) {
    set({ lines: form.lines.map((l) => (match(l) ? { ...l, challan_qty: value } : l)) })
  }

  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        entry_at: entryAt,
        lines: form.lines.map(({ item, order_line, challan_qty, remarks }) => ({ item, order_line, challan_qty: challan_qty || '0', remarks: remarks ?? '' })),
      }
      return isNew ? api<GateEntry>('/gate/entries/', { method: 'POST', json: body }) : api<GateEntry>(`/gate/entries/${id}/`, { method: 'PUT', json: body })
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(['/gate/entries', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries'] })
      void queryClient.invalidateQueries({ queryKey: ['/number-series'] })
      setNotice(`Gate entry ${saved.number} saved.`)
      if (isNew && scanFile) {
        const file = scanFile
        setScanFile(null)
        uploadBillCopy(saved.id, file).then(
          () => { setNotice(`Gate entry ${saved.number} saved with the scanned challan.`); void queryClient.invalidateQueries({ queryKey: ['/gate/entries', String(saved.id)] }) },
          () => setNotice(`Gate entry ${saved.number} saved, but the scanned challan could not be attached. Attach it again under Bill copy.`),
        )
      }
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
  const upload = useMutation({
    mutationFn: (picked: File) => uploadBillCopy(Number(id), picked),
    onSuccess: () => {
      setNotice('Bill copy attached.')
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries', id] })
    },
  })

  if (!isNew && entry.isLoading) return <Loading />
  // Not found (another company's entry, or deleted): say so instead of showing an empty form that could be saved.
  if (!isNew && entry.error) {
    return (
      <div>
        <PageHeader title="Gate entry" code="S3002" icon={RiDoorOpenLine}><ButtonLink icon={RiArrowLeftLine} to="/gate/entries">List</ButtonLink></PageHeader>
        <ErrorBanner error={entry.error} />
      </div>
    )
  }
  const err = save.error ?? cancel.error ?? upload.error
  const g = entry.data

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
        {g?.receipt && <ButtonLink icon={RiFileList3Line} to={`/gate/receipts/${g.receipt.id}`}>Receipt {g.receipt.number}</ButtonLink>}
        {!isNew && g?.entry_type === 'JOB' && status === 'O' && !g.receipt && can('gate.add_jobworkreceipt') && (
          <ButtonLink tone="primary" icon={RiInboxArchiveLine} to={`/gate/receipts/new?gate_entry=${id}`}>Make material receipt</ButtonLink>
        )}
        {editable && <Button tone="primary" icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {status === 'X' && <Notice tone="warning">Cancelled: {g?.cancel_reason}</Notice>}
      {isNew && editable && <ScanChallanBanner file={scanFile} onScan={() => setScanning(true)} onRemove={() => setScanFile(null)} />}
      {scanning && <ScanChallanDialog onClose={() => setScanning(false)} onUse={(f) => { setScanFile(f); setScanning(false) }} />}

      <div className="flex flex-col gap-6">
        <Card title="Entry details" icon={RiDoorOpenLine}>
          <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
            <FormGrid>
              <Field label="Series" error={fieldError(err, 'series')}>
                <Select value={form.series ?? ''} disabled={!isNew} onChange={(v) => set({ series: Number(v) })}
                  options={(series.data ?? []).map((s) => ({ value: s.id, label: isNew ? `${s.code} | ${s.name} — next ${s.preview}` : `${s.code} | ${s.name}` }))} />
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
              <Field label="Bill no."><TextInput value={form.bill_no} onChange={(v) => set({ bill_no: v })} /></Field>
              <Field label="Bill date"><TextInput type="date" value={form.bill_date} onChange={(v) => set({ bill_date: v || null })} /></Field>
              <Field label="Challan no." error={fieldError(err, 'challan_no')}><TextInput value={form.challan_no} onChange={(v) => set({ challan_no: v })} /></Field>
              <Field label="Challan date"><TextInput type="date" value={form.challan_date} onChange={(v) => set({ challan_date: v || null })} /></Field>
              <Field label="Invoice / challan value (₹)"><TextInput type="number" step="any" align="right" value={form.invoice_value} onChange={(v) => set({ invoice_value: v })} /></Field>
            </FormGrid>
            {party.data && <HintText>{party.data.gstin || party.data.registration_display} · {party.data.city}, {party.data.state_name}</HintText>}
          </fieldset>
        </Card>

        <Card title="Delivery" icon={RiTruckLine}>
          <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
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
                </>
              )}
              {form.delivery_mode !== 'COUR' && <Field label="Vehicle no."><TextInput value={form.vehicle_no} maxLength={15} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>}
              <Field label="Delivery person"><TextInput value={form.delivery_person} onChange={(v) => set({ delivery_person: v })} /></Field>
              <Field label="Contact no."><TextInput value={form.contact_no} onChange={(v) => set({ contact_no: v })} /></Field>
              <Field label="E-way bill no." error={fieldError(err, 'eway_bill_no')}><TextInput value={form.eway_bill_no} maxLength={12} onChange={(v) => set({ eway_bill_no: v.replace(/\D/g, '') })} /></Field>
              <Field label="E-way bill date"><TextInput type="date" value={form.eway_bill_date} onChange={(v) => set({ eway_bill_date: v || null })} /></Field>
              <Field label="No. of packets"><TextInput type="number" align="right" value={form.packets || ''} placeholder="0" onChange={(v) => set({ packets: Number(v) || 0 })} /></Field>
              <Field label="Package type">
                <Select value={form.package_type ?? ''} placeholder="—" options={PACKAGE_TYPES} onChange={(v) => set({ package_type: v })} />
              </Field>
              <div className="flex items-end"><Checkbox label="PDIR received" checked={Boolean(form.pdir_received)} onChange={(v) => set({ pdir_received: v })} /></div>
              <Field label="Remarks" wide><TextInput value={form.remarks} maxLength={300} onChange={(v) => set({ remarks: v })} /></Field>
            </FormGrid>
          </fieldset>
        </Card>

        <Card
          title="Items received"
          icon={RiInboxArchiveLine}
          description={editable ? 'Tick the open order lines that arrived and enter the challan quantity.' : undefined}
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
                <PhoneGateLines pending={pending.data ?? []} loading={pending.isLoading} lines={form.lines} byOrderLine={byOrderLine} freeLines={freeLines}
                  open={sheet} setOpen={setSheet} toggleOrderLine={toggleOrderLine} setLineQty={setLineQty}
                  removeFree={(item) => set({ lines: form.lines.filter((x) => x.order_line || x.item !== item) })} totalQty={totalQty} />
              )}
              {form.party && !isPhone && (
                <Table dense>
                  <thead><tr><Th className="w-10" /><Th>PO / order no.</Th><Th>Date</Th><Th>Item code</Th><Th>Item name</Th><Th align="right">Balance on order</Th><Th align="right">Rate</Th><Th align="right">Challan qty</Th></tr></thead>
                  <tbody>
                    {(pending.data ?? []).map((row) => {
                      const line = byOrderLine.get(row.order_line)
                      return (
                        <Tr key={row.order_line} selected={Boolean(line)}>
                          <Td><input type="checkbox" className="size-4 cursor-pointer accent-primary-base" aria-label={`Select ${row.item_code}`} checked={Boolean(line)} onChange={(e) => toggleOrderLine(row, e.target.checked)} /></Td>
                          <Td>{row.customer_po_no || row.order_number}</Td>
                          <Td muted className="whitespace-nowrap">{date(row.order_date)}</Td>
                          <Td strong>{row.item_code}</Td>
                          <Td>{row.item_name}</Td>
                          <Td align="right" className="tabular-nums">{row.open_ended ? <span className="text-text-sub-600">Open order</span> : qty(row.balance_qty)}</Td>
                          <Td align="right" className="tabular-nums">{money(row.rate)}</Td>
                          <Td align="right">
                            <TextInput aria-label={`Challan quantity for ${row.item_code}`} size="xsmall" align="right" className="ml-auto w-28" type="number" step="any"
                              disabled={!line} value={line?.challan_qty ?? ''} onChange={(v) => setLineQty((l) => l.order_line === row.order_line, v)} />
                          </Td>
                        </Tr>
                      )
                    })}
                    {pending.data?.length === 0 && <EmptyRow colSpan={8} icon={RiFileList3Line}>No open order lines for this party. Add items below.</EmptyRow>}
                    {freeLines.map((l) => (
                      <Tr key={`free-${l.item}`} selected>
                        <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove ${l.item_code}`} onClick={() => set({ lines: form.lines.filter((x) => x !== l) })} /></Td>
                        <Td muted>Not on an order</Td><Td />
                        <Td strong>{l.item_code}</Td><Td>{l.item_name}</Td><Td /><Td />
                        <Td align="right">
                          <TextInput aria-label={`Challan quantity for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-28" type="number" step="any"
                            value={l.challan_qty} onChange={(v) => setLineQty((x) => x === l, v)} />
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {form.party && (
                <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-stroke-soft-200 px-3 pb-2 pt-4">
                  <span className="text-label-sm text-text-sub-600">{isPhone ? 'Item not on an order? Find it here:' : 'Search item (not on an order):'}</span>
                  <div className="w-full max-w-[420px] sm:w-[420px]">
                    <Lookup<Item> endpoint="/masters/items/" value={itemSearch} display={(r) => `${r.code} - ${r.name}`} aria-label="Search item"
                      onChange={(iid, rec) => {
                        setItemSearch(null)
                        if (iid && rec && !freeLines.some((l) => l.item === iid)) {
                          set({ lines: [...form.lines, { item: iid, item_code: rec.code, item_name: rec.name, order_line: null, challan_qty: '' }] })
                          if (isPhone) setSheet({ item: iid })
                        }
                      }} />
                  </div>
                </div>
              )}
            </>
          ) : isPhone ? (
            <Cards items={g?.lines ?? []} getKey={(l) => l.id ?? l.item}
              render={(l) => (
                <span className="flex min-w-0 flex-col gap-0.5 text-left">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                    <span className="shrink-0 text-label-md tabular-nums">{qty(l.challan_qty)} {l.uom}</span>
                  </span>
                  <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                  <span className="text-paragraph-sm text-text-sub-600">{l.order_number || 'Not on an order'} · received {qty(l.received_qty)}</span>
                </span>
              )} />
          ) : (
            <Table dense>
              <thead><tr><Th>#</Th><Th>PO / order no.</Th><Th>Item code</Th><Th>Item name</Th><Th>Unit</Th><Th align="right">Challan qty</Th><Th align="right">Received</Th></tr></thead>
              <tbody>
                {(g?.lines ?? []).map((l) => (
                  <Tr key={l.id}><Td muted>{l.line_no}</Td><Td>{l.order_number}</Td><Td strong>{l.item_code}</Td><Td>{l.item_name}</Td><Td muted>{l.uom}</Td>
                    <Td align="right" className="tabular-nums">{qty(l.challan_qty)}</Td><Td align="right" className="tabular-nums">{qty(l.received_qty)}</Td></Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        {((!isNew && status !== 'X' && can('gate.change_gateentry')) || g?.has_bill_copy) && (
          <Card title="Bill copy" icon={RiAttachment2} description="Scanned supplier bill or challan (PDF, JPG or PNG).">
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-stroke-sub-300 bg-bg-weak-50 px-6 py-8 text-center">
              <div className="flex size-10 items-center justify-center rounded-full bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
                <RiUploadCloud2Line className="size-5 text-text-sub-600" />
              </div>
              <p className="text-paragraph-sm text-text-sub-600">
                {g?.has_bill_copy ? 'A bill copy is attached to this entry.' : 'No bill copy attached yet.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!isNew && status !== 'X' && can('gate.change_gateentry') && (
                  <>
                    {/* On a phone the camera comes first: the guard photographs the bill at the gate. */}
                    {isPhone && (
                      <>
                        <Button tone="primary" icon={RiCameraLine} onClick={() => cameraInput.current?.click()} disabled={upload.isPending}>
                          {upload.isPending ? 'Uploading…' : g?.has_bill_copy ? 'Take a new photo' : 'Take photo of bill'}
                        </Button>
                        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden
                          onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = '' }} />
                      </>
                    )}
                    <Button icon={RiAttachment2} onClick={() => fileInput.current?.click()} disabled={upload.isPending}>
                      {isPhone ? 'Choose a file' : g?.has_bill_copy ? 'Replace bill copy' : 'Attach bill copy'}
                    </Button>
                    <input ref={fileInput} type="file" accept=".pdf,.jpg,.jpeg,.png" hidden
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = '' }} />
                  </>
                )}
                {g?.has_bill_copy && !isPhone && <Button icon={RiEyeLine} onClick={() => void openFile(`/gate/entries/${id}/bill-copy/`)}>View bill copy</Button>}
              </div>
              {g?.has_bill_copy && isPhone && <BillCopyPreview path={`/gate/entries/${id}/bill-copy/`} version={entry.dataUpdatedAt} />}
            </div>
          </Card>
        )}
      </div>
      {cancelling && <ReasonDialog title="Cancel this gate entry?" busy={cancel.isPending} onClose={() => setCancelling(false)} onSubmit={(r) => cancel.mutate(r)} />}
    </div>
  )
}

/** Items received on a phone: the party's open order lines as cards (tap one to say it arrived and how many),
 *  then items not on an order. A sheet takes the challan quantity. */
/** Attach a bill / challan copy to a saved gate entry (photos are shrunk first). */
async function uploadBillCopy(entryId: number, picked: File) {
  const file = await shrinkPhoto(picked)
  const data = new FormData()
  data.append('file', file)
  const res = await fetch(apiUrl(`/gate/entries/${entryId}/bill-copy/`), { method: 'POST', body: data, headers: authHeaders() })
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => res.statusText))
}

function PhoneGateLines({ pending, loading, lines, byOrderLine, freeLines, open, setOpen, toggleOrderLine, setLineQty, removeFree, totalQty }: {
  pending: PendingOrderLine[]; loading: boolean; lines: GateEntryLine[]; byOrderLine: Map<number, GateEntryLine>; freeLines: GateEntryLine[]
  open: { orderLine?: number; item?: number } | null; setOpen: (v: { orderLine?: number; item?: number } | null) => void
  toggleOrderLine: (row: PendingOrderLine, on: boolean) => void; setLineQty: (match: (l: GateEntryLine) => boolean, value: string) => void
  removeFree: (item: number) => void; totalQty: number
}) {
  const row = open?.orderLine != null ? pending.find((r) => r.order_line === open.orderLine) : undefined
  const free = open?.item != null ? freeLines.find((l) => l.item === open.item) : undefined
  const line = row ? byOrderLine.get(row.order_line) : free
  const match = row ? (l: GateEntryLine) => l.order_line === row.order_line : (l: GateEntryLine) => !l.order_line && l.item === free?.item
  return (
    <div className="px-1 pt-1">
      {pending.length > 0 && <p className="mb-2 px-1 text-paragraph-sm text-text-sub-600">Tap each order line that arrived.</p>}
      <Cards items={pending} getKey={(r) => r.order_line} marked={(r) => byOrderLine.has(r.order_line)}
        empty={loading ? 'Loading…' : 'No open order lines for this party. Find the items below.'}
        onOpen={(r) => { if (!byOrderLine.has(r.order_line)) toggleOrderLine(r, true); setOpen({ orderLine: r.order_line }) }}
        render={(r) => {
          const l = byOrderLine.get(r.order_line)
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
      {freeLines.length > 0 && (
        <>
          <p className="mb-2 mt-4 px-1 text-label-sm text-text-sub-600">Not on an order</p>
          <Cards items={freeLines} getKey={(l) => l.item} marked={() => true} onOpen={(l) => setOpen({ item: l.item })}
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
            <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { if (row) toggleOrderLine(row, false); else if (free) removeFree(free.item!); setOpen(null) }}>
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
                <CardFigures items={[['Balance on order', row.open_ended ? 'Open' : qty(row.balance_qty)], ['Rate', `₹${money(row.rate)}`]]} />
              </div>
            )}
            <Field label="Challan quantity" hint="As written on the party's challan">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" placeholder="0" autoFocus
                value={line.challan_qty ?? ''} onChange={(v) => setLineQty(match, v)} />
            </Field>
          </div>
        )}
      </Sheet>
    </div>
  )
}

/** The attached bill copy shown inside the page on a phone (a new tab does not work in the app). PDFs get a button instead. */
function BillCopyPreview({ path, version }: { path: string; version?: string | number | null }) {
  const [url, setUrl] = useState<string | null>(null)
  const [kind, setKind] = useState<'image' | 'other' | 'error' | null>(null)
  useEffect(() => {
    let gone = false
    let made: string | null = null
    fetch(apiUrl(path), { headers: authHeaders() })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const blob = await res.blob()
        if (gone) return
        if (blob.type.startsWith('image/')) { made = URL.createObjectURL(blob); setUrl(made); setKind('image') } else setKind('other')
      })
      .catch(() => { if (!gone) setKind('error') })
    return () => { gone = true; if (made) URL.revokeObjectURL(made) }
  }, [path, version])
  if (kind === 'image' && url) return <img src={url} alt="Bill copy" className="mt-2 max-h-[70vh] w-full rounded-xl object-contain ring-1 ring-inset ring-stroke-soft-200" />
  if (kind === 'other') return <Button icon={RiEyeLine} onClick={() => void openFile(path)}>Open the bill copy (PDF)</Button>
  if (kind === 'error') return <p className="text-paragraph-sm text-error-base">Could not load the bill copy.</p>
  return null
}
