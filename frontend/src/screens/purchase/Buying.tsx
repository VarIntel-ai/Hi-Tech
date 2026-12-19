import { ShareMenu } from '../../components/ShareMenu'
import {
  RiAddLine, RiArrowGoBackLine, RiArrowLeftLine, RiCheckLine, RiCloseCircleLine, RiDeleteBinLine, RiFileList3Line, RiSaveLine,
  RiShieldCheckLine, RiShoppingBag3Line, RiStopCircleLine, RiTruckLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page, fromThisUnit } from '../../api/client'
import type { Department, Item, Location, NumberSeries, Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import { AddLineButton, Sheet, useLineSheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FilterBar, FormGrid, HintText, IconButton, Loading, Modal,
  Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Th, Tr, useFilters, useDebounced,
} from '../../components/ui'
import { date, money, qty, today } from '../../format'
import { PhoneFilters, SupplierStrip, sumTax, TotalsList, useParty } from './common'
import { UnitTag } from '../../components/UnitTag'
import { defaultSeriesId } from '../../series'

function useSeries(docType: string) {
  return useQuery({ queryKey: ['/number-series', docType], queryFn: () => api<NumberSeries[]>(`/number-series/?doc_type=${docType}&is_active=true`) })
}

/** Shared save / action / delete plumbing for a document with lines. */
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

// ================================================================= indent

const PRIORITIES = [{ value: 'N', label: 'Normal' }, { value: 'U', label: 'Urgent' }]
const INDENT_STATUS = [{ value: 'D', label: 'Awaiting approval' }, { value: 'A', label: 'Approved' }, { value: 'C', label: 'Closed' }, { value: 'X', label: 'Cancelled' }]

const PURPOSES = [{ value: 'P', label: 'Purchase' }, { value: 'I', label: 'Issue (returnable / repair)' }]

interface IndentLine {
  id?: number; item: number | null; item_code?: string; item_name?: string; uom?: string; qty: string; rate?: string; required_by: string | null; purpose: string
  ordered_qty?: string; issued_qty?: string
}
interface DocRef { id: number; number: string; date: string; party_name: string; status: string }
interface Indent {
  id: number; series: number | null; number: string; date: string; purpose: string; purpose_display: string
  department: number | null; department_code: string; department_name: string; location: number | null; location_code: string
  requested_by_name: string; required_by: string | null
  priority: string; priority_display: string; remarks: string; status: string; status_display: string; approved_by_name: string; cancel_reason: string
  created_by_name: string; orders: DocRef[]; issues: DocRef[]; lines: IndentLine[]
}
interface PendingIndentLine {
  indent_line: number; indent: number; indent_number: string; indent_date: string; department: string; priority: string; item: number; item_code: string
  item_name: string; uom: string; qty: string; ordered_qty: string; balance_qty: string; required_by: string | null; overdue: boolean; purpose: string
  stock: string; last_rate: string
}

const INDENT_COLUMNS: GridColumn<Indent>[] = [
  { key: 'number', label: 'Number', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="text-text-sub-600">{date(r.date)}</span> },
  { key: 'purpose', label: 'For', width: 130, filter: { options: PURPOSES }, text: (r) => r.purpose_display,
    cell: (r) => (r.purpose === 'I' ? <StatusBadge status="D" label="issue" /> : 'Purchase') },
  { key: 'department', label: 'Department', width: 160, filter: 'text', text: (r) => r.department_name, cell: (r) => r.department_name },
  { key: 'asked_by', label: 'Asked by', width: 150, filter: 'text', cell: (r) => r.requested_by_name },
  { key: 'items', label: 'Items', width: 240, filter: 'text', sortable: false, cell: (r) => r.lines.map((l) => l.item_code).join(', ') },
  { key: 'needed_by', label: 'Needed by', width: 110, filter: 'date', text: (r) => date(r.required_by), cell: (r) => date(r.required_by) },
  { key: 'priority', label: 'Priority', width: 100, filter: { options: PRIORITIES }, text: (r) => r.priority_display,
    cell: (r) => (r.priority === 'U' ? <StatusBadge status="X" label="urgent" /> : 'Normal') },
  { key: 'status', label: 'Status', width: 150, filter: { options: INDENT_STATUS }, text: (r) => r.status_display,
    cell: (r) => <StatusBadge status={r.status === 'A' ? 'P' : r.status} label={r.status_display.toLowerCase()} /> },
]

export function IndentList() {
  return useIsPhone() ? <IndentListPhone /> : <IndentListGrid />
}

function IndentListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(INDENT_COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) =>
    api<Page<Indent>>(`/purchase/indents/${qs({ ...grid.params, page: p, page_size: n, ordering: '-date' })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/purchase/indents', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = [
    ...(can('purchase.view_purchaseorder') ? [{ label: 'Pending indents', icon: RiShoppingBag3Line, onClick: () => navigate('/purchase/pending-indents') }] : []),
    ...(can('purchase.add_indent') ? [{ label: 'New indent', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/purchase/indents/new') }] : []),
  ]
  return (
    <div>
      <PageHeader title="Indents" code="S2001" icon={RiFileList3Line}
        description="A department asks for material. Once approved, purchase makes orders from it (or, for an issue requisition, the store sends it out on a returnable issue); it closes when everything is ordered or issued." />
      <DataGrid listKey="purchase-indents" title="Indents" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/indents/${r.id}`)} actions={actions} noun="indents"
        onRefresh={() => void list.refetch()} empty="No indents match." />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function IndentListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<Indent>('/purchase/indents/', { search: debounced, status, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader title="Indents" code="S2001" icon={RiFileList3Line}
        description="A department asks for material. Once approved, purchase makes orders from it (or, for an issue requisition, the store sends it out on a returnable issue); it closes when everything is ordered or issued.">
        {can('purchase.view_purchaseorder') && <ButtonLink icon={RiShoppingBag3Line} to="/purchase/pending-indents">Pending indents</ButtonLink>}
        {can('purchase.add_indent') && <ButtonLink tone="primary" icon={RiAddLine} to="/purchase/indents/new">New indent</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="Number, department, item" status={status} onStatus={setStatus} statuses={INDENT_STATUS} statusPlaceholder="All" />
      <CardList list={cards} noun="indents" getKey={(r) => r.id} empty="No indents yet." onOpen={(r) => navigate(`/purchase/indents/${r.id}`)}
        render={(r) => (
          <ListCard title={r.number} right={r.priority === 'U' ? <StatusBadge status="X" label="urgent" /> : undefined}
            subtitle={[r.department, r.requested_by_name].filter(Boolean).join(' · ')}
            meta={[date(r.date), r.required_by && `needed by ${date(r.required_by)}`, r.lines.map((l) => l.item_code).join(', ')].filter(Boolean).join(' · ')}
            status={<StatusBadge status={r.status === 'A' ? 'P' : r.status} label={r.status_display.toLowerCase()} />} />
        )} />
    </div>
  )
}

const blankIndentLine = (): IndentLine => ({ item: null, qty: '', rate: '0', required_by: null, purpose: '' })

export function IndentEditor() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { can } = useSession()
  const series = useSeries('IN')
  const d = useDoc<Indent>('/purchase/indents', '/purchase/indents', id, {
    date: today(), purpose: 'P', department: null, location: null, requested_by_name: '', required_by: null, priority: 'N', remarks: '', lines: [blankIndentLine()],
  })
  const { form, setForm, status } = d
  const forIssue = form.purpose === 'I'
  const [closing, setClosing] = useState<'' | 'cancel' | 'close'>('')
  const lines = form.lines ?? []
  const editable = status === 'D' && (d.isNew ? can('purchase.add_indent') : can('purchase.change_indent'))
  const set = (patch: Partial<Indent>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<IndentLine>) => set({ lines: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const err = (name: string) => fieldError(d.save.error, name)
  const isPhone = useIsPhone()

  if (!d.isNew && d.doc.isLoading) return <Loading />
  const body = () => ({
    series: form.series ?? defaultSeriesId(series.data, form.date) ?? null, date: form.date, purpose: form.purpose ?? 'P', department: form.department ?? null,
    location: forIssue ? form.location ?? null : null, requested_by_name: form.requested_by_name,
    required_by: form.required_by || null, priority: form.priority, remarks: form.remarks,
    lines: lines.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty || '0', rate: forIssue ? l.rate || '0' : '0', required_by: l.required_by || null, purpose: l.purpose })),
  })
  return (
    <div>
      <PageHeader title={d.isNew ? 'New indent' : `Indent ${form.number ?? ''}`} code="S2001" icon={RiFileList3Line}
        badge={!d.isNew && <StatusBadge status={status === 'A' ? 'P' : status} label={(form.status_display ?? '').toLowerCase()} />}>
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/indents">Back</ButtonLink>
        {editable && <Button icon={RiSaveLine} tone={d.isNew ? 'primary' : 'neutral'} disabled={d.save.isPending} onClick={() => d.save.mutate(body())}>Save</Button>}
        {!d.isNew && status === 'D' && can('purchase.approve_indent') && (
          <Button tone="primary" icon={RiCheckLine} disabled={d.act.isPending || d.save.isPending}
            onClick={async () => { if (editable) await d.save.mutateAsync(body()); d.act.mutate({ action: 'approve' }) }}>Approve</Button>
        )}
        {status === 'A' && !forIssue && can('purchase.add_purchaseorder') && <ButtonLink tone="primary" icon={RiShoppingBag3Line} to="/purchase/pending-indents">Make purchase order</ButtonLink>}
        {status === 'A' && forIssue && can('inventory.add_returnableissue') && <ButtonLink tone="primary" icon={RiTruckLine} to={`/gate/returnable-issues/new?indent=${form.id}`}>Make returnable issue</ButtonLink>}
        {!d.isNew && status === 'D' && can('purchase.delete_indent') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => confirm('Delete this indent?') && d.remove.mutate()}>Delete</Button>}
        {status === 'A' && can('purchase.cancel_indent') && <Button icon={RiStopCircleLine} onClick={() => setClosing('close')}>Close (stop ordering)</Button>}
        {(status === 'D' || (status === 'A' && !(form.orders ?? []).length && !(form.issues ?? []).length)) && !d.isNew && can('purchase.cancel_indent') &&
          <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setClosing('cancel')}>Cancel</Button>}
      </PageHeader>
      <ErrorBanner error={d.error} />
      {status === 'X' && <Notice tone="error" className="mb-4">Cancelled: {form.cancel_reason}</Notice>}
      {status === 'C' && <Notice tone="success" className="mb-4">Closed{form.cancel_reason ? `: ${form.cancel_reason}` : ' — everything on it has been ordered'}.</Notice>}
      {status === 'A' && <Notice tone="information" className="mb-4">Approved{form.approved_by_name ? ` by ${form.approved_by_name}` : ''}. {forIssue ? 'The store can now send it out on a returnable issue.' : 'Purchase can now order it.'}</Notice>}
      <Card title="Indent">
        <FormGrid as="fieldset" disabled={!editable}>
          <Field label="Date" required error={err('date')}><TextInput type="date" value={form.date ?? ''} onChange={(v) => set({ date: v })} /></Field>
          <Field label="For" hint={forIssue ? 'Material the store sends out and gets back (sandblasting, repair)' : 'Material to be bought'}>
            <Select value={form.purpose ?? 'P'} onChange={(v) => set({ purpose: v })} options={PURPOSES} />
          </Field>
          <Field label="Department" required error={err('department')}>
            <Lookup<Department> endpoint="/masters/departments/" value={form.department ?? null} display={(x) => `${x.code} - ${x.name}`}
              onChange={(v) => set({ department: v })} disabled={!editable} params={{ is_active: 'true' }} />
          </Field>
          {forIssue && (
            <Field label="Issue from store" error={err('location')}>
              <Lookup<Location> endpoint="/masters/locations/" value={form.location ?? null} display={(x) => `${x.code} - ${x.name}`} onChange={(v) => set({ location: v })} disabled={!editable} />
            </Field>
          )}
          <Field label="Asked by" error={err('requested_by_name')}><TextInput value={form.requested_by_name ?? ''} onChange={(v) => set({ requested_by_name: v })} maxLength={60} /></Field>
          <Field label="Needed by" error={err('required_by')}><TextInput type="date" value={form.required_by ?? ''} onChange={(v) => set({ required_by: v || null })} /></Field>
          <Field label="Priority"><Select value={form.priority ?? 'N'} onChange={(v) => set({ priority: v })} options={PRIORITIES} /></Field>
          <Field label="Remarks" wide><TextInput value={form.remarks ?? ''} onChange={(v) => set({ remarks: v })} maxLength={300} /></Field>
        </FormGrid>
      </Card>
      <Card title="Items" className="mt-4" flush actions={editable && !isPhone && <Button icon={RiAddLine} onClick={() => set({ lines: [...lines, blankIndentLine()] })}>Add item</Button>}>
        <div className="p-2">
          {err('lines') && <Notice tone="error" className="m-2">{err('lines')}</Notice>}
          {isPhone ? (
            <IndentPhoneLines lines={lines} editable={editable} showOrdered={!d.isNew && status !== 'D'} setLine={setLine}
              removeLine={(i) => setForm((f) => ({ ...f, lines: (f.lines ?? []).filter((_, j) => j !== i) }))}
              addLine={() => { setForm((f) => ({ ...f, lines: [...(f.lines ?? []), blankIndentLine()] })); return lines.length }} />
          ) : (
          <Table dense>
            <thead><tr><Th>Item</Th><Th align="right">Quantity</Th>{forIssue && <Th align="right">Value per unit</Th>}<Th>Needed by</Th><Th>Purpose</Th>
              {!d.isNew && status !== 'D' && <Th align="right">{forIssue ? 'Issued' : 'Ordered'}</Th>}<Th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <Td className="min-w-72"><Lookup<Item> endpoint="/masters/items/" value={l.item} display={(it) => `${it.code} - ${it.name}`} onChange={(v) => setLine(i, { item: v })} disabled={!editable} aria-label="Item" /></Td>
                  <Td align="right"><TextInput className="w-28" align="right" inputMode="decimal" value={l.qty} onChange={(v) => setLine(i, { qty: v })} disabled={!editable} aria-label="Quantity" suffix={l.uom} /></Td>
                  {forIssue && <Td align="right"><TextInput className="w-28" align="right" inputMode="decimal" value={l.rate ?? ''} onChange={(v) => setLine(i, { rate: v })} disabled={!editable} aria-label="Value per unit" /></Td>}
                  <Td><TextInput type="date" className="w-40" value={l.required_by ?? ''} onChange={(v) => setLine(i, { required_by: v || null })} disabled={!editable} aria-label="Needed by" /></Td>
                  <Td><TextInput value={l.purpose} onChange={(v) => setLine(i, { purpose: v })} disabled={!editable} aria-label="Purpose" maxLength={200} /></Td>
                  {!d.isNew && status !== 'D' && <Td align="right" className="tabular-nums">{qty(forIssue ? l.issued_qty : l.ordered_qty)}</Td>}
                  <Td>{editable && lines.length > 1 && <IconButton icon={RiDeleteBinLine} label="Remove line" onClick={() => set({ lines: lines.filter((_, j) => j !== i) })} />}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          )}
        </div>
      </Card>
      {(form.orders ?? []).length > 0 && (
        <Card title="Purchase orders made from this indent" className="mt-4" flush>
          <div className="p-2">
            {isPhone ? (
              <Cards items={form.orders!} getKey={(o) => o.id} onOpen={(o) => navigate(`/purchase/orders/${o.id}`)}
                render={(o) => <ListCard title={o.number} subtitle={o.party_name} meta={date(o.date)} status={<StatusBadge status={o.status} />} />} />
            ) : (
            <Table dense>
              <thead><tr><Th>Order</Th><Th>Date</Th><Th>Supplier</Th><Th>Status</Th></tr></thead>
              <tbody>
                {form.orders!.map((o) => (
                  <tr key={o.id}><Td strong><Link to={`/purchase/orders/${o.id}`}>{o.number}</Link></Td><Td>{date(o.date)}</Td><Td>{o.party_name}</Td><Td><StatusBadge status={o.status} /></Td></tr>
                ))}
              </tbody>
            </Table>
            )}
          </div>
        </Card>
      )}
      {(form.issues ?? []).length > 0 && (
        <Card title="Returnable issues made from this requisition" className="mt-4" flush>
          <div className="p-2">
            <Table dense>
              <thead><tr><Th>Issue</Th><Th>Date</Th><Th>Sent to</Th><Th>Status</Th></tr></thead>
              <tbody>
                {form.issues!.map((o) => (
                  <tr key={o.id}><Td strong><Link to={`/gate/returnable-issues/${o.id}`}>{o.number}</Link></Td><Td>{date(o.date)}</Td><Td>{o.party_name}</Td><Td><StatusBadge status={o.status} /></Td></tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
      {closing && <ReasonDialog title={closing === 'close' ? `Close indent ${form.number}` : `Cancel indent ${form.number}`} busy={d.act.isPending}
        onClose={() => setClosing('')} onSubmit={(reason) => d.act.mutate({ action: closing, body: { reason } }, { onSuccess: () => setClosing('') })} />}
    </div>
  )
}

/** Indent lines on a phone: a card per item; a tap opens the item, quantity, date and purpose in a sheet. */
function IndentPhoneLines({ lines, editable, showOrdered, setLine, removeLine, addLine }: {
  lines: IndentLine[]; editable: boolean; showOrdered: boolean
  setLine: (i: number, patch: Partial<IndentLine>) => void; removeLine: (i: number) => void; addLine: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.item, removeLine)
  const at = open?.i ?? -1
  const l = at >= 0 ? lines[at] : undefined
  return (
    <div className="px-1 pt-1">
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ x, i }) => x.id ?? `n${i}`} empty="No items yet."
        onOpen={editable ? ({ i }) => setOpen({ i, isNew: false }) : undefined}
        render={({ x }) => (
          <ListCard title={x.item ? (x.item_code || 'Item picked') : <span className="text-text-sub-600">Pick an item</span>}
            right={x.qty ? `${qty(x.qty)} ${x.uom ?? ''}` : undefined}
            subtitle={x.item ? x.item_name : 'Tap to choose the item'}
            meta={[x.required_by && `needed by ${date(x.required_by)}`, x.purpose].filter(Boolean).join(' · ') || undefined}
            status={showOrdered ? <span className="text-label-sm text-text-sub-600">Ordered {qty(x.ordered_qty ?? 0)}</span> : undefined} />
        )} />
      {editable && <AddLineButton label="Add item" onClick={() => setOpen({ i: addLine(), isNew: true })} />}
      <Sheet open={Boolean(l)} onClose={close} icon={RiFileList3Line} title={l ? (open?.isNew ? 'New item' : `Item ${at + 1}`) : ''}
        footer={l && (
          <>
            {lines.length > 1 && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(at); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Item">
              <Lookup<Item> endpoint="/masters/items/" value={l.item} size="medium" display={(it) => `${it.code} - ${it.name}`} aria-label="Item"
                onChange={(v, rec) => setLine(at, { item: v, item_code: rec?.code, item_name: rec?.name, uom: rec?.uom_code })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={l.uom ? `Quantity (${l.uom})` : 'Quantity'}>
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.qty} onChange={(v) => setLine(at, { qty: v })} />
              </Field>
              <Field label="Needed by">
                <TextInput size="medium" type="date" value={l.required_by ?? ''} onChange={(v) => setLine(at, { required_by: v || null })} />
              </Field>
            </div>
            <Field label="Purpose"><TextInput size="medium" value={l.purpose} maxLength={200} onChange={(v) => setLine(at, { purpose: v })} /></Field>
          </div>
        )}
      </Sheet>
    </div>
  )
}

/** Approved indent lines still to be ordered; pick some and a supplier to make a draft purchase order. */
export function PendingIndents() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [picked, setPicked] = useState<Record<number, string>>({})
  const [party, setParty] = useState<number | null>(null)
  const f = useFilters({ department: '' })
  const department = f.applied.department
  const series = useSeries('PO')
  const pending = useQuery({
    queryKey: ['/purchase/indents/pending-lines', department],
    queryFn: () => api<PendingIndentLine[]>(`/purchase/indents/pending-lines/${qs({ department })}`, { oneUnit: true }),
  })
  const make = useMutation({
    mutationFn: () => api<{ id: number }>('/purchase/indents/make-order/', {
      method: 'POST',
      json: { party, series: defaultSeriesId(series.data, today()), date: today(), lines: Object.entries(picked).map(([k, v]) => ({ indent_line: Number(k), qty: v })) },
    }),
    onSuccess: (po) => navigate(`/purchase/orders/${po.id}`),
  })
  const rows = pending.data ?? []
  const count = Object.keys(picked).length
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<PendingIndentLine | null>(null)
  const [draftQty, setDraftQty] = useState('')
  const openPending = (r: PendingIndentLine) => { setOpenLine(r); setDraftQty(picked[r.indent_line] ?? r.balance_qty) }
  if (isPhone) return (
    <div>
      <PageHeader title="Pending indents" code="S2002" icon={RiShoppingBag3Line}
        description="Approved indents not yet fully ordered. Tap the items one supplier will supply, then make a draft purchase order.">
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/indents">Indents</ButtonLink>
      </PageHeader>
      <ErrorBanner error={pending.error ?? make.error} />
      <div className="mb-3 flex flex-col gap-2">
        <TextInput className="w-full" placeholder="Department" aria-label="Department" value={department} onChange={(v) => f.apply({ department: v })} />
        {can('purchase.add_purchaseorder') && <Lookup<Party> endpoint="/masters/parties/" params={{ supplier: 'true' }} value={party} placeholder="Supplier for the order"
          display={(p) => `${p.code} - ${p.name}`} onChange={setParty} aria-label="Supplier" />}
      </div>
      {pending.isLoading ? <Loading /> : (
        <Cards items={rows} getKey={(r) => r.indent_line} empty="Nothing waiting to be ordered." picked={(r) => r.indent_line in picked}
          onOpen={can('purchase.add_purchaseorder') ? openPending : undefined}
          render={(r) => (
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                {r.priority === 'U' && <StatusBadge status="X" label="urgent" />}
              </span>
              <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}</span>
              <CardFigures items={[
                ['To order', <span key="v">{qty(r.indent_line in picked ? picked[r.indent_line] : r.balance_qty)} {r.uom}</span>],
                ['In stock', qty(r.stock)],
                ['Last rate', r.last_rate ? `₹${money(r.last_rate)}` : '—'],
              ]} />
              <span className={r.overdue ? 'text-paragraph-xs font-medium text-error-base' : 'text-paragraph-xs text-text-sub-600'}>
                {r.indent_number} · {r.department}{r.required_by ? ` · needed by ${date(r.required_by)}` : ''}
              </span>
            </span>
          )} />
      )}
      {count > 0 && can('purchase.add_purchaseorder') && (
        <div className="sticky bottom-0 z-10 mt-4 flex flex-col gap-1 rounded-2xl bg-bg-white-0 p-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200">
          {!party && <p className="m-0 text-paragraph-sm text-text-sub-600">Pick the supplier above first.</p>}
          <Button tone="primary" icon={RiShoppingBag3Line} disabled={!party || make.isPending} onClick={() => make.mutate()}>Make purchase order from {count} item{count === 1 ? '' : 's'}</Button>
        </div>
      )}
      <HintText className="mt-3">The order opens as a draft: check the rates, then send it for approval as usual. An order can't be approved for more than the indent asked.</HintText>
      <Sheet open={Boolean(openLine)} onClose={() => setOpenLine(null)} icon={RiShoppingBag3Line} title={openLine?.item_code ?? ''}
        footer={openLine && (
          <>
            {openLine.indent_line in picked && <Button onClick={() => { setPicked((p) => { const next = { ...p }; delete next[openLine.indent_line]; return next }); setOpenLine(null) }}>Don't order</Button>}
            <Button tone="primary" icon={RiCheckLine} onClick={() => { setPicked((p) => ({ ...p, [openLine.indent_line]: draftQty })); setOpenLine(null) }}>
              {openLine.indent_line in picked ? 'Done' : 'Order this'}
            </Button>
          </>
        )}>
        {openLine && (
          <div className="flex flex-col gap-4 pb-2">
            <p className="m-0 text-paragraph-md text-text-sub-600">{openLine.item_name}<br />Indent {openLine.indent_number}: asked {qty(openLine.qty)}, ordered {qty(openLine.ordered_qty)} {openLine.uom}</p>
            <Field label={`Quantity to order (${openLine.uom})`}>
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any"
                value={draftQty} onChange={setDraftQty} />
            </Field>
          </div>
        )}
      </Sheet>
    </div>
  )
  return (
    <div>
      <PageHeader title="Pending indents" code="S2002" icon={RiShoppingBag3Line}
        description="Approved indents not yet fully ordered. Tick the lines one supplier will supply and make a draft purchase order; rates come from the last order.">
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/indents">Indents</ButtonLink>
      </PageHeader>
      <ErrorBanner error={pending.error ?? make.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty} extra={can('purchase.add_purchaseorder') && <>
          <div className="w-80"><Lookup<Party> endpoint="/masters/parties/" params={{ supplier: 'true' }} value={party} placeholder="Supplier for the order"
            display={(p) => `${p.code} - ${p.name}`} onChange={setParty} aria-label="Supplier" /></div>
          <Button tone="primary" icon={RiShoppingBag3Line} disabled={!party || !count || make.isPending} onClick={() => make.mutate()}>
            Make purchase order{count ? ` (${count})` : ''}
          </Button>
        </>}>
          <TextInput className="w-56" placeholder="Department" aria-label="Department" value={f.draft.department} onChange={f.set('department')} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th /><Th>Indent</Th><Th>Department</Th><Th>Item</Th><Th align="right">Asked</Th><Th align="right">Ordered</Th><Th align="right">To order</Th><Th align="right">In stock</Th><Th align="right">Last rate</Th><Th>Needed by</Th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const on = r.indent_line in picked
                return (
                  <Tr key={r.indent_line} selected={on}>
                    <Td><Checkbox label="" checked={on} onChange={(v) => setPicked((p) => {
                      const next = { ...p }
                      if (v) next[r.indent_line] = r.balance_qty; else delete next[r.indent_line]
                      return next
                    })} /></Td>
                    <Td strong className="whitespace-nowrap"><Link to={`/purchase/indents/${r.indent}`}>{r.indent_number}</Link><UnitTag row={r} className="ml-1.5" />{r.priority === 'U' && <span className="ml-2"><StatusBadge status="X" label="urgent" /></span>}</Td>
                    <Td>{r.department}</Td>
                    <Td>{r.item_code} <span className="text-paragraph-xs text-text-sub-600">{r.item_name}</span></Td>
                    <Td align="right" className="tabular-nums">{qty(r.qty)} {r.uom}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.ordered_qty)}</Td>
                    <Td align="right">{on
                      ? <TextInput className="ml-auto w-24" align="right" inputMode="decimal" value={picked[r.indent_line]} onChange={(v) => setPicked((p) => ({ ...p, [r.indent_line]: v }))} aria-label="Quantity to order" />
                      : <span className="tabular-nums">{qty(r.balance_qty)}</span>}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.stock)}</Td>
                    <Td align="right" className="tabular-nums">{r.last_rate ? money(r.last_rate) : '—'}</Td>
                    <Td className={r.overdue ? 'whitespace-nowrap font-medium text-error-base' : 'whitespace-nowrap'}>{date(r.required_by)}</Td>
                  </Tr>
                )
              })}
              {!pending.isLoading && rows.length === 0 && <EmptyRow colSpan={10} icon={RiShoppingBag3Line}>Nothing waiting to be ordered.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      <HintText className="mt-3">The order opens as a draft: check the rates, then send it for approval as usual. An order can't be approved for more than the indent asked.</HintText>
    </div>
  )
}

// ================================================================= incoming inspection

interface PendingIncoming {
  mrn_line: number; receipt: number; receipt_number: string; receipt_date: string; party_name: string; item_code: string; item_name: string; uom: string
  received_qty: string; pending_qty: string; store: string; qc_store: string; age_days: number
}
interface Inspection {
  id: number; receipt: number; receipt_number: string; party_name: string; item_code: string; item_name: string; date: string; accepted_qty: string
  rejected_qty: string; reject_reason_name: string; report_no: string; remarks: string; status: string; status_display: string; inspected_by_name: string
}

const INSPECTION_STATUS = [{ value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]

const INSPECTION_COLUMNS: GridColumn<Inspection>[] = [
  { key: 'date', label: 'Date', width: 110, fixed: true, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
  { key: 'receipt', label: 'Receipt', width: 140, filter: 'text', text: (r) => r.receipt_number,
    cell: (r) => <span className="font-medium text-text-strong-950">{r.receipt_number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'party', label: 'Supplier', width: 220, filter: 'text', cell: (r) => r.party_name },
  { key: 'item', label: 'Item', width: 140, filter: 'text', cell: (r) => r.item_code },
  { key: 'accepted', label: 'Accepted', width: 100, align: 'right', filter: 'number', text: (r) => r.accepted_qty, cell: (r) => qty(r.accepted_qty) },
  { key: 'rejected', label: 'Rejected', width: 100, align: 'right', filter: 'number', text: (r) => r.rejected_qty, cell: (r) => qty(r.rejected_qty) },
  { key: 'reason', label: 'Reason', width: 160, filter: 'text', cell: (r) => r.reject_reason_name },
  { key: 'report', label: 'Report', width: 110, filter: 'text', cell: (r) => r.report_no },
  { key: 'by', label: 'By', width: 110, filter: 'text', cell: (r) => <span className="text-text-sub-600">{r.inspected_by_name}</span>, text: (r) => r.inspected_by_name },
  { key: 'status', label: 'Status', width: 110, filter: { options: INSPECTION_STATUS }, text: (r) => r.status_display,
    cell: (r) => <StatusBadge status={r.status} label={r.status_display.toLowerCase()} /> },
  { key: 'cancel', label: 'Cancel', width: 70, align: 'right', filter: false, text: () => '', cell: (r) => <CancelInspection row={r} /> },
]

/** Per-row "cancel inspection" button inside the done grid. */
function CancelInspection({ row }: { row: Inspection }) {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const cancel = useMutation({
    mutationFn: (id: number) => api(`/purchase/incoming-inspections/${id}/cancel/`, { method: 'POST', json: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['/purchase/incoming-inspections'] }),
    onError: (e) => window.alert(e instanceof Error ? e.message : 'Could not cancel the inspection.'),
  })
  if (row.status !== 'P' || !can('purchase.cancel_incominginspection')) return null
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <IconButton icon={RiCloseCircleLine} label="Cancel inspection" disabled={cancel.isPending}
        onClick={() => confirm('Cancel this inspection? The quantity goes back to the QC store.') && cancel.mutate(row.id)} />
    </span>
  )
}

export function IncomingInspections() {
  return useIsPhone() ? <IncomingInspectionsPhone /> : <IncomingInspectionsGrid />
}

/** On a phone: what waits for inspection, then the inspections done, as cards; a done one opens in a sheet. */
function IncomingInspectionsPhone() {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState<PendingIncoming | null>(null)
  const pending = useQuery({ queryKey: ['/purchase/incoming-inspections', 'pending'], queryFn: () => api<PendingIncoming[]>('/purchase/incoming-inspections/pending/', { oneUnit: true }) })
  const rows = pending.data ?? []
  const doneCards = useLoadMore<Inspection>('/purchase/incoming-inspections/', { ordering: '-date' }, true)
  const [openDone, setOpenDone] = useState<Inspection | null>(null)
  const cancel = useMutation({
    mutationFn: (id: number) => api(`/purchase/incoming-inspections/${id}/cancel/`, { method: 'POST', json: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['/purchase/incoming-inspections'] }),
  })
  return (
    <div>
      <PageHeader title="Incoming inspection" code="S3004" icon={RiShieldCheckLine}
        description="Items waiting in the QC store after the receipt. Tap one to inspect it.">
        <ButtonLink icon={RiArrowGoBackLine} to="/purchase/returns/new">Return rejected material</ButtonLink>
      </PageHeader>
      <ErrorBanner error={pending.error ?? cancel.error} />
      <h2 className="mb-2 mt-0 text-label-md text-text-sub-600">Waiting for inspection</h2>
      {pending.isLoading ? <Loading /> : (
        <Cards items={rows} getKey={(r) => r.mrn_line} empty="Nothing waiting for inspection."
          onOpen={can('purchase.add_incominginspection') ? setOpen : undefined}
          render={(r) => (
            <ListCard title={r.item_code} right={`${qty(r.pending_qty)} ${r.uom}`} subtitle={r.party_name}
              meta={`${r.receipt_number} · ${date(r.receipt_date)} · ${r.qc_store} → ${r.store}`}
              status={<span className={r.age_days > 3 ? 'text-label-sm text-error-base' : 'text-label-sm text-text-sub-600'}>{r.age_days} day{r.age_days === 1 ? '' : 's'}</span>} />
          )} />
      )}
      <h2 className="mb-2 mt-6 text-label-md text-text-sub-600">Inspections done</h2>
      <CardList list={doneCards} noun="inspections" getKey={(r) => r.id} empty="No inspections yet." onOpen={setOpenDone}
        render={(r) => (
          <ListCard title={r.item_code} right={`${qty(r.accepted_qty)} ok`} subtitle={r.party_name}
            meta={[date(r.date), r.receipt_number, Number(r.rejected_qty) ? `${qty(r.rejected_qty)} rejected` : '', r.reject_reason_name].filter(Boolean).join(' · ')}
            status={<StatusBadge status={r.status} label={r.status_display.toLowerCase()} />} />
        )} />
      {open && <InspectDialog line={open} onClose={() => setOpen(null)} />}
      <Sheet open={Boolean(openDone)} onClose={() => setOpenDone(null)} icon={RiShieldCheckLine} title={openDone ? `Inspection of ${openDone.item_code}` : ''}
        footer={openDone && (
          <>
            {openDone.status === 'P' && can('purchase.cancel_incominginspection') && (
              <Button tone="danger" icon={RiCloseCircleLine} disabled={cancel.isPending}
                onClick={() => confirm('Cancel this inspection? The quantity goes back to the QC store.') && cancel.mutate(openDone.id, { onSuccess: () => { setOpenDone(null); void doneCards.refresh() } })}>Cancel inspection</Button>
            )}
            <ButtonLink to={`/purchase/receipts/${openDone.receipt}`}>Open receipt</ButtonLink>
          </>
        )}>
        {openDone && (
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 pb-2 text-paragraph-md">
            <dt className="text-text-sub-600">Item</dt><dd className="m-0">{openDone.item_code} {openDone.item_name}</dd>
            <dt className="text-text-sub-600">Receipt</dt><dd className="m-0">{openDone.receipt_number} · {openDone.party_name}</dd>
            <dt className="text-text-sub-600">Date</dt><dd className="m-0">{date(openDone.date)}</dd>
            <dt className="text-text-sub-600">Accepted</dt><dd className="m-0 tabular-nums">{qty(openDone.accepted_qty)}</dd>
            <dt className="text-text-sub-600">Rejected</dt><dd className="m-0 tabular-nums">{qty(openDone.rejected_qty)}{openDone.reject_reason_name ? ` · ${openDone.reject_reason_name}` : ''}</dd>
            {openDone.report_no && <><dt className="text-text-sub-600">Report</dt><dd className="m-0">{openDone.report_no}</dd></>}
            {openDone.remarks && <><dt className="text-text-sub-600">Remarks</dt><dd className="m-0">{openDone.remarks}</dd></>}
            <dt className="text-text-sub-600">By</dt><dd className="m-0">{openDone.inspected_by_name}</dd>
          </dl>
        )}
      </Sheet>
    </div>
  )
}

function IncomingInspectionsGrid() {
  const { can } = useSession()
  const [open, setOpen] = useState<PendingIncoming | null>(null)
  const navigate = useNavigate()
  const pending = useQuery({ queryKey: ['/purchase/incoming-inspections', 'pending'], queryFn: () => api<PendingIncoming[]>('/purchase/incoming-inspections/pending/', { oneUnit: true }) })
  const grid = useGrid(INSPECTION_COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) =>
    api<Page<Inspection>>(`/purchase/incoming-inspections/${qs({ ...grid.params, page: p, page_size: n, ordering: '-date' })}`, { allUnits: true })
  const done = useQuery({
    queryKey: ['/purchase/incoming-inspections', 'done', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const rows = pending.data ?? []
  return (
    <div>
      <PageHeader title="Incoming inspection" code="S3004" icon={RiShieldCheckLine}
        description="Purchased items marked 'needs inspection' wait in the QC store after the receipt. Accepted quantity goes to the receiving store, rejected quantity to the rejection store.">
        <ButtonLink icon={RiArrowGoBackLine} to="/purchase/returns/new">Return rejected material</ButtonLink>
      </PageHeader>
      <ErrorBanner error={pending.error} />
      <Card title="Waiting for inspection" flush>
        <div className="p-2">
          <Table>
            <thead><tr><Th>Receipt</Th><Th>Date</Th><Th>Supplier</Th><Th>Item</Th><Th align="right">Received</Th><Th align="right">Waiting</Th><Th>Goes to</Th><Th align="right">Days</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.mrn_line}>
                  <Td strong><Link to={`/purchase/receipts/${r.receipt}`}>{r.receipt_number}</Link><UnitTag row={r} className="ml-1.5" /></Td><Td className="whitespace-nowrap">{date(r.receipt_date)}</Td>
                  <Td>{r.party_name}</Td><Td>{r.item_code} <span className="text-paragraph-xs text-text-sub-600">{r.item_name}</span></Td>
                  <Td align="right" className="tabular-nums">{qty(r.received_qty)}</Td><Td align="right" strong className="tabular-nums">{qty(r.pending_qty)} {r.uom}</Td>
                  <Td muted>{r.qc_store} → {r.store}</Td>
                  <Td align="right" className={r.age_days > 3 ? 'font-medium text-error-base tabular-nums' : 'tabular-nums'}>{r.age_days}</Td>
                  <Td align="right">{can('purchase.add_incominginspection') && <Button size="xsmall" tone="primary" icon={RiShieldCheckLine} onClick={() => setOpen(r)}>Inspect</Button>}</Td>
                </Tr>
              ))}
              {!pending.isLoading && rows.length === 0 && <EmptyRow colSpan={9} icon={RiShieldCheckLine}>Nothing waiting for inspection.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      <div className="mt-4">
        <DataGrid listKey="purchase-inspections-done" title="Inspections done" grid={grid} fetchPage={fetchPage} data={done.data} loading={done.isFetching}
          error={done.error} rowKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/receipts/${r.receipt}`)} noun="inspections"
          onRefresh={() => void done.refetch()} empty="No inspections match." />
      </div>
      {open && <InspectDialog line={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function InspectDialog({ line, onClose }: { line: PendingIncoming; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [f, setF] = useState({ date: today(), accepted_qty: line.pending_qty, rejected_qty: '0', reject_reason: null as number | null, report_no: '', remarks: '' })
  const save = useMutation({
    mutationFn: () => api('/purchase/incoming-inspections/inspect/', { method: 'POST', json: { ...f, mrn_line: line.mrn_line } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/purchase/incoming-inspections'] }); onClose() },
  })
  const err = (n: string) => fieldError(save.error, n)
  const rejecting = Number(f.rejected_qty || 0) > 0
  return (
    <Modal title={`Inspect ${line.item_code}`} description={`${line.receipt_number} · ${line.party_name} · ${qty(line.pending_qty)} ${line.uom} waiting`}
      icon={RiShieldCheckLine} onClose={onClose}
      footer={<><Button onClick={onClose}>Back</Button><Button tone="primary" icon={RiCheckLine} disabled={save.isPending} onClick={() => save.mutate()}>Save inspection</Button></>}>
      <ErrorBanner error={save.error && !err('date') && !err('reject_reason') ? save.error : null} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date" error={err('date')}><TextInput type="date" value={f.date} onChange={(v) => setF({ ...f, date: v })} /></Field>
        <Field label="Report no."><TextInput value={f.report_no} onChange={(v) => setF({ ...f, report_no: v })} maxLength={30} /></Field>
        <Field label="Accepted"><TextInput align="right" inputMode="decimal" value={f.accepted_qty} onChange={(v) => setF({ ...f, accepted_qty: v })} suffix={line.uom} /></Field>
        <Field label="Rejected"><TextInput align="right" inputMode="decimal" value={f.rejected_qty} onChange={(v) => setF({ ...f, rejected_qty: v })} suffix={line.uom} /></Field>
        {rejecting && <Field label="Rejection reason" required error={err('reject_reason')} full>
          <Lookup<{ id: number; code: string; name: string }> endpoint="/production/reasons/" params={{ kind: 'R' }} value={f.reject_reason}
            display={(r) => `${r.code} - ${r.name}`} onChange={(v) => setF({ ...f, reject_reason: v })} />
        </Field>}
        <Field label="Remarks" full><TextInput value={f.remarks} onChange={(v) => setF({ ...f, remarks: v })} maxLength={300} /></Field>
      </div>
      <HintText className="mt-3">You can inspect part now and the rest later. Rejected material can then be sent back with a purchase return.</HintText>
    </Modal>
  )
}

// ================================================================= purchase return

const RETURN_STATUS = [{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]

interface ReturnLine {
  id?: number; mrn_line: number | null; mrn_number?: string; item: number | null; item_code?: string; item_name?: string; uom?: string
  location: number | null; location_code?: string; qty: string; rate: string; discount_pct: string; taxable_value?: string
  cgst_amount?: string; sgst_amount?: string; igst_amount?: string; cess_amount?: string; line_total?: string; gst_rate?: string
}
interface PurchaseReturn {
  id: number; series: number | null; number: string; date: string; status: string; status_display: string; party: number | null; party_code: string
  party_name: string; bill: number | null; bill_no: string; bill_date: string | null; reason: string; transporter: string; vehicle_no: string; remarks: string
  taxable_value: string; cgst_amount: string; sgst_amount: string; igst_amount: string; cess_amount: string; grand_total: string; cancel_reason: string
  voucher_lines: { code: string; account: string; debit: string; credit: string }[]; lines: ReturnLine[]
}
interface Returnable {
  mrn_line: number; receipt_number: string; receipt_date: string; item: number; item_code: string; item_name: string; uom: string; rate: string
  location: number; location_code: string; returnable_qty: string; billed_qty: string
}

const RETURN_COLUMNS: GridColumn<PurchaseReturn>[] = [
  { key: 'number', label: 'Number', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number || '—'}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="text-text-sub-600">{date(r.date)}</span> },
  { key: 'party', label: 'Supplier', width: 230, filter: 'text', cell: (r) => <span title={r.party_name}>{r.party_name}</span>, text: (r) => r.party_name },
  { key: 'bill', label: 'Against bill', width: 180, filter: 'text', text: (r) => (r.bill_no ? `${r.bill_no} · ${date(r.bill_date)}` : ''),
    cell: (r) => (r.bill_no ? `${r.bill_no} · ${date(r.bill_date)}` : <span className="text-text-sub-600">not billed yet</span>) },
  { key: 'reason', label: 'Reason', width: 220, filter: 'text', cell: (r) => r.reason },
  { key: 'value', label: 'Value', width: 120, align: 'right', filter: 'number', text: (r) => r.grand_total, cell: (r) => money(r.grand_total) },
  { key: 'status', label: 'Status', width: 120, filter: { options: RETURN_STATUS }, text: (r) => r.status_display,
    cell: (r) => <StatusBadge status={r.status} label={r.status_display.toLowerCase()} /> },
]

export function PurchaseReturnList() {
  return useIsPhone() ? <PurchaseReturnListPhone /> : <PurchaseReturnListGrid />
}

function PurchaseReturnListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(RETURN_COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) =>
    api<Page<PurchaseReturn>>(`/purchase/returns/${qs({ ...grid.params, page: p, page_size: n, ordering: '-date' })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/purchase/returns', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('purchase.add_purchasereturn')
    ? [{ label: 'New return', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/purchase/returns/new') }] : []
  return (
    <div>
      <PageHeader title="Purchase returns" code="S7049" icon={RiArrowGoBackLine}
        description="Material sent back to a supplier. Against a passed bill it also makes a debit note that reduces what we owe the supplier." />
      <DataGrid listKey="purchase-returns" title="Purchase returns" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/returns/${r.id}`)} actions={actions} noun="returns"
        onRefresh={() => void list.refetch()} empty="No purchase returns match." />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function PurchaseReturnListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<PurchaseReturn>('/purchase/returns/', { search: debounced, status, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader title="Purchase returns" code="S7049" icon={RiArrowGoBackLine}
        description="Material sent back to a supplier. Against a passed bill it also makes a debit note that reduces what we owe the supplier.">
        {can('purchase.add_purchasereturn') && <ButtonLink tone="primary" icon={RiAddLine} to="/purchase/returns/new">New return</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="Number, supplier, bill no." status={status} onStatus={setStatus} statuses={RETURN_STATUS} statusPlaceholder="All" />
      <CardList list={cards} noun="returns" getKey={(r) => r.id} empty="No purchase returns yet." onOpen={(r) => navigate(`/purchase/returns/${r.id}`)}
        render={(r) => (
          <ListCard title={r.number || 'Draft'} right={`₹${money(r.grand_total)}`} subtitle={r.party_name}
            meta={[date(r.date), r.bill_no ? `bill ${r.bill_no}` : 'not billed yet', r.reason].filter(Boolean).join(' · ')}
            status={<StatusBadge status={r.status} label={r.status_display.toLowerCase()} />} />
        )} />
    </div>
  )
}

export function PurchaseReturnEditor() {
  const { id } = useParams()
  const { can } = useSession()
  const series = useSeries('PR')
  const d = useDoc<PurchaseReturn>('/purchase/returns', '/purchase/returns', id, {
    date: today(), party: null, bill: null, reason: '', transporter: '', vehicle_no: '', remarks: '', lines: [],
  })
  const { form, setForm, status } = d
  const [cancelling, setCancelling] = useState(false)
  const [fileError, setFileError] = useState<unknown>(null)
  const lines = form.lines ?? []
  const editable = status === 'D' && (d.isNew ? can('purchase.add_purchasereturn') : can('purchase.change_purchasereturn'))
  const party = useParty(form.party)
  const set = (patch: Partial<PurchaseReturn>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<ReturnLine>) => set({ lines: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const err = (name: string) => fieldError(d.save.error, name)
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)
  const returnable = useQuery({
    queryKey: ['/purchase/returns/returnable', form.party],
    queryFn: () => api<Returnable[]>(`/purchase/returns/returnable/${qs({ party: form.party })}`),
    enabled: editable && !!form.party,
  })

  if (!d.isNew && d.doc.isLoading) return <Loading />
  const body = () => ({
    series: form.series ?? defaultSeriesId(series.data, form.date) ?? null, date: form.date, party: form.party, bill: form.bill || null, reason: form.reason,
    transporter: form.transporter, vehicle_no: form.vehicle_no, remarks: form.remarks,
    lines: lines.map((l) => ({ mrn_line: l.mrn_line, item: l.item, location: l.location, qty: l.qty || '0', rate: l.rate || '0', discount_pct: l.discount_pct || '0' })),
  })
  const add = (r: Returnable) => set({
    lines: [...lines, { mrn_line: r.mrn_line, mrn_number: r.receipt_number, item: r.item, item_code: r.item_code, item_name: r.item_name, uom: r.uom,
      location: r.location, location_code: r.location_code, qty: r.returnable_qty, rate: r.rate, discount_pct: '0' }],
  })
  const used = new Set(lines.map((l) => l.mrn_line))
  const saved = !d.isNew && !!d.doc.data
  const canReturn = (returnable.data ?? []).filter((r) => !used.has(r.mrn_line))
  return (
    <div>
      <PageHeader title={d.isNew ? 'New purchase return' : `Purchase return ${form.number || '(draft)'}`} code="S7049" icon={RiArrowGoBackLine}
        badge={!d.isNew && <StatusBadge status={status} label={(form.status_display ?? '').toLowerCase()} />}>
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/returns">Back</ButtonLink>
        {editable && <Button icon={RiSaveLine} tone={d.isNew ? 'primary' : 'neutral'} disabled={d.save.isPending} onClick={() => d.save.mutate(body())}>Save</Button>}
        {!d.isNew && status === 'D' && can('purchase.post_purchasereturn') && (
          <Button tone="primary" icon={RiCheckLine} disabled={d.act.isPending || d.save.isPending}
            onClick={async () => { if (editable) await d.save.mutateAsync(body()); d.act.mutate({ action: 'post' }) }}>
            {form.bill ? 'Post (stock out + debit note)' : 'Post (take out of stock)'}
          </Button>
        )}
        {!d.isNew && status === 'D' && can('purchase.delete_purchasereturn') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => confirm('Delete this draft?') && d.remove.mutate()}>Delete</Button>}
        {!d.isNew && <ShareMenu pdf={`/purchase/returns/${id}/pdf/`} fileName={`Purchase return ${id}`} onError={setFileError} />}
        {status === 'P' && can('gst.manage_ewaybill') && <ButtonLink icon={RiTruckLine} to={fromThisUnit(`/gst/eway-bills/new?purchase_return=${id}`)}>E-way bill</ButtonLink>}
        {status === 'P' && can('purchase.cancel_purchasereturn') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel</Button>}
      </PageHeader>
      <ErrorBanner error={d.error ?? fileError} />
      {status === 'X' && <Notice tone="error" className="mb-4">Cancelled: {form.cancel_reason}. The stock was put back{form.bill_no ? ' and the debit note reversed' : ''}.</Notice>}
      {status === 'P' && <Notice tone="success" className="mb-4">Posted. The material is out of stock{form.bill_no ? `, and a debit note of ₹ ${money(form.grand_total)} reduces what we owe the supplier` : ''}.</Notice>}
      <Card title="Return">
        <FormGrid as="fieldset" disabled={!editable}>
          <Field label="Date" required error={err('date')}><TextInput type="date" value={form.date ?? ''} onChange={(v) => set({ date: v })} /></Field>
          <Field label="Supplier" required error={err('party')}>
            <Lookup<Party> endpoint="/masters/parties/" params={{ supplier: 'true' }} value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`}
              onChange={(v) => set({ party: v, bill: null, lines: [] })} disabled={!editable || saved} />
          </Field>
          <SupplierStrip party={party.data} />
          <Field label="Against bill" error={err('bill')} hint="Pick the supplier's bill if the material is already billed: a debit note is made. Leave empty if it is not billed yet.">
            <Lookup<{ id: number; number: string; bill_no: string; bill_date: string }> endpoint="/purchase/bills/" params={{ party: form.party ?? undefined, status: 'P' }}
              value={form.bill ?? null} display={(b) => `${b.bill_no} · ${date(b.bill_date)} (${b.number})`} onChange={(v) => set({ bill: v })} disabled={!editable || !form.party} />
          </Field>
          <Field label="Reason" required error={err('reason')}><TextInput value={form.reason ?? ''} onChange={(v) => set({ reason: v })} maxLength={200} placeholder="Rejected in inspection, wrong grade…" /></Field>
          <Field label="Transporter"><TextInput value={form.transporter ?? ''} onChange={(v) => set({ transporter: v })} maxLength={100} /></Field>
          <Field label="Vehicle no."><TextInput value={form.vehicle_no ?? ''} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} maxLength={15} /></Field>
          <Field label="Remarks" wide><TextInput value={form.remarks ?? ''} onChange={(v) => set({ remarks: v })} maxLength={300} /></Field>
        </FormGrid>
      </Card>
      <Card title="Items" className="mt-4" flush>
        <div className="p-2">
          {err('lines') && <Notice tone="error" className="m-2">{err('lines')}</Notice>}
          {isPhone ? (
            <div className="px-1 pt-1">
              <Cards items={lines.map((l, i) => ({ l, i }))} getKey={({ l, i }) => l.id ?? `n${l.mrn_line}-${i}`}
                empty={form.party ? 'Tap a receipt line below to add it.' : 'Choose the supplier first.'}
                onOpen={editable ? ({ i }) => setOpenLine(i) : undefined}
                render={({ l }) => (
                  <ListCard title={l.item_code} right={l.line_total ? `₹${money(l.line_total)}` : undefined} subtitle={l.item_name}
                    meta={[`${qty(l.qty)} ${l.uom ?? ''} × ₹${money(l.rate)}`, l.location_code && `from ${l.location_code}`, l.mrn_number].filter(Boolean).join(' · ')}
                    status={l.gst_rate != null ? <span className="text-label-sm text-text-sub-600">GST {Number(l.gst_rate)}%</span> : undefined} />
                )} />
              <ReturnLineSheet line={openLine != null ? lines[openLine] : undefined} onChange={(patch) => openLine != null && setLine(openLine, patch)}
                onClose={() => setOpenLine(null)} onRemove={() => { if (openLine != null) set({ lines: lines.filter((_, j) => j !== openLine) }); setOpenLine(null) }} />
            </div>
          ) : (
          <Table dense>
            <thead><tr><Th>Receipt</Th><Th>Item</Th><Th>From store</Th><Th align="right">Quantity</Th><Th align="right">Rate</Th><Th align="right">GST</Th><Th align="right">Amount</Th><Th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <Td strong>{l.mrn_number || '—'}</Td>
                  <Td>{l.item_code} <span className="text-paragraph-xs text-text-sub-600">{l.item_name}</span></Td>
                  <Td className="min-w-40"><Lookup<Location> endpoint="/masters/locations/" value={l.location} display={(x) => `${x.code} - ${x.name}`} onChange={(v) => setLine(i, { location: v })} disabled={!editable} aria-label="Store" /></Td>
                  <Td align="right"><TextInput className="ml-auto w-28" align="right" inputMode="decimal" value={l.qty} onChange={(v) => setLine(i, { qty: v })} disabled={!editable} aria-label="Quantity" suffix={l.uom} /></Td>
                  <Td align="right"><TextInput className="ml-auto w-28" align="right" inputMode="decimal" value={l.rate} onChange={(v) => setLine(i, { rate: v })} disabled={!editable} aria-label="Rate" /></Td>
                  <Td align="right" className="tabular-nums">{l.gst_rate != null ? `${Number(l.gst_rate)}%` : ''}</Td>
                  <Td align="right" className="tabular-nums">{l.line_total ? money(l.line_total) : ''}</Td>
                  <Td>{editable && <IconButton icon={RiDeleteBinLine} label="Remove line" onClick={() => set({ lines: lines.filter((_, j) => j !== i) })} />}</Td>
                </tr>
              ))}
              {lines.length === 0 && <EmptyRow colSpan={8} icon={RiArrowGoBackLine}>{form.party ? 'Pick receipt lines below.' : 'Choose the supplier first.'}</EmptyRow>}
            </tbody>
          </Table>
          )}
        </div>
      </Card>
      {editable && form.party && (
        <Card title="Received from this supplier" description="Accepted quantity still in hand that can go back." className="mt-4" flush>
          <div className="p-2">
            {isPhone ? (
              <Cards items={canReturn} getKey={(r) => r.mrn_line} empty={returnable.isLoading ? 'Loading…' : 'Nothing received from this supplier can be returned.'}
                onOpen={(r) => { add(r); setOpenLine(lines.length) }}
                render={(r) => (
                  <span className="flex min-w-0 flex-col gap-0.5 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                      <span className="flex shrink-0 items-center gap-1 text-label-sm text-primary-base"><RiAddLine className="size-4" aria-hidden />Add</span>
                    </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}</span>
                    <CardFigures items={[
                      ['Can return', `${qty(r.returnable_qty)} ${r.uom}`],
                      ['Store', r.location_code],
                      ['Rate', `₹${money(r.rate)}`],
                    ]} />
                    <span className="text-paragraph-xs text-text-sub-600">{r.receipt_number} · {date(r.receipt_date)}</span>
                  </span>
                )} />
            ) : (
            <Table dense>
              <thead><tr><Th>Receipt</Th><Th>Date</Th><Th>Item</Th><Th>Store</Th><Th align="right">Can return</Th><Th align="right">Billed</Th><Th align="right">Rate</Th><Th /></tr></thead>
              <tbody>
                {canReturn.map((r) => (
                  <Tr key={r.mrn_line}>
                    <Td strong>{r.receipt_number}</Td><Td>{date(r.receipt_date)}</Td><Td>{r.item_code} <span className="text-paragraph-xs text-text-sub-600">{r.item_name}</span></Td>
                    <Td>{r.location_code}</Td><Td align="right" className="tabular-nums">{qty(r.returnable_qty)} {r.uom}</Td><Td align="right" className="tabular-nums">{qty(r.billed_qty)}</Td>
                    <Td align="right" className="tabular-nums">{money(r.rate)}</Td>
                    <Td align="right"><Button size="xsmall" icon={RiAddLine} onClick={() => add(r)}>Add</Button></Td>
                  </Tr>
                ))}
                {returnable.data?.length === 0 && <EmptyRow colSpan={8}>Nothing received from this supplier can be returned.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </div>
        </Card>
      )}
      {!d.isNew && (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Card title="Totals">
            <TotalsList rows={[['Taxable value', form.taxable_value], ['CGST', form.cgst_amount], ['SGST', form.sgst_amount], ['IGST', form.igst_amount],
              ['Cess', form.cess_amount], ['GST', sumTax(form as PurchaseReturn)], ['Return value', form.grand_total, true]]} />
          </Card>
          {(form.voucher_lines ?? []).length > 0 && (
            <Card title="Debit note entry" flush>
              <div className="p-2">
                <Table dense>
                  <thead><tr><Th>Account</Th><Th align="right">Debit</Th><Th align="right">Credit</Th></tr></thead>
                  <tbody>{form.voucher_lines!.map((v, i) => (
                    <tr key={i}><Td>{v.account}</Td><Td align="right" className="tabular-nums">{Number(v.debit) ? money(v.debit) : ''}</Td><Td align="right" className="tabular-nums">{Number(v.credit) ? money(v.credit) : ''}</Td></tr>
                  ))}</tbody>
                </Table>
              </div>
            </Card>
          )}
        </div>
      )}
      <HintText className="mt-3">
        Not billed yet: the returned quantity simply won't be billed. Already billed: pick the bill, and only what is on that bill can come back on it.
        GST follows the bill's rates.
      </HintText>
      {cancelling && <ReasonDialog title={`Cancel return ${form.number}`} busy={d.act.isPending} onClose={() => setCancelling(false)}
        onSubmit={(reason) => d.act.mutate({ action: 'cancel', body: { reason } }, { onSuccess: () => setCancelling(false) })} />}
    </div>
  )
}

/** One returned item on a phone: which store it leaves from, how many and at what rate. */
function ReturnLineSheet({ line: l, onChange, onClose, onRemove }: {
  line?: ReturnLine; onChange: (patch: Partial<ReturnLine>) => void; onClose: () => void; onRemove: () => void
}) {
  return (
    <Sheet open={Boolean(l)} onClose={onClose} icon={RiArrowGoBackLine} title={l?.item_code ?? ''}
      footer={l && (
        <>
          <Button tone="danger" icon={RiDeleteBinLine} onClick={onRemove}>Remove</Button>
          <Button tone="primary" onClick={onClose}>Done</Button>
        </>
      )}>
      {l && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{l.item_name}{l.mrn_number ? <><br />Receipt {l.mrn_number}</> : null}</p>
          <Field label="From store">
            <Lookup<Location> endpoint="/masters/locations/" value={l.location} size="medium" display={(x) => `${x.code} - ${x.name}`}
              onChange={(v, rec) => onChange({ location: v, location_code: rec?.code })} aria-label="Store" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={l.uom ? `Quantity (${l.uom})` : 'Quantity'}>
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.qty} onChange={(v) => onChange({ qty: v })} />
            </Field>
            <Field label="Rate (₹)">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rate} onChange={(v) => onChange({ rate: v })} />
            </Field>
          </div>
          <p className="m-0 flex justify-between rounded-2xl bg-bg-white-0 p-4 text-label-md text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
            <span className="text-text-sub-600">Value before GST</span><span className="tabular-nums">₹{money(Number(l.qty || 0) * Number(l.rate || 0))}</span>
          </p>
          <p className="m-0 text-paragraph-sm text-text-sub-600">GST is worked out when the return is saved.</p>
        </div>
      )}
    </Sheet>
  )
}
