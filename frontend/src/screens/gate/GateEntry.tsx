import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine, RiArrowLeftLine, RiAttachment2, RiCloseCircleLine, RiDeleteBinLine, RiDoorOpenLine,
  RiFileList3Line, RiInboxArchiveLine, RiSaveLine, RiSearchLine, RiTruckLine,
} from '@remixicon/react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page, fromThisUnit } from '../../api/client'
import type { GateEntry, GateEntryLine, GateEntryType, Item, NumberSeries, Party, PendingOrderLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { Lookup } from '../../components/Lookup'
import {
  Button, ButtonLink, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FilterBar, FormGrid, HintText, IconButton, InlineField,
  Loading, Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, Th, TextInput, Tr, useDebounced, useParamState,
} from '../../components/ui'
import { CopiesDialog, useCopies } from './Copies'
import { NewItemDialog } from './NewItemDialog'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'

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
  const [trayOpen, setTrayOpen] = useState(false)
  // Photos waiting in the tray, not yet attached to an entry: shown as a count on the button.
  const waitingPhotos = useCopies(undefined, can('gate.view_gateentry')).data?.length ?? 0
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status || waiting ? '' : firstOfMonth())
  const [to, setTo] = useState(status || waiting ? '' : today())
  const debounced = useDebounced(search, 300)
  const list = useQuery({
    queryKey: ['/gate/entries', debounced, status, waiting, from, to],
    queryFn: () => api<Page<GateEntry>>(`/gate/entries/${qs({ search: debounced, status, waiting, date_from: from, date_to: to })}`, { allUnits: true }),
    placeholderData: keepPreviousData,
  })
  return (
    <div>
      <PageHeader title="Gate inward register" code="S3002" icon={RiDoorOpenLine} description="Material arriving at the gate against challans and bills.">
        {can('gate.view_gateentry') && <Button icon={RiInboxArchiveLine} onClick={() => setTrayOpen(true)}
          aria-label={waitingPhotos ? `Photo tray, ${waitingPhotos} waiting` : 'Photo tray'}>
          Photo tray
          {waitingPhotos > 0 && <span className="tray-count" key={waitingPhotos}>{waitingPhotos > 99 ? '99+' : waitingPhotos}</span>}
        </Button>}
        {can('gate.add_gateentry') && <ButtonLink tone="primary" icon={RiAddLine} to="/gate/entries/new">New gate entry</ButtonLink>}
      </PageHeader>
      {trayOpen && <CopiesDialog canEdit={can('gate.change_gateentry')} onClose={() => setTrayOpen(false)} />}
      <ErrorBanner error={list.error} />
      {waiting && (
        <Notice>
          Loads waiting at the gate: no receipt made yet.{' '}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => setWaiting('')}>Show all entries</button>
        </Notice>
      )}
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
                  <Td strong>{g.number}<UnitTag row={g} className="ml-1.5" /></Td>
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
  // "Add new item": material that isn't in the item master yet
  const [newItemOpen, setNewItemOpen] = useState(false)
  const [copiesOpen, setCopiesOpen] = useState(false)
  // photos ticked on a new entry, attached right after its first save
  const [pendingCopies, setPendingCopies] = useState<number[]>([])
  const copies = useCopies(isNew ? undefined : Number(id), !isNew)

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
  /** Adds an item that isn't on an order (picked in the search, or just made with "Add new item"). */
  function addFreeItem(rec: Item) {
    setForm((f) => (f.lines.some((l) => !l.order_line && l.item === rec.id) ? f : {
      ...f, lines: [...f.lines, { item: rec.id, item_code: rec.code, item_name: rec.name, order_line: null, challan_qty: '' }],
    }))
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
      setNotice(note)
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
  if (!isNew && entry.isLoading) return <Loading />
  const err = save.error ?? cancel.error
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
          <ButtonLink tone="primary" icon={RiInboxArchiveLine} to={fromThisUnit(`/gate/receipts/new?gate_entry=${id}`)}>Make material receipt</ButtonLink>
        )}
        {editable && <Button tone="primary" icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {status === 'X' && <Notice tone="warning">Cancelled: {g?.cancel_reason}</Notice>}

      <div className="flex flex-col gap-6">
        <Card title="Entry details" icon={RiDoorOpenLine}
          actions={(isNew ? can('gate.change_gateentry') : true) && (
            <Button size="xsmall" icon={RiAttachment2} onClick={() => setCopiesOpen(true)} className="ml-auto">
              {isNew
                ? pendingCopies.length ? `Photos (${pendingCopies.length})` : 'Attach copy'
                : copies.data?.length ? `Copies (${copies.data.length})` : 'Attach copy'}
            </Button>
          )}>
          <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
            <FormGrid>
              <Field label="Series" error={fieldError(err, 'series')}>
                <Select value={form.series ?? ''} disabled={!isNew} onChange={(v) => set({ series: Number(v) })}
                  options={(series.data ?? []).map((s) => ({ value: s.id, label: `${s.code} | ${s.name} — next ${s.preview}` }))} />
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
              <Field label="No. of packets"><TextInput type="number" align="right" value={form.packets} onChange={(v) => set({ packets: Number(v) || 0 })} /></Field>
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
          actions={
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
              {form.party && (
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
                <div className="flex flex-wrap items-center gap-3 border-t border-stroke-soft-200 px-3 pb-2 pt-4">
                  <span className="text-label-sm text-text-sub-600">Search item (not on an order):</span>
                  <div className="w-full max-w-[420px] sm:w-[420px]">
                    <Lookup<Item> endpoint="/masters/items/" params={{ is_active: 'true' }} value={itemSearch} display={(r) => `${r.code} - ${r.name}`} aria-label="Search item"
                      onChange={(iid, rec) => {
                        setItemSearch(null)
                        if (iid && rec) addFreeItem(rec)
                      }} />
                  </div>
                  <Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => setNewItemOpen(true)}>Add new item</Button>
                </div>
              )}
            </>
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
      {cancelling && <ReasonDialog title="Cancel this gate entry?" busy={cancel.isPending} onClose={() => setCancelling(false)} onSubmit={(r) => cancel.mutate(r)} />}
    </div>
  )
}
