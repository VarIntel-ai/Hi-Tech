import {
  RiAddLine, RiArrowGoBackLine, RiArrowLeftLine, RiCheckDoubleLine, RiCloseCircleLine, RiDeleteBinLine, RiFileList3Line, RiHammerLine, RiSaveLine,
  RiSearchLine, RiStackLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { Item, Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { AddLineButton, Sheet, useLineSheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Field, fieldError, FilterBar, FormGrid, IconButton, InlineField, Loading, Notice, PageHeader,
  Pager, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Th, Tr, useDebounced, useParamState,
} from '../../components/ui'
import { date, firstOfMonth, qty, today } from '../../format'
import { PhoneFilters, useSeries } from '../purchase/common'
import { locOptions, useLocations, useProdList } from './Masters'
import type { Machine, Requirement, Shift, WorkOrder, WorkOrderLine } from './types'

const STATUSES = [{ value: 'D', label: 'Awaiting approval' }, { value: 'A', label: 'Approved' }, { value: 'C', label: 'Closed' }]
const TYPES = [{ value: 'IN', label: 'In-house' }, { value: 'JW', label: 'Job work' }]

export function WorkOrderList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status ? '' : firstOfMonth())
  const [to, setTo] = useState(status ? '' : today())
  const [page, setPage] = useState(1)
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<WorkOrder>('/production/work-orders/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/production/work-orders', debounced, status, from, to, page],
    queryFn: () => api<Page<WorkOrder>>(`/production/work-orders/${qs({ search: debounced, status, date_from: from, date_to: to, page, ordering: '-date' })}`),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []
  return (
    <div>
      <PageHeader title="Work orders" code="S4001" icon={RiHammerLine}
        description="The production plan: which parts to run at which process, how many, on which machine. Approve it before production is entered against it.">
        {can('production.add_workorder') && <ButtonLink tone="primary" icon={RiAddLine} to="/production/work-orders/new">New work order</ButtonLink>}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {isPhone ? (
        <>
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
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" aria-label="Search" placeholder="Number, lot, customer, item" value={search} onChange={(v) => { setSearch(v); setPage(1) }} />
          <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={(v) => { setFrom(v); setPage(1) }} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-40" value={to} onChange={(v) => { setTo(v); setPage(1) }} /></InlineField>
          <Select aria-label="Status" className="w-48" value={status} placeholder="All statuses" options={STATUSES} onChange={(v) => { setStatus(v); setPage(1) }} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>Number</Th><Th>Date</Th><Th>Type</Th><Th>Customer</Th><Th>Process</Th><Th>Lot</Th><Th>Items</Th><Th align="right">Planned</Th><Th align="right">Made</Th><Th>Status</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/production/work-orders/${r.id}`)}>
                  <Td strong className="whitespace-nowrap">{r.number}</Td>
                  <Td className="whitespace-nowrap">{date(r.date)}</Td>
                  <Td muted>{r.wo_type_display}</Td>
                  <Td>{r.party_name}</Td>
                  <Td>{r.location_code}</Td>
                  <Td muted>{r.lot_no}</Td>
                  <Td>{r.lines.map((l) => l.item_code).join(', ')}</Td>
                  <Td align="right" className="tabular-nums">{qty(r.plan_total)}</Td>
                  <Td align="right" className="tabular-nums">{qty(r.lines.reduce((s, l) => s + Number(l.produced_qty ?? 0), 0))}</Td>
                  <Td><StatusBadge status={r.status === 'C' ? 'C' : r.status} label={r.status_display} /></Td>
                </Tr>
              ))}
              {!list.isLoading && rows.length === 0 && <EmptyRow colSpan={10} icon={RiHammerLine}>No work orders in this period.</EmptyRow>}
            </tbody>
          </Table>
        </div>
        {list.data && <Pager page={page} count={list.data.count} hasPrev={Boolean(list.data.previous)} hasNext={Boolean(list.data.next)} onPage={setPage} noun="work orders" />}
      </Card>
      )}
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
  useEffect(() => {
    if (isNew && series.data && !form.series) setForm((f) => ({ ...f, series: series.data.find((s) => s.is_default)?.id ?? series.data[0]?.id }))
  }, [isNew, series.data, form.series])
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
        {status === 'A' && can('production.add_productionentry') && <ButtonLink icon={RiAddLine} to={`/production/entries/new?location=${w?.location}`}>Enter production</ButtonLink>}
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
              <Select value={form.series ?? ''} disabled={!isNew} onChange={(v) => set({ series: Number(v) })} options={(series.data ?? []).map((s) => ({ value: s.id, label: isNew ? `${s.code} — next ${s.preview}` : s.code }))} />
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
