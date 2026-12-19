import { RiAddLine, RiArrowLeftLine, RiCheckLine, RiCloseCircleLine, RiDeleteBinLine, RiLogoutBoxRLine, RiMergeCellsHorizontal, RiSaveLine, RiSearchLine } from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { Item, Location, NumberSeries, Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { Sheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, Checkbox, ErrorBanner, Field, fieldError, FormGrid, HintText, IconButton, Loading, Notice,
  PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Th, useDebounced,
} from '../../components/ui'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { date, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'
import { defaultSeriesId } from '../../series'

const STATUS = [{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]
const REASONS = [
  { value: 'SCRAP', label: 'Scrap / rejection' }, { value: 'SAMPLE', label: 'Sample' }, { value: 'CONS', label: 'Used in the plant' },
  { value: 'RET', label: 'Sent back to the customer unprocessed' }, { value: 'OTH', label: 'Other' },
]

interface IssueLine { item: number | null; item_code?: string; item_name?: string; uom?: string; location: number | null; qty: string; rate: string; remarks: string }
interface Issue {
  id: number; series: number | null; number: string; date: string; party: number | null; party_name: string; issued_to: string; reason: string
  reason_display: string; vehicle_no: string; remarks: string; status: string; status_display: string; cancel_reason: string; total_qty: string; lines: IssueLine[]
}
interface Merge {
  id: number; series: number | null; number: string; date: string; from_item: number | null; from_item_code: string; from_item_name: string
  to_item: number | null; to_item_code: string; to_item_name: string; uom: string; location: number | null; location_code: string; qty: string
  retire_from_item: boolean; remarks: string; status: string; status_display: string; cancel_reason: string
}

function useSeries(docType: string) {
  return useQuery({ queryKey: ['/number-series', docType], queryFn: () => api<NumberSeries[]>(`/number-series/?doc_type=${docType}&is_active=true`) })
}

/** Shared save / post / cancel / delete plumbing for the two stock documents. */
function useDoc<T extends { id: number; status: string }>(base: string, path: string, id: string | undefined, blank: Partial<T>) {
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [form, setForm] = useState<Partial<T>>(blank)
  const doc = useQuery({ queryKey: [base, id], queryFn: () => api<T>(`${base}/${id}/`), enabled: !isNew })
  useEffect(() => { if (doc.data) setForm({ ...doc.data }) }, [doc.data])
  const done = (d: T) => { queryClient.invalidateQueries({ queryKey: [base] }); queryClient.setQueryData([base, String(d.id)], d); setForm({ ...d }) }
  const save = useMutation({
    mutationFn: (body: unknown) => api<T>(isNew ? `${base}/` : `${base}/${id}/`, { method: isNew ? 'POST' : 'PATCH', json: body }),
    onSuccess: (d) => { done(d); if (isNew) navigate(`${path}/${d.id}`, { replace: true }) },
  })
  const act = useMutation({
    mutationFn: ({ action, body }: { action: string; body?: unknown }) => api<T>(`${base}/${id}/${action}/`, { method: 'POST', json: body ?? {} }),
    onSuccess: done,
  })
  const remove = useMutation({
    mutationFn: () => api(`${base}/${id}/`, { method: 'DELETE' }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: [base] }); navigate(path) },
  })
  const status = isNew ? 'D' : doc.data?.status ?? 'D'
  return { isNew, form, setForm, doc, save, act, remove, status, error: save.error ?? act.error ?? remove.error ?? doc.error }
}

// ---------------------------------------------------------------- non-returnable issue

const ISSUE_COLUMNS: GridColumn<Issue>[] = [
  { key: 'number', label: 'Number', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="text-text-sub-600">{date(r.date)}</span> },
  { key: 'given_to', label: 'Given to', width: 230, filter: 'text', text: (r) => r.party_name || r.issued_to, cell: (r) => r.party_name || r.issued_to },
  { key: 'reason', label: 'Reason', width: 200, filter: { options: REASONS }, text: (r) => r.reason_display, cell: (r) => r.reason_display },
  { key: 'qty', label: 'Quantity', width: 110, align: 'right', filter: 'number', text: (r) => r.total_qty, cell: (r) => qty(r.total_qty) },
  { key: 'status', label: 'Status', width: 120, filter: { options: STATUS }, text: (r) => r.status_display,
    cell: (r) => <StatusBadge status={r.status} label={r.status_display.toLowerCase()} /> },
]

export function IssueList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(ISSUE_COLUMNS, { status: '' })
  const { f, page, size } = grid
  const { status } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<Issue>>(`/inventory/issues/${qs({ ...grid.params, page: p, page_size: n })}`, { allUnits: true })
  // Phones show the list as cards that load 30 at a time, with their own search box.
  const isPhone = useIsPhone()
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<Issue>('/inventory/issues/', { search: debounced, status }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/inventory/issues', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('inventory.add_stockissue')
    ? [{ label: 'New issue', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/gate/issues/new') }] : []
  return (
    <div>
      <PageHeader title="Non-returnable issue" code="S3019" icon={RiLogoutBoxRLine} description="Material that leaves the store for good without a sale: scrap, samples, items used in the plant.">
        {isPhone && can('inventory.add_stockissue') && <ButtonLink tone="primary" icon={RiAddLine} to="/gate/issues/new">New issue</ButtonLink>}
      </PageHeader>
      {isPhone ? (
        <>
          <ErrorBanner error={cards.error} />
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" placeholder="Number, party, issued to" aria-label="Search" value={search} onChange={setSearch} />
            <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={(v) => f.apply({ status: v })} options={STATUS} />
          </div>
          <CardList list={cards} noun="issues" getKey={(r) => r.id} empty="No issues yet." onOpen={(r) => navigate(`/gate/issues/${r.id}`)}
            render={(r) => (
              <ListCard title={r.number || 'Draft'} right={qty(r.total_qty)} subtitle={r.party_name || r.issued_to || r.reason_display}
                meta={`${date(r.date)} · ${r.reason_display}`} status={<StatusBadge status={r.status} label={r.status_display.toLowerCase()} />} />
            )} />
        </>
      ) : (
      <DataGrid listKey="stock-issues" title="Non-returnable issue" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/gate/issues/${r.id}`)} actions={actions} noun="issues"
        onRefresh={() => void list.refetch()}
        summary={status ? <b className="font-medium text-text-strong-950">{STATUS.find((x) => x.value === status)?.label}</b> : 'Every status'}
        empty="No issues match. Clear a filter."
        toolbar={<Select aria-label="Status" className="w-40" value={f.draft.status} placeholder="Any status" onChange={(v) => f.apply({ status: v })} options={STATUS} />} />
      )}
    </div>
  )
}

const blankLine = (): IssueLine => ({ item: null, location: null, qty: '', rate: '0', remarks: '' })

export function IssueEditor() {
  const { id } = useParams()
  const { can } = useSession()
  const series = useSeries('NI')
  const d = useDoc<Issue>('/inventory/issues', '/gate/issues', id, { date: today(), reason: 'SCRAP', issued_to: '', vehicle_no: '', remarks: '', party: null, lines: [blankLine()] })
  const { form, setForm, status } = d
  const [cancelling, setCancelling] = useState(false)
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<{ i: number; isNew: boolean } | null>(null)
  const lines = form.lines ?? []
  const editable = status === 'D' && can('inventory.change_stockissue')
  const set = (patch: Partial<Issue>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<IssueLine>) => set({ lines: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const err = (name: string) => fieldError(d.save.error, name)
  const seriesId = form.series ?? defaultSeriesId(series.data, form.date) ?? null

  if (!d.isNew && d.doc.isLoading) return <Loading />
  const body = () => ({
    series: seriesId, date: form.date, party: form.party, issued_to: form.issued_to, reason: form.reason, vehicle_no: form.vehicle_no, remarks: form.remarks,
    lines: lines.filter((l) => l.item).map((l) => ({ item: l.item, location: l.location, qty: l.qty || '0', rate: l.rate || '0', remarks: l.remarks })),
  })
  return (
    <div>
      <PageHeader title={d.isNew ? 'New non-returnable issue' : `Non-returnable issue ${form.number ?? ''}`} code="S3019" icon={RiLogoutBoxRLine}
        badge={!d.isNew && <StatusBadge status={status} label={(form.status_display ?? '').toLowerCase()} />}>
        <ButtonLink icon={RiArrowLeftLine} to="/gate/issues">Back</ButtonLink>
        {editable && <Button icon={RiSaveLine} tone={d.isNew ? 'primary' : 'neutral'} disabled={d.save.isPending} onClick={() => d.save.mutate(body())}>Save</Button>}
        {!d.isNew && status === 'D' && can('inventory.post_stockissue') && (
          <Button tone="primary" icon={RiCheckLine} disabled={d.act.isPending || d.save.isPending}
            onClick={async () => { await d.save.mutateAsync(body()); d.act.mutate({ action: 'post' }) }}>Post (take out of stock)</Button>
        )}
        {!d.isNew && status === 'D' && can('inventory.delete_stockissue') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => confirm('Delete this draft?') && d.remove.mutate()}>Delete</Button>}
        {status === 'P' && can('inventory.cancel_stockissue') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel</Button>}
      </PageHeader>
      <ErrorBanner error={d.error} />
      {status === 'X' && <Notice tone="error" className="mb-4">Cancelled: {form.cancel_reason}. The stock was put back.</Notice>}
      {status === 'P' && <Notice tone="success" className="mb-4">Posted. The quantities below have been taken out of stock.</Notice>}
      <Card title="Issue">
        <FormGrid as="fieldset" disabled={!editable}>
          <Field label="Date" required error={err('date')}><TextInput type="date" value={form.date ?? ''} onChange={(v) => set({ date: v })} /></Field>
          <Field label="Reason" required><Select value={form.reason ?? 'SCRAP'} onChange={(v) => set({ reason: v })} options={REASONS} /></Field>
          <Field label="Party" hint="Leave empty when it is not a customer or supplier" error={err('party')}>
            <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => set({ party: pid })} disabled={!editable} />
          </Field>
          <Field label="Given to" hint="Person or department" error={err('issued_to')}><TextInput value={form.issued_to ?? ''} onChange={(v) => set({ issued_to: v })} maxLength={100} /></Field>
          <Field label="Vehicle no."><TextInput value={form.vehicle_no ?? ''} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} maxLength={15} /></Field>
          <Field label="Remarks" wide><TextInput value={form.remarks ?? ''} onChange={(v) => set({ remarks: v })} maxLength={300} /></Field>
        </FormGrid>
      </Card>
      <Card title="Items" className="mt-4" flush
        actions={editable && !isPhone && <Button icon={RiAddLine} onClick={() => set({ lines: [...lines, blankLine()] })}>Add item</Button>}>
        <div className="p-2">
          {err('lines') && <Notice tone="error" className="m-2">{err('lines')}</Notice>}
          {isPhone ? (
            <IssuePhoneLines lines={lines} editable={editable} open={openLine} setOpen={setOpenLine} setLine={setLine}
              add={() => { set({ lines: [...lines, blankLine()] }); setOpenLine({ i: lines.length, isNew: true }) }}
              remove={(i) => set({ lines: lines.filter((_, j) => j !== i) })} />
          ) : (
          <Table dense>
            <thead><tr><Th>Item</Th><Th>From store</Th><Th align="right">Quantity</Th><Th align="right">Rate</Th><Th>Remarks</Th><Th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <Td className="min-w-64"><Lookup<Item> endpoint="/masters/items/" value={l.item} display={(it) => `${it.code} - ${it.name}`} onChange={(v) => setLine(i, { item: v })} disabled={!editable} aria-label="Item" /></Td>
                  <Td className="min-w-40"><Lookup<Location> endpoint="/masters/locations/" value={l.location} display={(x) => `${x.code} - ${x.name}`} onChange={(v) => setLine(i, { location: v })} disabled={!editable} aria-label="Store" /></Td>
                  <Td align="right"><TextInput className="w-28" align="right" inputMode="decimal" value={l.qty} onChange={(v) => setLine(i, { qty: v })} disabled={!editable} aria-label="Quantity" /></Td>
                  <Td align="right"><TextInput className="w-28" align="right" inputMode="decimal" value={l.rate} onChange={(v) => setLine(i, { rate: v })} disabled={!editable} aria-label="Rate" /></Td>
                  <Td><TextInput value={l.remarks} onChange={(v) => setLine(i, { remarks: v })} disabled={!editable} aria-label="Remarks" maxLength={200} /></Td>
                  <Td>{editable && lines.length > 1 && <IconButton icon={RiDeleteBinLine} label="Remove line" onClick={() => set({ lines: lines.filter((_, j) => j !== i) })} />}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          )}
        </div>
      </Card>
      <HintText className="mt-3">Posting takes the quantities out of stock. For customers' job work parts that are scrapped, also note it on the challan so the customer agrees the balance.</HintText>
      {cancelling && <ReasonDialog title={`Cancel issue ${form.number}`} busy={d.act.isPending} onClose={() => setCancelling(false)}
        onSubmit={(reason) => d.act.mutate({ action: 'cancel', body: { reason } }, { onSuccess: () => setCancelling(false) })} />}
    </div>
  )
}

// ---------------------------------------------------------------- item merging

const MERGE_COLUMNS: GridColumn<Merge>[] = [
  { key: 'number', label: 'Number', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="text-text-sub-600">{date(r.date)}</span> },
  { key: 'from_item', label: 'From item', width: 160, filter: 'text', cell: (r) => <span title={r.from_item_name}>{r.from_item_code}</span>, text: (r) => r.from_item_code },
  { key: 'to_item', label: 'Into item', width: 160, filter: 'text', cell: (r) => <span title={r.to_item_name}>{r.to_item_code}</span>, text: (r) => r.to_item_code },
  { key: 'location', label: 'Store', width: 100, filter: 'text', cell: (r) => r.location_code },
  { key: 'qty', label: 'Quantity', width: 120, align: 'right', filter: 'number', text: (r) => r.qty, cell: (r) => `${qty(r.qty)} ${r.uom}` },
  { key: 'status', label: 'Status', width: 120, filter: { options: STATUS }, text: (r) => r.status_display,
    cell: (r) => <StatusBadge status={r.status} label={r.status_display.toLowerCase()} /> },
]

export function MergeList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(MERGE_COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) =>
    api<Page<Merge>>(`/inventory/item-merges/${qs({ ...grid.params, page: p, page_size: n })}`, { allUnits: true })
  // Phones show the list as cards that load 30 at a time, with their own search box.
  const isPhone = useIsPhone()
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<Merge>('/inventory/item-merges/', { search: debounced }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/inventory/item-merges', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('inventory.add_itemmerge')
    ? [{ label: 'New merge', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/gate/item-merges/new') }] : []
  return (
    <div>
      <PageHeader title="Item merging" code="S3020" icon={RiMergeCellsHorizontal} description="Move stock from one item code to another, for example when the same part was opened under two codes.">
        {isPhone && can('inventory.add_itemmerge') && <ButtonLink tone="primary" icon={RiAddLine} to="/gate/item-merges/new">New merge</ButtonLink>}
      </PageHeader>
      {isPhone ? (
        <>
          <ErrorBanner error={cards.error} />
          <TextInput icon={RiSearchLine} className="mb-3 w-full" placeholder="Number or item code" aria-label="Search" value={search} onChange={setSearch} />
          <CardList list={cards} noun="merges" getKey={(r) => r.id} empty="No merges yet." onOpen={(r) => navigate(`/gate/item-merges/${r.id}`)}
            render={(r) => (
              <ListCard title={`${r.from_item_code} → ${r.to_item_code}`} right={`${qty(r.qty)} ${r.uom}`} subtitle={`${r.number || 'Draft'} · store ${r.location_code}`}
                meta={date(r.date)} status={<StatusBadge status={r.status} label={r.status_display.toLowerCase()} />} />
            )} />
        </>
      ) : (
      <DataGrid listKey="item-merges" title="Item merging" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/gate/item-merges/${r.id}`)} actions={actions} noun="merges"
        onRefresh={() => void list.refetch()} empty="No merges match. Clear a filter." />
      )}
    </div>
  )
}

export function MergeEditor() {
  const { id } = useParams()
  const { can } = useSession()
  const series = useSeries('IM')
  const d = useDoc<Merge>('/inventory/item-merges', '/gate/item-merges', id, { date: today(), from_item: null, to_item: null, location: null, qty: '', retire_from_item: false, remarks: '' })
  const { form, setForm, status } = d
  const [cancelling, setCancelling] = useState(false)
  const editable = status === 'D' && can('inventory.change_itemmerge')
  const set = (patch: Partial<Merge>) => setForm((f) => ({ ...f, ...patch }))
  const err = (name: string) => fieldError(d.save.error, name)
  const stock = useQuery({
    queryKey: ['stock-summary', form.from_item, form.location],
    queryFn: () => api<{ balance: string; uom: string }[]>(`/inventory/stock-summary/${qs({ item: form.from_item, location: form.location, owner: 'own' })}`),
    enabled: !!form.from_item && !!form.location && status === 'D',
  })
  if (!d.isNew && d.doc.isLoading) return <Loading />
  const body = () => ({
    series: form.series ?? defaultSeriesId(series.data, form.date) ?? null, date: form.date, from_item: form.from_item, to_item: form.to_item, location: form.location,
    qty: form.qty || '0', retire_from_item: !!form.retire_from_item, remarks: form.remarks,
  })
  const available = stock.data?.[0]
  return (
    <div>
      <PageHeader title={d.isNew ? 'New item merge' : `Item merging ${form.number ?? ''}`} code="S3020" icon={RiMergeCellsHorizontal}
        badge={!d.isNew && <StatusBadge status={status} label={(form.status_display ?? '').toLowerCase()} />}>
        <ButtonLink icon={RiArrowLeftLine} to="/gate/item-merges">Back</ButtonLink>
        {editable && <Button icon={RiSaveLine} tone={d.isNew ? 'primary' : 'neutral'} disabled={d.save.isPending} onClick={() => d.save.mutate(body())}>Save</Button>}
        {!d.isNew && status === 'D' && can('inventory.post_itemmerge') && (
          <Button tone="primary" icon={RiCheckLine} disabled={d.act.isPending || d.save.isPending}
            onClick={async () => { await d.save.mutateAsync(body()); d.act.mutate({ action: 'post' }) }}>Post (move the stock)</Button>
        )}
        {!d.isNew && status === 'D' && can('inventory.delete_itemmerge') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => confirm('Delete this draft?') && d.remove.mutate()}>Delete</Button>}
        {status === 'P' && can('inventory.cancel_itemmerge') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel</Button>}
      </PageHeader>
      <ErrorBanner error={d.error} />
      {status === 'X' && <Notice tone="error" className="mb-4">Cancelled: {form.cancel_reason}. The stock was moved back.</Notice>}
      {status === 'P' && <Notice tone="success" className="mb-4">Posted. {qty(form.qty)} moved from {form.from_item_code} to {form.to_item_code}.</Notice>}
      <Card title="Merge">
        <FormGrid as="fieldset" disabled={!editable}>
          <Field label="Date" required error={err('date')}><TextInput type="date" value={form.date ?? ''} onChange={(v) => set({ date: v })} /></Field>
          <Field label="Store" required error={err('location')}>
            <Lookup<Location> endpoint="/masters/locations/" value={form.location ?? null} display={(x) => `${x.code} - ${x.name}`} onChange={(v) => set({ location: v })} disabled={!editable} />
          </Field>
          <Field label="From item (old code)" required wide error={err('from_item')} hint={available ? `In this store: ${qty(available.balance)} ${available.uom}` : undefined}>
            <Lookup<Item> endpoint="/masters/items/" value={form.from_item ?? null} display={(it) => `${it.code} - ${it.name}`} onChange={(v) => set({ from_item: v })} disabled={!editable} />
          </Field>
          <Field label="Into item (code to keep)" required wide error={err('to_item')}>
            <Lookup<Item> endpoint="/masters/items/" value={form.to_item ?? null} display={(it) => `${it.code} - ${it.name}`} onChange={(v) => set({ to_item: v })} disabled={!editable} />
          </Field>
          <Field label="Quantity" required error={err('qty')}><TextInput align="right" inputMode="decimal" value={form.qty ?? ''} onChange={(v) => set({ qty: v })} /></Field>
          <Field label="Remarks" wide><TextInput value={form.remarks ?? ''} onChange={(v) => set({ remarks: v })} maxLength={300} /></Field>
          <Field label="" full>
            <Checkbox label="Switch the old item code off after merging (only when it has no stock left anywhere)" checked={!!form.retire_from_item} onChange={(v) => set({ retire_from_item: v })} disabled={!editable} />
          </Field>
        </FormGrid>
      </Card>
      <HintText className="mt-3">
        Only stock is moved. Customer challans, orders and old invoices keep the item code they were entered with, so finish or re-enter open
        challans of the old code before switching it off. See the <Link to="/gate/daily-stock-register">daily stock register</Link> for the result.
      </HintText>
      {cancelling && <ReasonDialog title={`Cancel merge ${form.number}`} busy={d.act.isPending} onClose={() => setCancelling(false)}
        onSubmit={(reason) => d.act.mutate({ action: 'cancel', body: { reason } }, { onSuccess: () => setCancelling(false) })} />}
    </div>
  )
}

/** Issue lines on a phone: a card per item; a tap opens item, store, quantity, rate and remarks in a sheet. */
function IssuePhoneLines({ lines, editable, open, setOpen, setLine, add, remove }: {
  lines: IssueLine[]; editable: boolean; open: { i: number; isNew: boolean } | null; setOpen: (v: { i: number; isNew: boolean } | null) => void
  setLine: (i: number, patch: Partial<IssueLine>) => void; add: () => void; remove: (i: number) => void
}) {
  const l = open ? lines[open.i] : undefined
  const close = () => {
    if (open?.isNew && l && !l.item) remove(open.i)
    setOpen(null)
  }
  return (
    <div className="px-1 pt-1">
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ i }) => i} empty="No items yet."
        onOpen={editable ? ({ i }) => setOpen({ i, isNew: false }) : undefined}
        render={({ x }) => (
          <ListCard title={x.item_code || (x.item ? 'Item' : <span className="text-text-sub-600">Pick an item</span>)} right={x.qty ? `${qty(x.qty)} ${x.uom ?? ''}` : undefined}
            subtitle={x.item_name} meta={x.remarks || undefined} />
        )} />
      {editable && (
        <button type="button" onClick={add}
          className="mt-3 flex min-h-12 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stroke-sub-300 text-label-md text-text-sub-600 active:bg-primary-alpha-10 active:text-primary-base">
          <RiAddLine className="size-5" aria-hidden /> Add item
        </button>
      )}
      <Sheet open={Boolean(l)} onClose={close} icon={RiLogoutBoxRLine} title={open?.isNew ? 'New item' : l?.item_code || 'Item'}
        footer={l && (
          <>
            {lines.length > 1 && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { remove(open!.i); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && open && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Item">
              <Lookup<Item> endpoint="/masters/items/" size="medium" value={l.item} display={(it) => `${it.code} - ${it.name}`} aria-label="Item"
                onChange={(v, rec) => setLine(open.i, { item: v, item_code: rec?.code, item_name: rec?.name, uom: rec?.uom_code })} />
            </Field>
            <Field label="From store">
              <Lookup<Location> endpoint="/masters/locations/" size="medium" value={l.location} display={(x) => `${x.code} - ${x.name}`} aria-label="Store"
                onChange={(v) => setLine(open.i, { location: v })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Quantity"><TextInput size="medium" align="right" inputMode="decimal" value={l.qty} onChange={(v) => setLine(open.i, { qty: v })} /></Field>
              <Field label="Rate (₹)"><TextInput size="medium" align="right" inputMode="decimal" value={l.rate} onChange={(v) => setLine(open.i, { rate: v })} /></Field>
            </div>
            <Field label="Remarks"><TextInput size="medium" value={l.remarks} maxLength={200} onChange={(v) => setLine(open.i, { remarks: v })} /></Field>
          </div>
        )}
      </Sheet>
    </div>
  )
}
