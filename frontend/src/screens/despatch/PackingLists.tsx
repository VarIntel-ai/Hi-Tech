import { ShareMenu } from '../../components/ShareMenu'
import {
  RiAddLine, RiArchive2Line, RiArrowLeftLine, RiCloseCircleLine, RiFileList3Line, RiFileTextLine, RiMagicLine,
  RiSaveLine, RiTruckLine, RiUser3Line, RiSearchLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { Location, Party, PackingLineT, PackingList, PackPendingLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { Sheet } from '../../components/Sheet'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, InlineField, Loading, Notice, PageHeader,
  ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useDebounced } from '../../components/ui'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { date, firstOfMonth, localInput, money, qty, today } from '../../format'
import { useIsPhone } from '../../platform/screen'
import { useParty, useSeries } from '../purchase/common'
import { UnitTag } from '../../components/UnitTag'
import { SeriesSelect, useDocSeries } from '../../series'

export const PACK_TYPES = [
  { value: 'CARTON', label: 'Carton box' }, { value: 'WOODEN', label: 'Wooden box' }, { value: 'PALLET', label: 'Pallet' },
  { value: 'BAG', label: 'Bag' }, { value: 'BUNDLE', label: 'Bundle' }, { value: 'REEL', label: 'Reel' }, { value: 'LOOSE', label: 'Loose' },
]
const BILLING: Record<string, [string, string]> = {
  N: ['pending', 'Not billed'], P: ['pending', 'Partly billed'], B: ['completed', 'Billed'], E: ['disabled', 'Expired'],
}

export function useLocations() {
  return useQuery({ queryKey: ['/masters/locations', 'all'], queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200') })
}

export const packets = (q: string | number, per: string | number) => {
  const n = Number(q || 0)
  const size = Number(per || 0) > 0 ? Number(per) : 1
  return n > 0 ? Math.ceil(n / size) : 0
}

const PL_STATUSES = [{ value: 'A', label: 'Active' }, { value: 'X', label: 'Cancelled' }]

function billingBadge(r: PackingList) {
  if (r.status === 'X') return <StatusBadge status="X" label="Cancelled" />
  const [tone, label] = BILLING[r.billing]
  return <StatusBadge status={tone === 'completed' ? 'P' : tone === 'disabled' ? 'C' : 'D'} label={label} />
}

// The list's columns: what each shows, and how its filter box works (the server knows the same keys).
const PACKING_COLUMNS: GridColumn<PackingList>[] = [
  { key: 'number', label: 'Number', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
  { key: 'party', label: 'Customer', width: 240, filter: 'text', text: (r) => `${r.party_name} ${r.party_code}`,
    cell: (r) => <span title={r.party_name}>{r.party_name} <span className="text-text-sub-600">{r.party_code}</span></span> },
  { key: 'location', label: 'From', width: 110, filter: 'text', text: (r) => `${r.location_code}${r.rack ? ` / ${r.rack}` : ''}`,
    cell: (r) => <span className="text-text-sub-600">{r.location_code}{r.rack ? ` / ${r.rack}` : ''}</span> },
  { key: 'qty', label: 'Qty', width: 100, align: 'right', filter: 'number', text: (r) => r.total_qty, cell: (r) => qty(r.total_qty) },
  { key: 'packets', label: 'Packets', width: 90, align: 'right', filter: 'number', cell: (r) => r.total_packets },
  { key: 'gross', label: 'Gross wt (kg)', width: 120, align: 'right', filter: 'number', text: (r) => r.gross_weight_kg, cell: (r) => qty(r.gross_weight_kg) },
  { key: 'value', label: 'Value', width: 120, align: 'right', filter: 'number', text: (r) => r.total_value, cell: (r) => money(r.total_value) },
  { key: 'billing', label: 'Billing', width: 130, filter: false, sortable: false,
    text: (r) => (r.status === 'X' ? 'Cancelled' : BILLING[r.billing][1]), cell: billingBadge },
  { key: 'pack_type', label: 'Packing type', width: 120, filter: { options: PACK_TYPES }, on: false,
    text: (r) => r.pack_type_display, cell: (r) => r.pack_type_display },
  { key: 'vehicle', label: 'Vehicle no.', width: 120, filter: 'text', on: false, cell: (r) => r.vehicle_no },
]

export function PackingListList() {
  return useIsPhone() ? <PackingListListPhone /> : <PackingListListGrid />
}

function PackingListListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(PACKING_COLUMNS, { status: 'A', from: firstOfMonth(), to: today() })
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<PackingList>>(`/despatch/packing-lists/${qs({ ...grid.params, from: undefined, to: undefined, status, date_from: from, date_to: to, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/despatch/packing-lists', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('despatch.add_packinglist')
    ? [{ label: 'New packing list', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/despatch/packing-lists/new') }] : []
  return (
    <div>
      <PageHeader title="Packing lists" code="S5016" icon={RiArchive2Line}
        description="Goods packed against customer orders (and DI). Autopack turns packing lists into the GST invoice." />
      <DataGrid listKey="packing-lists" title="Packing lists" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/despatch/packing-lists/${r.id}`)} actions={actions} noun="packing lists"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {' · '}<b className="font-medium text-text-strong-950">{PL_STATUSES.find((x) => x.value === status)?.label ?? 'Active and cancelled'}</b></>}
        empty="No packing lists match. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-40" value={f.draft.status} placeholder="All" options={PL_STATUSES} onChange={(v) => f.apply({ status: v })} />
        </>} />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function PackingListListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('A')
  const [from, setFrom] = useState(firstOfMonth())
  const [to, setTo] = useState(today())
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<PackingList>('/despatch/packing-lists/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader title="Packing lists" code="S5016" icon={RiArchive2Line}
        description="Goods packed against customer orders (and DI). Autopack turns packing lists into the GST invoice.">
        {can('despatch.add_packinglist') && <ButtonLink tone="primary" icon={RiAddLine} to="/despatch/packing-lists/new">New packing list</ButtonLink>}
      </PageHeader>
      <div className="mb-3 flex flex-col gap-2">
        <TextInput icon={RiSearchLine} className="w-full" aria-label="Search" placeholder="Number, customer, vehicle, DI no." value={search} onChange={setSearch} />
        <div className="grid grid-cols-2 gap-2">
          <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={setFrom} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={setTo} /></InlineField>
        </div>
        <Select aria-label="Status" className="w-full" value={status} placeholder="All" options={PL_STATUSES} onChange={setStatus} />
      </div>
      <CardList list={cards} noun="packing lists" getKey={(r) => r.id} empty="No packing lists for these dates."
        onOpen={(r) => navigate(`/despatch/packing-lists/${r.id}`)}
        render={(r) => (
          <ListCard title={r.number} right={`₹${money(r.total_value)}`} subtitle={r.party_name}
            meta={`${date(r.date)} · ${qty(r.total_qty)} pcs · ${r.total_packets} packets`} status={<BillingBadge packing={r} />} />
        )} />
    </div>
  )
}

function BillingBadge({ packing: r }: { packing: PackingList }) {
  if (r.status === 'X') return <StatusBadge status="X" label="Cancelled" />
  const [tone, label] = BILLING[r.billing]
  return <StatusBadge status={tone === 'completed' ? 'P' : tone === 'disabled' ? 'C' : 'D'} label={label} />
}

type Pick = { qty: string; di_line: number | null; pack_qty: string; id?: number }
const EMPTY_PICK: Pick = { qty: '', di_line: null, pack_qty: '' }
type Form = Omit<Partial<PackingList>, 'lines'>

const blank = (): Form => ({
  date: today(), ship_to: null, rack: '', pack_type: 'CARTON', removal_at: null, transporter_name: '', vehicle_no: '', tare_weight_kg: '0', remarks: '',
})


export function PackingListEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [params] = useSearchParams()
  const [form, setForm] = useState<Form>(() => ({ ...blank(), party: isNew ? Number(params.get('party')) || undefined : undefined }))
  const [picks, setPicks] = useState<Record<number, Pick>>({})
  const [notice, setNotice] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [fileError, setFileError] = useState<unknown>(null)
  const [quick, setQuick] = useState<{ item: string; qty: string }>({ item: '', qty: '' })
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)

  const packing = useQuery({ queryKey: ['/despatch/packing-lists', id], queryFn: () => api<PackingList>(`/despatch/packing-lists/${id}/`), enabled: !isNew })
  const series = useSeries('PK')
  const party = useParty(form.party)
  const locations = useLocations()
  const p = packing.data
  const locked = Boolean(p && (p.status === 'X' || p.billing !== 'N'))
  const editable = !locked && (isNew ? can('despatch.add_packinglist') : can('despatch.change_packinglist'))
  const pending = useQuery({
    queryKey: ['/despatch/packing-lists/pending-lines', form.party, form.location, id],
    queryFn: () => api<PackPendingLine[]>(`/despatch/packing-lists/pending-lines/${qs({ party: form.party, location: form.location, exclude: isNew ? undefined : id })}`),
    enabled: editable && Boolean(form.party && form.location),
  })

  useEffect(() => {
    if (!p) return
    const { lines, ...rest } = p
    setForm(rest)
    setPicks(Object.fromEntries(lines.map((l) => [l.order_line, { qty: l.qty, di_line: l.di_line, pack_qty: l.pack_qty, id: l.id }])))
  }, [p])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))
  useEffect(() => {
    if (isNew && locations.data && !form.location) setForm((f) => ({ ...f, location: locations.data.results.find((l) => l.code === 'FGS')?.id ?? locations.data.results[0]?.id }))
  }, [isNew, locations.data, form.location])

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setPick = (ol: number, patch: Partial<Pick>) => setPicks((all) => ({ ...all, [ol]: { ...EMPTY_PICK, ...all[ol], ...patch } }))
  const rows = pending.data ?? []
  const items = useMemo(() => [...new Map(rows.map((r) => [r.item, r])).values()], [rows])

  /** Legacy FIFO: spread one item's quantity over its order lines, oldest order first, each up to its balance. */
  function fillFifo() {
    let left = Number(quick.qty || 0)
    const next = { ...picks }
    for (const r of rows.filter((x) => String(x.item) === quick.item)) {
      if (left <= 0) { if (next[r.order_line]) next[r.order_line] = { ...next[r.order_line], qty: '' }; continue }
      const cap = r.open_ended ? left : Math.min(left, Number(r.balance_qty))
      next[r.order_line] = { ...EMPTY_PICK, ...next[r.order_line], qty: String(Number(cap.toFixed(3))) }
      left -= cap
    }
    setPicks(next)
    setNotice(left > 0 ? `${qty(left)} could not be placed: the open order balance is not enough.` : '')
  }

  const chosen = rows.filter((r) => Number(picks[r.order_line]?.qty || 0) > 0)
  const totalQty = chosen.reduce((s, r) => s + Number(picks[r.order_line].qty), 0)
  const totalPackets = chosen.reduce((s, r) => s + packets(picks[r.order_line].qty, picks[r.order_line].pack_qty || r.pack_qty), 0)
  const netWeight = chosen.reduce((s, r) => s + Number(picks[r.order_line].qty) * Number(r.weight_kg), 0)

  const payload = () => ({
    ...form,
    removal_at: form.removal_at || null,
    lines: chosen.map((r) => {
      const pk = picks[r.order_line]
      return { order_line: r.order_line, qty: pk.qty, di_line: pk.di_line, pack_qty: pk.pack_qty || r.pack_qty, remarks: '' }
    }),
  })
  const save = useMutation({
    mutationFn: () => (isNew
      ? api<PackingList>('/despatch/packing-lists/', { method: 'POST', json: payload() })
      : api<PackingList>(`/despatch/packing-lists/${id}/`, { method: 'PUT', json: payload() })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/despatch/packing-lists', String(saved.id)], saved)
      for (const k of ['/despatch/packing-lists', '/despatch/packing-lists/pending-lines', '/despatch/billable']) void queryClient.invalidateQueries({ queryKey: [k] })
      setNotice(`Packing list ${saved.number} saved. Use Autopack to make the invoice.`)
      if (isNew) navigate(`/despatch/packing-lists/${saved.id}`, { replace: true })
    },
  })
  const cancel = useMutation({
    mutationFn: (reason: string) => api<PackingList>(`/despatch/packing-lists/${id}/cancel/`, { method: 'POST', json: { reason } }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/despatch/packing-lists', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/despatch/packing-lists'] })
      setCancelling(false)
      setNotice('Packing list cancelled. Its quantity is free for other packing lists again.')
    },
  })

  if (!isNew && packing.isLoading) return <Loading />
  const err = save.error ?? cancel.error ?? fileError
  const addresses = party.data?.addresses ?? []

  return (
    <div>
      <PageHeader title={isNew ? 'New packing list' : `Packing list ${p?.number}`} code="S5016" icon={RiArchive2Line}
        description="Pack finished goods against the customer's open orders. Quantity cannot exceed the order balance (or DI balance) or the free stock."
        badge={p ? (p.status === 'X' ? <StatusBadge status="X" label="Cancelled" /> : <StatusBadge status={p.billing === 'B' ? 'P' : 'D'} label={BILLING[p.billing][1]} />) : undefined}>
        <ButtonLink icon={RiArrowLeftLine} to="/despatch/packing-lists">List</ButtonLink>
        {!isNew && <ShareMenu pdf={`/despatch/packing-lists/${id}/pdf/`} fileName={`Packing list ${p?.number ?? id}`} onError={setFileError} />}
        {!isNew && p?.status === 'A' && p.billing === 'N' && can('despatch.cancel_packinglist') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel</Button>}
        {!isNew && p?.status === 'A' && p.billing === 'N' && can('sales.add_salesinvoice') && <ButtonLink icon={RiMagicLine} to={`/despatch/autopack?party=${p.party}`}>Autopack</ButtonLink>}
        {editable && <Button tone="primary" icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone={notice.includes('could not') ? 'warning' : 'success'}>{notice}</Notice>}
      {p && p.billing !== 'N' && p.status === 'A' && <Notice tone="information">This packing list is on an invoice, so it cannot be changed. Cancel or delete the invoice first.</Notice>}

      <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card title="Customer" icon={RiUser3Line}>
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Customer" error={fieldError(err, 'party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} disabled={!isNew || chosen.length > 0}
                    display={(x) => `${x.code} - ${x.name}`} onChange={(pid) => { set({ party: pid ?? undefined, ship_to: null }); setPicks({}) }} aria-label="Customer" />
                </Field>
                <Field label="Consignee (ship to)" error={fieldError(err, 'ship_to')} wide>
                  <Select value={form.ship_to ?? ''} placeholder="Same as customer" onChange={(v) => set({ ship_to: v ? Number(v) : null })}
                    options={addresses.map((a) => ({ value: a.id!, label: `${a.name}, ${a.city}` }))} />
                </Field>
                <Field label="Despatch from" error={fieldError(err, 'location')}>
                  <Select value={form.location ?? ''} disabled={chosen.length > 0 && !isNew} onChange={(v) => set({ location: Number(v) })}
                    options={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: `${l.code} - ${l.name}` }))} />
                </Field>
                <Field label="Rack"><TextInput value={form.rack} onChange={(v) => set({ rack: v })} /></Field>
              </FormGrid>
            </Card>
            <Card title="Packing list" icon={RiFileTextLine}>
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Series" error={fieldError(err, 'series')}>
                  <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
                </Field>
                <Field label="Number"><TextInput readOnly value={form.number || '(on saving)'} /></Field>
                <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
                <Field label="Packing type"><Select value={form.pack_type ?? 'CARTON'} options={PACK_TYPES} onChange={(v) => set({ pack_type: v })} /></Field>
                <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
              </FormGrid>
            </Card>
          </div>
          <Card title="Transport & weight" icon={RiTruckLine}>
            <FormGrid>
              <Field label="Despatch date & time"><TextInput type="datetime-local" value={localInput(form.removal_at)} onChange={(v) => set({ removal_at: v || null })} /></Field>
              <Field label="Transporter"><TextInput value={form.transporter_name} onChange={(v) => set({ transporter_name: v })} /></Field>
              <Field label="Vehicle no."><TextInput value={form.vehicle_no} onChange={(v) => set({ vehicle_no: v.toUpperCase().replace(/[^A-Z0-9]/g, '') })} /></Field>
              <Field label="Packing material weight (kg)" error={fieldError(err, 'tare_weight_kg')}><TextInput type="number" step="any" align="right" value={form.tare_weight_kg} onChange={(v) => set({ tare_weight_kg: v })} /></Field>
            </FormGrid>
          </Card>
        </fieldset>

        {editable ? (
          <Card title="Open order lines" icon={RiFileList3Line} bodyClassName="p-3"
            description={form.party ? 'Type the quantity packed against each order line. Packets = quantity ÷ quantity per packet, rounded up.' : 'Pick the customer and the despatch location first.'}
            actions={items.length > 0 && !isPhone ? (
              <div className="flex items-center gap-2">
                <Select size="xsmall" className="w-56" aria-label="Item to fill" value={quick.item} placeholder="Fill one item oldest order first…"
                  options={items.map((r) => ({ value: String(r.item), label: `${r.item_code} - ${r.item_name}` }))} onChange={(v) => setQuick({ ...quick, item: v })} />
                <TextInput size="xsmall" className="w-24" align="right" type="number" step="any" aria-label="Quantity to fill" placeholder="Qty" value={quick.qty} onChange={(v) => setQuick({ ...quick, qty: v })} />
                <Button size="xsmall" tone="soft" icon={RiMagicLine} disabled={!quick.item || !quick.qty} onClick={fillFifo}>Fill</Button>
              </div>
            ) : undefined}>
            {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
            {isPhone ? (
              <>
                {items.length > 0 && (
                  <div className="mb-3 flex flex-col gap-2 rounded-2xl bg-bg-weak-50 p-3">
                    <span className="text-paragraph-sm text-text-sub-600">Fill one item, oldest order first</span>
                    <Select className="w-full" aria-label="Item to fill" value={quick.item} placeholder="Pick the item"
                      options={items.map((r) => ({ value: String(r.item), label: `${r.item_code} - ${r.item_name}` }))} onChange={(v) => setQuick({ ...quick, item: v })} />
                    <div className="flex gap-2">
                      <TextInput className="flex-1" align="right" type="number" inputMode="decimal" step="any" aria-label="Quantity to fill" placeholder="Quantity" value={quick.qty} onChange={(v) => setQuick({ ...quick, qty: v })} />
                      <Button tone="soft" icon={RiMagicLine} disabled={!quick.item || !quick.qty} onClick={fillFifo}>Fill</Button>
                    </div>
                  </div>
                )}
                <Cards items={rows} getKey={(r) => r.order_line} onOpen={(r) => setOpenLine(r.order_line)}
                  marked={(r) => Number(picks[r.order_line]?.qty || 0) > 0}
                  empty={form.party ? (pending.isLoading ? 'Loading…' : 'This customer has no open order lines with balance. Add a customer order first.') : 'Pick the customer first.'}
                  render={(r) => {
                    const pk = picks[r.order_line]
                    return (
                      <span className="flex min-w-0 flex-col gap-0.5 text-left">
                        <span className="flex items-baseline justify-between gap-3">
                          <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                          {Number(pk?.qty || 0) > 0 && <span className="shrink-0 text-label-md tabular-nums text-primary-base">Packing {qty(pk.qty)}</span>}
                        </span>
                        <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}</span>
                        <span className="text-paragraph-sm text-text-sub-600">{r.order_number} · {date(r.order_date)}{r.customer_po_no ? ` · ${r.customer_po_no}` : ''}</span>
                        <CardFigures items={[
                          ['Balance', r.open_ended ? 'Open order' : qty(r.balance_qty)],
                          ['Free stock', <span key="v" className={Number(r.free_stock) <= 0 ? 'text-error-base' : ''}>{qty(r.free_stock)}</span>],
                          ['Packets', pk?.qty ? packets(pk.qty, pk.pack_qty || r.pack_qty) : '–'],
                        ]} />
                      </span>
                    )
                  }} />
                {chosen.length > 0 && (
                  <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950">
                    <span>{chosen.length} line{chosen.length === 1 ? '' : 's'} · {totalPackets} packet{totalPackets === 1 ? '' : 's'}</span>
                    <span className="tabular-nums">{qty(totalQty)} pcs</span>
                  </p>
                )}
                <PackLineSheet row={rows.find((r) => r.order_line === openLine) ?? null} pick={openLine != null ? picks[openLine] : undefined}
                  onChange={(patch) => openLine != null && setPick(openLine, patch)} onClose={() => setOpenLine(null)} />
              </>
            ) : (
            <Table dense>
              <thead><tr>
                <Th>Order</Th><Th className="min-w-[180px]">Item</Th><Th>Cust. part</Th><Th align="right">Rate</Th><Th align="right">Balance</Th><Th align="right">Free stock</Th>
                <Th>DI</Th><Th align="right">Per packet</Th><Th align="right">Pack qty</Th><Th align="right">Packets</Th>
              </tr></thead>
              <tbody>
                {rows.map((r) => {
                  const pk = picks[r.order_line]
                  const over = pk && !r.open_ended && Number(pk.qty || 0) > Number(r.balance_qty)
                  return (
                    <Tr key={r.order_line} selected={Number(pk?.qty || 0) > 0}>
                      <Td className="whitespace-nowrap">{r.order_number}<div className="text-paragraph-xs text-text-sub-600">{date(r.order_date)}{r.customer_po_no ? ` · ${r.customer_po_no}` : ''}</div></Td>
                      <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                      <Td muted>{r.customer_item_code}</Td>
                      <Td align="right" className="tabular-nums">{money(r.rate)}</Td>
                      <Td align="right" className="tabular-nums">{r.open_ended ? <span className="whitespace-nowrap rounded bg-bg-weak-50 px-1.5 py-0.5 text-paragraph-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">Open order</span> : qty(r.balance_qty)}</Td>
                      <Td align="right" className={Number(r.free_stock) <= 0 ? 'tabular-nums text-error-base' : 'tabular-nums'}>{qty(r.free_stock)}</Td>
                      <Td>{r.di_lines.length > 0 ? (
                        <Select size="xsmall" className="w-36" aria-label={`DI for ${r.item_code}`} value={pk?.di_line ?? ''} placeholder="No DI"
                          options={r.di_lines.map((d) => ({ value: d.di_line, label: `${d.di_no} · ${date(d.di_date)} · bal ${qty(d.balance_qty)}` }))}
                          onChange={(v) => setPick(r.order_line, { di_line: v ? Number(v) : null })} />
                      ) : <span className="text-text-soft-400">—</span>}</Td>
                      <Td align="right"><TextInput size="xsmall" align="right" className="w-16" type="number" step="any" aria-label={`Per packet for ${r.item_code}`} value={pk?.pack_qty || r.pack_qty} onChange={(v) => setPick(r.order_line, { pack_qty: v })} /></Td>
                      <Td align="right"><TextInput size="xsmall" align="right" className="w-24" type="number" step="any" hasError={over} aria-label={`Pack quantity for ${r.item_code} on ${r.order_number}`} value={pk?.qty ?? ''} onChange={(v) => setPick(r.order_line, { qty: v })} /></Td>
                      <Td align="right" className="tabular-nums">{pk?.qty ? packets(pk.qty, pk.pack_qty || r.pack_qty) : ''}</Td>
                    </Tr>
                  )
                })}
                {form.party && !pending.isLoading && rows.length === 0 && <EmptyRow colSpan={10} icon={RiFileList3Line}>This customer has no open order lines with balance. Add a customer order first.</EmptyRow>}
                {!form.party && <EmptyRow colSpan={10} icon={RiFileList3Line}>Pick the customer first.</EmptyRow>}
              </tbody>
              {chosen.length > 0 && (
                <tfoot><tr>
                  <Tf colSpan={8} align="right" className="font-normal text-text-sub-600">Total · net weight {qty(netWeight)} kg</Tf>
                  <Tf align="right" className="tabular-nums">{qty(totalQty)}</Tf>
                  <Tf align="right" className="tabular-nums">{totalPackets}</Tf>
                </tr></tfoot>
              )}
            </Table>
            )}
          </Card>
        ) : p && <SavedLines packing={p} />}
      </div>
      {cancelling && <ReasonDialog title="Cancel this packing list?" busy={cancel.isPending} onClose={() => setCancelling(false)} onSubmit={(r) => cancel.mutate(r)} />}
    </div>
  )
}

/** One open order line on a phone: how much to pack now, per packet, and against which DI. */
function PackLineSheet({ row: r, pick, onChange, onClose }: {
  row: PackPendingLine | null; pick?: Pick; onChange: (patch: Partial<Pick>) => void; onClose: () => void
}) {
  const over = r && pick && !r.open_ended && Number(pick.qty || 0) > Number(r.balance_qty)
  return (
    <Sheet open={Boolean(r)} onClose={onClose} title={r?.item_code ?? ''} icon={RiArchive2Line}
      footer={r && (
        <>
          <Button onClick={() => { onChange({ qty: '' }); onClose() }}>Not packing</Button>
          <Button tone="primary" onClick={onClose}>Done</Button>
        </>
      )}>
      {r && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{r.item_name}<br />{r.order_number} · {date(r.order_date)}{r.customer_item_code ? ` · part ${r.customer_item_code}` : ''}</p>
          <div className="rounded-2xl bg-bg-white-0 px-4 pb-4 pt-3 ring-1 ring-inset ring-stroke-soft-200">
            <CardFigures items={[
              ['Balance', r.open_ended ? 'Open' : qty(r.balance_qty)],
              ['Free stock', <span key="v" className={Number(r.free_stock) <= 0 ? 'text-error-base' : ''}>{qty(r.free_stock)}</span>],
              ['Rate', `₹${money(r.rate)}`],
            ]} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Pack quantity" error={over ? 'More than the order balance' : undefined}>
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" placeholder="0" hasError={Boolean(over)}
                value={pick?.qty ?? ''} onChange={(v) => onChange({ qty: v })} />
            </Field>
            <Field label="Per packet">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={pick?.pack_qty || r.pack_qty} onChange={(v) => onChange({ pack_qty: v })} />
            </Field>
          </div>
          {r.di_lines.length > 0 && (
            <Field label="Against DI">
              <Select value={pick?.di_line ?? ''} placeholder="No DI"
                options={r.di_lines.map((d) => ({ value: d.di_line, label: `${d.di_no} · ${date(d.di_date)} · balance ${qty(d.balance_qty)}` }))}
                onChange={(v) => onChange({ di_line: v ? Number(v) : null })} />
            </Field>
          )}
          <p className="m-0 flex justify-between rounded-2xl bg-bg-white-0 p-4 text-label-md text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
            <span className="text-text-sub-600">Packets</span>
            <span className="tabular-nums">{pick?.qty ? packets(pick.qty, pick.pack_qty || r.pack_qty) : '–'}</span>
          </p>
        </div>
      )}
    </Sheet>
  )
}

function SavedLines({ packing }: { packing: PackingList }) {
  const navigate = useNavigate()
  const isPhone = useIsPhone()
  if (isPhone) {
    return (
      <Card title="Packed items" icon={RiArchive2Line} bodyClassName="p-3">
        <Cards items={packing.lines} getKey={(l) => l.id ?? `n${l.line_no}`}
          render={(l: PackingLineT) => (
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(l.qty)} {l.uom}</span>
              </span>
              <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
              <span className="text-paragraph-sm text-text-sub-600">{l.order_number}{l.di_no ? ` · DI ${l.di_no}` : ''}</span>
              <CardFigures items={[['Packets', l.packets], ['Net wt', `${qty(l.net_weight_kg)} kg`], ['Invoice',
                l.expired_at ? 'Expired' : l.invoice
                  ? <button type="button" className="text-primary-base" onClick={() => navigate(`/sales/invoices/${l.invoice}`)}>{l.invoice_number}</button>
                  : 'Not billed']]} />
            </span>
          )} />
        <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950">
          <span>{packing.total_packets} packets · gross {qty(packing.gross_weight_kg)} kg</span>
          <span className="tabular-nums">{qty(packing.total_qty)} pcs</span>
        </p>
      </Card>
    )
  }
  return (
    <Card title="Packed items" icon={RiArchive2Line} bodyClassName="p-3">
      <Table dense>
        <thead><tr>
          <Th className="w-8">#</Th><Th>Order / DI</Th><Th className="min-w-[200px]">Item</Th><Th align="right">Qty</Th><Th>Unit</Th><Th align="right">Per packet</Th>
          <Th align="right">Packets</Th><Th align="right">Rate</Th><Th align="right">Net wt (kg)</Th><Th>Invoice</Th>
        </tr></thead>
        <tbody>
          {packing.lines.map((l: PackingLineT) => (
            <Tr key={l.id}>
              <Td muted>{l.line_no}</Td>
              <Td className="whitespace-nowrap">{l.order_number}{l.di_no && <div className="text-paragraph-xs text-text-sub-600">DI {l.di_no} · {date(l.di_date)}</div>}</Td>
              <Td><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></Td>
              <Td align="right" strong className="tabular-nums">{qty(l.qty)}</Td>
              <Td muted>{l.uom}</Td>
              <Td align="right" className="tabular-nums">{Number(l.pack_qty) ? qty(l.pack_qty) : ''}</Td>
              <Td align="right" className="tabular-nums">{l.packets}</Td>
              <Td align="right" className="tabular-nums">{money(l.rate)}</Td>
              <Td align="right" className="tabular-nums">{qty(l.net_weight_kg)}</Td>
              <Td>{l.expired_at ? <StatusBadge status="C" label="Expired" /> : l.invoice ? <a className="text-primary-base hover:underline" href={`/sales/invoices/${l.invoice}`}>{l.invoice_number}</a> : <span className="text-text-sub-600">Not billed</span>}</Td>
            </Tr>
          ))}
        </tbody>
        <tfoot><tr>
          <Tf colSpan={3} align="right" className="font-normal text-text-sub-600">Total</Tf>
          <Tf align="right" className="tabular-nums">{qty(packing.total_qty)}</Tf>
          <Tf colSpan={2} />
          <Tf align="right" className="tabular-nums">{packing.total_packets}</Tf>
          <Tf />
          <Tf align="right" className="tabular-nums">{qty(packing.net_weight_kg)}</Tf>
          <Tf className="font-normal text-text-sub-600">Gross {qty(packing.gross_weight_kg)} kg</Tf>
        </tr></tfoot>
      </Table>
    </Card>
  )
}
