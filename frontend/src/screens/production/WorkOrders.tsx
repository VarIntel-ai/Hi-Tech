import {
  RiAddLine, RiArrowGoBackLine, RiArrowLeftLine, RiCheckDoubleLine, RiCloseCircleLine, RiDeleteBinLine, RiFileList3Line, RiHammerLine, RiSaveLine,
  RiStackLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page, fromThisUnit } from '../../api/client'
import type { Item, Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import { AddLineButton, Sheet, useLineSheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, IconButton, InlineField, Loading, Notice, PageHeader,
  ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Th, Tr, useParamState, useDebounced,
} from '../../components/ui'
import { date, firstOfMonth, qty, today } from '../../format'
import { PhoneFilters, useSeries } from '../purchase/common'
import { locOptions, useLocations, useProdList } from './Masters'
import type { Machine, Requirement, Shift, WorkOrder, WorkOrderLine } from './types'
import { UnitTag } from '../../components/UnitTag'
import { SeriesSelect, useDocSeries } from '../../series'

const STATUSES = [{ value: 'D', label: 'Awaiting approval' }, { value: 'A', label: 'Approved' }, { value: 'C', label: 'Closed' }]
const TYPES = [{ value: 'IN', label: 'In-house' }, { value: 'JW', label: 'Job work' }]

const made = (r: WorkOrder) => r.lines.reduce((s, l) => s + Number(l.produced_qty ?? 0), 0)

const WO_COLUMNS: GridColumn<WorkOrder>[] = [
  { key: 'number', label: 'Number', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
  { key: 'type', label: 'Type', width: 110, filter: { options: TYPES }, cell: (r) => <span className="text-text-sub-600">{r.wo_type_display}</span>, text: (r) => r.wo_type_display },
  { key: 'party', label: 'Customer', width: 220, filter: 'text', cell: (r) => <span title={r.party_name ?? ''}>{r.party_name}</span>, text: (r) => r.party_name },
  { key: 'process', label: 'Process', width: 110, filter: 'text', cell: (r) => r.location_code },
  { key: 'lot', label: 'Lot', width: 110, filter: 'text', cell: (r) => <span className="text-text-sub-600">{r.lot_no}</span>, text: (r) => r.lot_no },
  { key: 'items', label: 'Items', width: 220, filter: 'text', text: (r) => r.lines.map((l) => l.item_code).join(', '), cell: (r) => r.lines.map((l) => l.item_code).join(', ') },
  { key: 'planned', label: 'Planned', width: 100, align: 'right', filter: 'number', text: (r) => r.plan_total, cell: (r) => qty(r.plan_total) },
  { key: 'made', label: 'Made', width: 100, align: 'right', filter: 'number', text: made, cell: (r) => qty(made(r)) },
  { key: 'status', label: 'Status', width: 150, filter: { options: STATUSES }, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

export function WorkOrderList() {
  return useIsPhone() ? <WorkOrderListPhone /> : <WorkOrderListGrid />
}

function WorkOrderListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [params] = useSearchParams()
  const anyDate = Boolean(params.get('status'))
  const grid = useGrid(WO_COLUMNS, { status: '', from: anyDate ? '' : firstOfMonth(), to: anyDate ? '' : today() }, '-date')
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<WorkOrder>>(`/production/work-orders/${qs({ ...grid.params, from: undefined, to: undefined, status, date_from: from, date_to: to, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({ queryKey: ['/production/work-orders', grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  const actions: GridAction[] = can('production.add_workorder')
    ? [{ label: 'New work order', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/production/work-orders/new') }] : []
  return (
    <div>
      <PageHeader title="Work orders" code="S4001" icon={RiHammerLine}
        description="The production plan: which parts to run at which process, how many, on which machine. Approve it before production is entered against it." />
      <DataGrid listKey="production-work-orders" title="Work orders" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/production/work-orders/${r.id}`)} actions={actions} noun="work orders"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty="No work orders match. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-48" value={f.draft.status} placeholder="All statuses" options={STATUSES} onChange={(v) => f.apply({ status: v })} />
        </>} />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function WorkOrderListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status ? '' : firstOfMonth())
  const [to, setTo] = useState(status ? '' : today())
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<WorkOrder>('/production/work-orders/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader title="Work orders" code="S4001" icon={RiHammerLine}
        description="The production plan: which parts to run at which process, how many, on which machine. Approve it before production is entered against it.">
        {can('production.add_workorder') && <ButtonLink tone="primary" icon={RiAddLine} to="/production/work-orders/new">New work order</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="Number, lot, customer, item"
        from={from} to={to} onFrom={setFrom} onTo={setTo} status={status} onStatus={setStatus} statuses={STATUSES} />
      <CardList list={cards} noun="work orders" getKey={(r) => r.id} empty="No work orders in this period." onOpen={(r) => navigate(`/production/work-orders/${r.id}`)}
        render={(r) => (
          <ListCard title={r.number}
            right={`${qty(r.lines.reduce((s, l) => s + Number(l.produced_qty ?? 0), 0))} / ${qty(r.plan_total)}`}
            subtitle={r.lines.map((l) => l.item_code).join(', ')}
            meta={[date(r.date), r.location_code, r.party_name, r.lot_no && `lot ${r.lot_no}`].filter(Boolean).join(' · ')}
            status={<StatusBadge status={r.status} label={r.status_display} />} />
        )} />
    </div>
  )
}

type Form = Omit<Partial<WorkOrder>, 'lines'> & { lines: WorkOrderLine[] }
const blankLine = (): WorkOrderLine => ({ item: null, plan_qty: '', machine: null, remarks: '' })

export function WorkOrderEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>({ date: today(), wo_type: 'IN', party: null, shift: null, lot_no: '', remarks: '', lines: [blankLine()] })
  const [notice, setNotice] = useState('')
  const [closing, setClosing] = useState(false)
  const wo = useQuery({ queryKey: ['/production/work-orders', id], queryFn: () => api<WorkOrder>(`/production/work-orders/${id}/`), enabled: !isNew })
  const req = useQuery({ queryKey: ['/production/work-orders', id, 'req'], queryFn: () => api<Requirement[]>(`/production/work-orders/${id}/requirement/`), enabled: !isNew })
  const series = useSeries('WO')
  const locs = useLocations()
  const machines = useProdList<Machine>('/production/machines/')
  const shifts = useProdList<Shift>('/production/shifts/')
  const isPhone = useIsPhone()
  useEffect(() => { if (wo.data) setForm({ ...wo.data }) }, [wo.data])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))
  const status = wo.data?.status ?? 'D'
  const editable = status === 'D' && can(isNew ? 'production.add_workorder' : 'production.change_workorder')
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<WorkOrderLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  const done = (saved: WorkOrder, msg: string) => {
    queryClient.setQueryData(['/production/work-orders', String(saved.id)], saved)
    void queryClient.invalidateQueries({ queryKey: ['/production/work-orders'] })
    void queryClient.invalidateQueries({ queryKey: ['/production/entries/pending-lines'] })
    setNotice(msg)
    setClosing(false)
    if (isNew) navigate(`/production/work-orders/${saved.id}`, { replace: true })
  }
  const payload = () => ({ ...form, party: form.wo_type === 'JW' ? form.party : null,
    lines: form.lines.filter((l) => l.item).map(({ item, plan_qty, machine, remarks }) => ({ item, plan_qty: plan_qty || '0', machine, remarks })) })
  const save = useMutation({
    mutationFn: () => (isNew ? api<WorkOrder>('/production/work-orders/', { method: 'POST', json: payload() }) : api<WorkOrder>(`/production/work-orders/${id}/`, { method: 'PUT', json: payload() })),
    onSuccess: (w) => done(w, `Saved as ${w.number}. It needs approval before production.`),
  })
  const act = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'approve' | 'unapprove' | 'close'; body?: unknown }) => {
      if (verb === 'approve' && editable) await save.mutateAsync() // approve what is on screen, not the last save
      return api<WorkOrder>(`/production/work-orders/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (w, { verb }) => done(w, verb === 'approve' ? 'Approved. Production can now be entered against it.' : verb === 'close' ? 'Closed; the balance will not be produced.' : 'Sent back for changes.'),
  })
  const remove = useMutation({
    mutationFn: () => api(`/production/work-orders/${id}/`, { method: 'DELETE' }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['/production/work-orders'] }); navigate('/production/work-orders') },
  })
  if (!isNew && wo.isLoading) return <Loading />
  const err = save.error ?? act.error ?? remove.error
  const w = wo.data
  return (
    <div>
      <PageHeader title={isNew ? 'New work order' : `Work order ${w?.number}`} code="S4001" icon={RiHammerLine}
        badge={!isNew ? <StatusBadge status={status} label={w?.status_display} /> : undefined}
        description="Items can only be planned at a process where they have an approved BOM.">
        <ButtonLink icon={RiArrowLeftLine} to="/production/work-orders">List</ButtonLink>
        {!isNew && status === 'D' && can('production.delete_workorder') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => remove.mutate()} disabled={remove.isPending}>Delete</Button>}
        {status === 'A' && can('production.approve_workorder') && <Button icon={RiArrowGoBackLine} onClick={() => act.mutate({ verb: 'unapprove' })} disabled={act.isPending}>Send back</Button>}
        {status === 'A' && can('production.close_workorder') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setClosing(true)}>Close balance</Button>}
        {status === 'A' && can('production.add_productionentry') && <ButtonLink icon={RiAddLine} to={fromThisUnit(`/production/entries/new?location=${w?.location}`)}>Enter production</ButtonLink>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save</Button>}
        {!isNew && status === 'D' && can('production.approve_workorder') && <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => act.mutate({ verb: 'approve' })} disabled={act.isPending}>Approve</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {w?.close_reason && <Notice tone="information">Closed: {w.close_reason}</Notice>}
      <div className="flex flex-col gap-6">
        <Card title="Work order">
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Series" error={fieldError(err, 'series')}>
              <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
            </Field>
            <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
            <Field label="Type"><Select value={form.wo_type ?? 'IN'} onChange={(v) => set({ wo_type: v as 'IN' | 'JW' })} options={TYPES} /></Field>
            {form.wo_type === 'JW' && (
              <Field label="Customer (whose material)" error={fieldError(err, 'party')} wide>
                <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`} onChange={(v) => set({ party: v })} aria-label="Customer" />
              </Field>
            )}
            <Field label="Process (location)" error={fieldError(err, 'location')}>
              <Select value={form.location ?? ''} disabled={!isNew && form.lines.some((l) => l.id)} options={locOptions(locs.data)} onChange={(v) => set({ location: Number(v) })} />
            </Field>
            <Field label="Shift"><Select value={form.shift ?? ''} placeholder="Any" options={(shifts.data ?? []).map((s) => ({ value: s.id, label: s.name }))} onChange={(v) => set({ shift: v ? Number(v) : null })} /></Field>
            <Field label="Lot no." error={fieldError(err, 'lot_no')} hint="Must be unique; blank allowed"><TextInput value={form.lot_no} onChange={(v) => set({ lot_no: v })} /></Field>
            <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
        </Card>
        <Card title="Items to make" bodyClassName="p-3" actions={editable && !isPhone ? <Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => set({ lines: [...form.lines, blankLine()] })}>Add item</Button> : undefined}>
          {(fieldError(err, 'lines') || fieldError(err, 'non_field_errors')) && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines') ?? fieldError(err, 'non_field_errors')}</p>}
          {isPhone ? (
            <WoPhoneLines lines={form.lines} editable={editable} machines={machines.data ?? []} setLine={setLine}
              removeLine={(i) => setForm((f) => ({ ...f, lines: f.lines.filter((_, j) => j !== i) }))}
              addLine={() => { setForm((f) => ({ ...f, lines: [...f.lines, blankLine()] })); return form.lines.length }} />
          ) : (
          <Table dense>
            <thead><tr><Th className="w-8">#</Th><Th className="min-w-[280px]">Item</Th><Th align="right">Plan qty</Th><Th>Machine / line</Th><Th>BOM rev.</Th><Th align="right">Made</Th><Th align="right">Balance</Th><Th>Remarks</Th>{editable && <Th />}</tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const made = Number(l.produced_qty ?? 0)
                return (
                  <Tr key={l.id ?? `n${i}`}>
                    <Td muted>{i + 1}</Td>
                    <Td>{editable
                      ? <Lookup<Item> endpoint="/masters/items/" size="xsmall" value={l.item} display={(it) => `${it.code} - ${it.name}`} aria-label={`Item ${i + 1}`} onChange={(v) => setLine(i, { item: v })} />
                      : <span><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></span>}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" className="w-28" align="right" type="number" step="any" aria-label={`Plan quantity ${i + 1}`} value={l.plan_qty} onChange={(v) => setLine(i, { plan_qty: v })} /> : `${qty(l.plan_qty)} ${l.uom ?? ''}`}</Td>
                    <Td>{editable
                      ? <Select size="xsmall" className="w-48" aria-label={`Machine ${i + 1}`} value={l.machine ?? ''} placeholder="—" options={(machines.data ?? []).map((m) => ({ value: m.id, label: `${m.code} - ${m.name}` }))} onChange={(v) => setLine(i, { machine: v ? Number(v) : null })} />
                      : l.machine_code}</Td>
                    <Td muted>{l.bom_rev ?? (editable ? 'latest approved' : '')}</Td>
                    <Td align="right" className="tabular-nums">{l.id ? qty(made) : ''}</Td>
                    <Td align="right" strong className="tabular-nums">{l.id ? qty(Math.max(0, Number(l.plan_qty) - made)) : ''}</Td>
                    <Td>{editable ? <TextInput size="xsmall" aria-label={`Remarks ${i + 1}`} value={l.remarks} onChange={(v) => setLine(i, { remarks: v })} /> : <span className="text-text-sub-600">{l.remarks}</span>}</Td>
                    {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove item ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                  </Tr>
                )
              })}
              {form.lines.length === 0 && <EmptyRow colSpan={9} icon={RiStackLine}>Add the items to make.</EmptyRow>}
            </tbody>
          </Table>
          )}
        </Card>
        {!isNew && (
          <Card title="Material needed" icon={RiFileList3Line} description="From the BOM for the planned quantity, and what posted production has used." bodyClassName="p-3">
            {isPhone ? (
              <Cards items={req.data ?? []} getKey={(r) => r.item} empty="The BOM has no materials."
                render={(r) => (
                  <ListCard title={r.item_code} subtitle={`${r.item_name}${r.customer_supplied ? " · customer's" : ''}`}
                    right={`${qty(r.required)} ${r.uom}`} meta={`Used so far ${qty(r.consumed)}`} />
                )} />
            ) : (
            <Table dense>
              <thead><tr><Th>Material</Th><Th>Customer's</Th><Th align="right">Needed</Th><Th align="right">Used so far</Th><Th>Unit</Th></tr></thead>
              <tbody>
                {(req.data ?? []).map((r) => (
                  <Tr key={r.item}>
                    <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                    <Td>{r.customer_supplied ? 'Yes' : ''}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.required)}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.consumed)}</Td>
                    <Td muted>{r.uom}</Td>
                  </Tr>
                ))}
                {req.data && req.data.length === 0 && <EmptyRow colSpan={5}>The BOM has no materials.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </Card>
        )}
      </div>
      {closing && <ReasonDialog title="Close the balance of this work order?" busy={act.isPending} onClose={() => setClosing(false)} onSubmit={(reason) => act.mutate({ verb: 'close', body: { reason } })} />}
    </div>
  )
}

/** Work order items on a phone: a card per item with made / planned; a tap opens the item, quantity and machine in a sheet. */
function WoPhoneLines({ lines, editable, machines, setLine, removeLine, addLine }: {
  lines: WorkOrderLine[]; editable: boolean; machines: Machine[]
  setLine: (i: number, patch: Partial<WorkOrderLine>) => void; removeLine: (i: number) => void; addLine: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.item, removeLine)
  const at = open?.i ?? -1
  const l = at >= 0 ? lines[at] : undefined
  return (
    <div>
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ x, i }) => x.id ?? `n${i}`} empty="Add the items to make."
        onOpen={editable ? ({ i }) => setOpen({ i, isNew: false }) : undefined}
        render={({ x }) => {
          const made = Number(x.produced_qty ?? 0)
          return (
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <span className="truncate text-label-md text-text-strong-950">{x.item ? (x.item_code || 'Item picked') : <span className="text-text-sub-600">Pick an item</span>}</span>
              <span className="truncate text-paragraph-sm text-text-sub-600">{x.item ? x.item_name : 'Tap to choose the item'}</span>
              {x.item && (
                <CardFigures items={[
                  ['Plan', `${qty(x.plan_qty || 0)} ${x.uom ?? ''}`],
                  ['Made', x.id ? qty(made) : '–'],
                  ['Balance', x.id ? qty(Math.max(0, Number(x.plan_qty) - made)) : '–'],
                ]} />
              )}
              {(x.machine_code || x.remarks) && <span className="text-paragraph-xs text-text-sub-600">{[x.machine_code, x.remarks].filter(Boolean).join(' · ')}</span>}
            </span>
          )
        }} />
      {editable && <AddLineButton label="Add item" onClick={() => setOpen({ i: addLine(), isNew: true })} />}
      <Sheet open={Boolean(l)} onClose={close} icon={RiHammerLine} title={l ? (open?.isNew ? 'New item' : `Item ${at + 1}`) : ''}
        footer={l && (
          <>
            {!Number(l.produced_qty ?? 0) && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(at); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Item">
              <Lookup<Item> endpoint="/masters/items/" size="medium" value={l.item} display={(it) => `${it.code} - ${it.name}`} aria-label="Item"
                onChange={(v, rec) => setLine(at, { item: v, item_code: rec?.code, item_name: rec?.name, uom: rec?.uom_code })} />
            </Field>
            <Field label={l.uom ? `Plan quantity (${l.uom})` : 'Plan quantity'}>
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.plan_qty} onChange={(v) => setLine(at, { plan_qty: v })} />
            </Field>
            <Field label="Machine / line">
              <Select value={l.machine ?? ''} placeholder="—" options={machines.map((m) => ({ value: m.id, label: `${m.code} - ${m.name}` }))}
                onChange={(v) => setLine(at, { machine: v ? Number(v) : null, machine_code: machines.find((m) => m.id === Number(v))?.code })} />
            </Field>
            <Field label="Remarks"><TextInput size="medium" value={l.remarks} onChange={(v) => setLine(at, { remarks: v })} /></Field>
          </div>
        )}
      </Sheet>
    </div>
  )
}
