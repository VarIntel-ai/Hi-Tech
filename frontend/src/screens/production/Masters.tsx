import {
  RiAddLine, RiArrowLeftLine, RiCheckDoubleLine, RiDeleteBinLine, RiFileCopyLine, RiListCheck3, RiNodeTree, RiSaveLine, RiSettings3Line, RiSearchLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { Item, Location } from '../../api/types'
import { useSession } from '../../auth/session'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import { MasterScreen, YES_NO as ACTIVE_FILTER, type MasterConfig } from '../../components/MasterScreen'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { AddLineButton, Sheet, useLineSheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, IconButton, Loading, Notice, PageHeader,
  Select, StatusBadge, Table, Td, TextInput, Th, Tr, useDebounced,
} from '../../components/ui'
import { date, qty, today } from '../../format'
import type { Bom, BomLine, CheckSheet, InspectionParameter, Machine, Operator, QualitySettings, Reason, Shift } from './types'
import { UnitTag } from '../../components/UnitTag'

// ---------------------------------------------------------------- simple masters

const machines: MasterConfig<Machine> = {
  title: 'Machines / lines', code: 'S1034', endpoint: '/production/machines/', perm: 'production.machine',
  columns: [
    { key: 'code', label: 'Code', filter: 'text', render: (r) => r.code, strong: true }, { key: 'name', label: 'Name', width: 220, filter: 'text', render: (r) => r.name },
    { key: 'line', label: 'Line', filter: 'text', render: (r) => r.line },
    { key: 'department', label: 'Department', filter: 'text', render: (r) => r.department },
    { key: 'capacity', label: 'Per hour', filter: 'number', text: (r) => r.capacity_per_hour, render: (r) => (Number(r.capacity_per_hour) ? qty(r.capacity_per_hour) : ''), align: 'right' },
    { key: 'active', label: 'Active', filter: ACTIVE_FILTER, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10 }, { name: 'name', label: 'Name' }, { name: 'line', label: 'Line / tank' },
    { name: 'department', label: 'Department' }, { name: 'capacity_per_hour', label: 'Capacity per hour', type: 'number' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { capacity_per_hour: '0', is_active: true },
}

const operators: MasterConfig<Operator> = {
  title: 'Operators', code: 'S1020', endpoint: '/production/operators/', perm: 'production.operator',
  columns: [{ key: 'code', label: 'Code', filter: 'text', render: (r) => r.code, strong: true }, { key: 'name', label: 'Name', width: 220, filter: 'text', render: (r) => r.name },
    { key: 'department', label: 'Department', filter: 'text', render: (r) => r.department },
    { key: 'active', label: 'Active', filter: ACTIVE_FILTER, render: (r) => (r.is_active ? 'Yes' : 'No') }],
  fields: [{ name: 'code', label: 'Code', maxLength: 10 }, { name: 'name', label: 'Name' }, { name: 'department', label: 'Department' },
    { name: 'is_active', label: 'Active', type: 'checkbox' }],
  blank: { is_active: true },
}

const shifts: MasterConfig<Shift> = {
  title: 'Shifts', code: 'SHIFT', endpoint: '/production/shifts/', perm: 'production.shift',
  columns: [{ key: 'code', label: 'Code', filter: 'text', render: (r) => r.code, strong: true }, { key: 'name', label: 'Name', width: 220, filter: 'text', render: (r) => r.name },
    { key: 'from', label: 'From', render: (r) => r.start_time?.slice(0, 5) ?? '' }, { key: 'to', label: 'To', render: (r) => r.end_time?.slice(0, 5) ?? '' }],
  fields: [{ name: 'code', label: 'Code', maxLength: 10 }, { name: 'name', label: 'Name' },
    { name: 'start_time', label: 'Starts at', hint: 'HH:MM, e.g. 06:00' }, { name: 'end_time', label: 'Ends at', hint: 'HH:MM' },
    { name: 'is_active', label: 'Active', type: 'checkbox' }],
  blank: { is_active: true, start_time: null, end_time: null },
}

const reasons: MasterConfig<Reason> = {
  title: 'Rejection & breakdown reasons', code: 'S1019', endpoint: '/production/reasons/', perm: 'production.reason',
  columns: [{ key: 'code', label: 'Code', filter: 'text', render: (r) => r.code, strong: true }, { key: 'name', label: 'Name', width: 220, filter: 'text', render: (r) => r.name },
    { key: 'kind', label: 'Kind', filter: { options: [{ value: 'R', label: 'Rejection' }, { value: 'B', label: 'Machine breakdown' }] }, render: (r) => r.kind_display },
    { key: 'active', label: 'Active', filter: ACTIVE_FILTER, render: (r) => (r.is_active ? 'Yes' : 'No') }],
  fields: [{ name: 'code', label: 'Code', maxLength: 10 }, { name: 'name', label: 'Name' },
    { name: 'kind', label: 'Kind', type: 'select', options: [{ value: 'R', label: 'Rejection' }, { value: 'B', label: 'Machine breakdown' }] },
    { name: 'is_active', label: 'Active', type: 'checkbox' }],
  blank: { kind: 'R', is_active: true },
}

export const MachineScreen = () => <MasterScreen config={machines} />
export const OperatorScreen = () => <MasterScreen config={operators} />
export const ShiftScreen = () => <MasterScreen config={shifts} />
export const ReasonScreen = () => <MasterScreen config={reasons} />

export function useLocations() {
  return useQuery({ queryKey: ['/masters/locations', 'all'], queryFn: () => api<Page<Location> | Location[]>('/masters/locations/?page_size=200&is_active=true'),
    select: (d) => (Array.isArray(d) ? d : d.results) })
}
export const locOptions = (locs?: Location[]) => (locs ?? []).map((l) => ({ value: l.id, label: `${l.code} - ${l.name}` }))

export function useProdList<T>(path: string) {
  return useQuery({
    queryKey: [path, 'all'],
    queryFn: async () => { const d = await api<Page<T> | T[]>(`${path}?page_size=200&is_active=true`); return Array.isArray(d) ? d : d.results },
    staleTime: 60_000,
  })
}

/** Legacy S9036 Item Location Mapping (QC part): default stores for production and inspection. */
export function ProductionSettings() {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const locs = useLocations()
  const current = useQuery({ queryKey: ['/production/settings'], queryFn: () => api<QualitySettings>('/production/settings/') })
  const [form, setForm] = useState<QualitySettings | null>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => { if (current.data) setForm(current.data) }, [current.data])
  const save = useMutation({
    mutationFn: () => api<QualitySettings>('/production/settings/', { method: 'PUT', json: form }),
    onSuccess: (d) => { queryClient.setQueryData(['/production/settings'], d); setSaved(true) },
  })
  if (!form) return <Loading />
  const editable = can('production.change_qualitysettings')
  const pick = (k: Exclude<keyof QualitySettings, 'pdi_doc_ref'>, label: string, hint: string) => (
    <Field label={label} hint={hint} error={fieldError(save.error, k)}>
      <Select value={form[k] ?? ''} placeholder="Not set" disabled={!editable} options={locOptions(locs.data)}
        onChange={(v) => { setSaved(false); setForm({ ...form, [k]: v ? Number(v) : null }) }} />
    </Field>
  )
  return (
    <div>
      <PageHeader title="Production settings" code="S9036" icon={RiSettings3Line} description="Which store parts go to after production and inspection.">
        {editable && <Button tone="primary" icon={RiSaveLine} disabled={save.isPending} onClick={() => save.mutate()}>Save</Button>}
      </PageHeader>
      <ErrorBanner error={save.error ?? current.error} />
      {saved && <Notice tone="success">Saved.</Notice>}
      <Card>
        <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
          {pick('qc_hold_location', 'QC hold store', 'Production of items that need inspection waits here.')}
          {pick('finished_location', 'Finished goods store', 'Accepted parts go here unless the BOM names another store.')}
          {pick('rejection_location', 'Rejection store', 'Parts rejected in production or at inspection.')}
          {pick('rework_location', 'Rework store', 'Held parts sent for rework.')}
          <Field label="PDI sheet document no." wide hint="Printed in the top corner of the PDI sheet, e.g. QA-F-005 Rev 01 dt 07.01.2022" error={fieldError(save.error, 'pdi_doc_ref')}>
            <TextInput value={form.pdi_doc_ref ?? ''} maxLength={150} disabled={!editable} onChange={(v) => { setSaved(false); setForm({ ...form, pdi_doc_ref: v }) }} />
          </Field>
        </FormGrid>
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- BOM / process (S1017)

const APPROVAL = [{ value: 'D', label: 'Draft' }, { value: 'A', label: 'Approved' }]
const itemCell = (r: { item_code?: string; item_name?: string }) => <span><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></span>

const BOM_COLUMNS: GridColumn<Bom>[] = [
  { key: 'item', label: 'Item', width: 280, fixed: true, filter: 'text', text: (r) => `${r.item_code} ${r.item_name}`,
    cell: (r) => <>{itemCell(r)}<UnitTag row={r} className="ml-1.5" /></> },
  { key: 'process', label: 'Process', width: 110, filter: 'text', text: (r) => r.location_code, cell: (r) => r.location_code },
  { key: 'rev', label: 'Rev.', width: 70, align: 'right', filter: 'number', cell: (r) => r.rev_no },
  { key: 'rev_date', label: 'Rev. date', width: 110, filter: 'date', text: (r) => date(r.rev_date), cell: (r) => date(r.rev_date) },
  { key: 'materials', label: 'Materials', width: 240, filter: 'text', sortable: false, text: (r) => r.lines.map((l) => l.component_code).join(', '),
    cell: (r) => <span className="text-text-sub-600">{r.lines.map((l) => l.component_code).join(', ')}</span> },
  { key: 'cycle', label: 'Cycle (sec)', width: 100, align: 'right', filter: 'number', text: (r) => Number(r.cycle_time_sec) || '', cell: (r) => Number(r.cycle_time_sec) || '' },
  { key: 'jobwork', label: 'Job work', width: 90, filter: ACTIVE_FILTER, text: (r) => (r.is_jobwork ? 'Yes' : ''), cell: (r) => (r.is_jobwork ? 'Yes' : '') },
  { key: 'status', label: 'Status', width: 120, filter: { options: APPROVAL }, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

export function BomList() {
  return useIsPhone() ? <BomListPhone /> : <BomListGrid />
}

function BomListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(BOM_COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) => api<Page<Bom>>(`/production/boms/${qs({ ...grid.params, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({ queryKey: ['/production/boms', grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  const actions: GridAction[] = can('production.add_bom') ? [{ label: 'New BOM', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/production/boms/new') }] : []
  return (
    <div>
      <PageHeader title="BOM / process" code="S1017" icon={RiNodeTree}
        description="What one part needs at each process (anodizing, coating …): materials per piece, the store they come from, cycle time and where good parts go. Approved revisions are locked." />
      <DataGrid listKey="production-boms" title="BOM / process" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/production/boms/${r.id}`)} actions={actions} noun="BOMs"
        onRefresh={() => void list.refetch()} empty="No BOM matches." />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function BomListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<Bom>('/production/boms/', { search: debounced, status }, true)
  return (
    <div>
      <PageHeader title="BOM / process" code="S1017" icon={RiNodeTree}
        description="What one part needs at each process (anodizing, coating …): materials per piece, the store they come from, cycle time and where good parts go. Approved revisions are locked.">
        {can('production.add_bom') && <ButtonLink tone="primary" icon={RiAddLine} to="/production/boms/new">New BOM</ButtonLink>}
      </PageHeader>
      <div className="mb-3 flex flex-col gap-2">
        <TextInput icon={RiSearchLine} className="w-full" aria-label="Search" placeholder="Item or process" value={search} onChange={setSearch} />
        <Select aria-label="Status" className="w-full" value={status} placeholder="All" options={[{ value: 'D', label: 'Draft' }, { value: 'A', label: 'Approved' }]} onChange={setStatus} />
      </div>
      <CardList list={cards} noun="BOMs" getKey={(r) => r.id} empty="No BOM yet." onOpen={(r) => navigate(`/production/boms/${r.id}`)} render={(r) => (
        <ListCard title={r.item_code} right={<span className="text-paragraph-sm text-text-sub-600">{r.location_code} · rev {r.rev_no}</span>}
          subtitle={r.item_name}
          meta={[r.lines.map((l) => l.component_code).join(', '), r.is_jobwork ? 'job work' : ''].filter(Boolean).join(' · ')}
          status={<StatusBadge status={r.status} label={r.status_display} />} />
      )} />
    </div>
  )
}

type BomForm = Omit<Partial<Bom>, 'lines'> & { lines: BomLine[] }
const blankLine = (): BomLine => ({ component: null, qty: '1', waste_pct: '0', is_customer_supplied: false, issue_location: null })

export function BomEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const locs = useLocations()
  const isPhone = useIsPhone()
  const [form, setForm] = useState<BomForm>({ rev_date: today(), cycle_time_sec: '0', is_jobwork: false, remarks: '', output_location: null, lines: [blankLine()] })
  const [notice, setNotice] = useState('')
  const bom = useQuery({ queryKey: ['/production/boms', id], queryFn: () => api<Bom>(`/production/boms/${id}/`), enabled: !isNew })
  useEffect(() => { if (bom.data) setForm({ ...bom.data }) }, [bom.data])
  const status = bom.data?.status ?? 'D'
  const editable = status === 'D' && can(isNew ? 'production.add_bom' : 'production.change_bom')
  const set = (patch: Partial<BomForm>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<BomLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const done = (saved: Bom, msg: string) => {
    queryClient.setQueryData(['/production/boms', String(saved.id)], saved)
    void queryClient.invalidateQueries({ queryKey: ['/production/boms'] })
    setNotice(msg)
    if (String(saved.id) !== id) navigate(`/production/boms/${saved.id}`, { replace: !isNew ? false : true })
  }
  const payload = () => ({ ...form, lines: form.lines.filter((l) => l.component).map(({ component, qty: q, waste_pct, is_customer_supplied, issue_location }) => ({ component, qty: q, waste_pct: waste_pct || '0', is_customer_supplied, issue_location })) })
  const save = useMutation({
    mutationFn: () => (isNew ? api<Bom>('/production/boms/', { method: 'POST', json: payload() }) : api<Bom>(`/production/boms/${id}/`, { method: 'PUT', json: payload() })),
    onSuccess: (b) => done(b, 'Saved as a draft. Approve it to use it in work orders.'),
  })
  const act = useMutation({
    mutationFn: async (verb: 'approve' | 'new-revision') => {
      if (verb === 'approve' && editable) await save.mutateAsync() // approve what is on screen, not the last save
      return api<Bom>(`/production/boms/${id}/${verb}/`, { method: 'POST', json: {} })
    },
    onSuccess: (b, verb) => done(b, verb === 'approve' ? `Revision ${b.rev_no} approved.` : `Revision ${b.rev_no} opened as a draft. Change it, then approve.`),
  })
  if (!isNew && bom.isLoading) return <Loading />
  const err = save.error ?? act.error
  return (
    <div>
      <PageHeader title={isNew ? 'New BOM / process' : `BOM ${bom.data?.item_code} @ ${bom.data?.location_code} · rev ${bom.data?.rev_no}`} code="S1017" icon={RiNodeTree}
        badge={!isNew ? <StatusBadge status={status} label={bom.data?.status_display} /> : undefined}
        description="For job work, enter the customer's part itself as a material (tick “customer's”) so it is taken from the job work store.">
        <ButtonLink icon={RiArrowLeftLine} to="/production/boms">List</ButtonLink>
        {!isNew && status === 'A' && can('production.add_bom') && <Button icon={RiFileCopyLine} onClick={() => act.mutate('new-revision')} disabled={act.isPending}>New revision</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save draft</Button>}
        {!isNew && status === 'D' && can('production.approve_bom') && <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => act.mutate('approve')} disabled={act.isPending}>Approve</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      <div className="flex flex-col gap-6">
        <Card title="Item and process">
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Item made" error={fieldError(err, 'item')} wide>
              <Lookup<Item> endpoint="/masters/items/" value={form.item ?? null} disabled={!isNew} display={(i) => `${i.code} - ${i.name}`} onChange={(v) => set({ item: v ?? undefined })} aria-label="Item" />
            </Field>
            <Field label="Process (location)" error={fieldError(err, 'location')}>
              <Select value={form.location ?? ''} disabled={!isNew} options={locOptions(locs.data)} onChange={(v) => set({ location: Number(v) })} />
            </Field>
            <Field label="Revision date"><TextInput type="date" value={form.rev_date} onChange={(v) => set({ rev_date: v })} /></Field>
            <Field label="Cycle time (sec / piece)"><TextInput type="number" step="any" align="right" value={form.cycle_time_sec} onChange={(v) => set({ cycle_time_sec: v })} /></Field>
            <Field label="Good parts go to" hint="Blank = finished goods store from settings">
              <Select value={form.output_location ?? ''} placeholder="Default" options={locOptions(locs.data)} onChange={(v) => set({ output_location: v ? Number(v) : null })} />
            </Field>
            <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
            <Checkbox label="Job work (customer's material)" checked={Boolean(form.is_jobwork)} onChange={(v) => set({ is_jobwork: v })} className="self-end pb-2" />
          </FormGrid>
        </Card>
        <Card title="Materials per piece" bodyClassName="p-3"
          actions={editable && !isPhone ? <Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => set({ lines: [...form.lines, blankLine()] })}>Add material</Button> : undefined}>
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {isPhone ? (
            <BomPhoneLines lines={form.lines} editable={editable} locations={locs.data ?? []} setLine={setLine}
              removeLine={(i) => set({ lines: form.lines.filter((_, j) => j !== i) })}
              addLine={() => { set({ lines: [...form.lines, blankLine()] }); return form.lines.length }} />
          ) : (
          <Table dense>
            <thead><tr><Th className="w-8">#</Th><Th className="min-w-[280px]">Material</Th><Th align="right">Qty per piece</Th><Th align="right">Waste %</Th><Th>Taken from</Th><Th>Customer's</Th>{editable && <Th />}</tr></thead>
            <tbody>
              {form.lines.map((l, i) => (
                <Tr key={i}>
                  <Td muted>{i + 1}</Td>
                  <Td>{editable
                    ? <Lookup<Item> endpoint="/masters/items/" size="xsmall" value={l.component} display={(it) => `${it.code} - ${it.name}`} aria-label={`Material ${i + 1}`} onChange={(v) => setLine(i, { component: v })} />
                    : <span><span className="font-medium">{l.component_code}</span> <span className="text-text-sub-600">{l.component_name}</span></span>}</Td>
                  <Td align="right">{editable ? <TextInput size="xsmall" className="w-28" align="right" type="number" step="any" aria-label={`Quantity ${i + 1}`} value={l.qty} onChange={(v) => setLine(i, { qty: v })} /> : `${Number(l.qty)} ${l.uom ?? ''}`}</Td>
                  <Td align="right">{editable ? <TextInput size="xsmall" className="w-20" align="right" type="number" step="any" aria-label={`Waste ${i + 1}`} value={l.waste_pct} onChange={(v) => setLine(i, { waste_pct: v })} /> : Number(l.waste_pct) || ''}</Td>
                  <Td>{editable
                    ? <Select size="xsmall" className="w-48" aria-label={`Store ${i + 1}`} value={l.issue_location ?? ''} placeholder="Store on the entry" options={locOptions(locs.data)} onChange={(v) => setLine(i, { issue_location: v ? Number(v) : null })} />
                    : l.issue_location_code || <span className="text-text-sub-600">store on the entry</span>}</Td>
                  <Td>{editable ? <Checkbox label="" checked={l.is_customer_supplied} onChange={(v) => setLine(i, { is_customer_supplied: v })} /> : (l.is_customer_supplied ? 'Yes' : '')}</Td>
                  {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove material ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                </Tr>
              ))}
              {form.lines.length === 0 && <EmptyRow colSpan={7} icon={RiNodeTree}>Add the materials used for one piece.</EmptyRow>}
            </tbody>
          </Table>
          )}
        </Card>
      </div>
    </div>
  )
}

/** BOM materials on a phone: a card per material; a tap opens it in a sheet with every column of the table. */
function BomPhoneLines({ lines, editable, locations, setLine, removeLine, addLine }: {
  lines: BomLine[]; editable: boolean; locations: Location[]
  setLine: (i: number, patch: Partial<BomLine>) => void; removeLine: (i: number) => void; addLine: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.component, removeLine)
  const at = open?.i ?? -1
  const l = at >= 0 ? lines[at] : undefined
  return (
    <div>
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ x, i }) => x.id ?? `n${i}`} empty="Add the materials used for one piece."
        onOpen={editable ? ({ i }) => setOpen({ i, isNew: false }) : undefined}
        render={({ x }) => (
          <span className="flex min-w-0 flex-col gap-0.5 text-left">
            <span className="truncate text-label-md text-text-strong-950">{x.component ? (x.component_code || 'Material picked') : <span className="text-text-sub-600">Pick a material</span>}</span>
            <span className="truncate text-paragraph-sm text-text-sub-600">{x.component ? x.component_name : 'Tap to choose the material'}</span>
            {x.component && (
              <CardFigures items={[
                ['Per piece', `${Number(x.qty) || 0} ${x.uom ?? ''}`],
                ['Waste', `${Number(x.waste_pct) || 0}%`],
                ['From', x.issue_location_code || locations.find((loc) => loc.id === x.issue_location)?.code || 'entry'],
              ]} />
            )}
            {x.is_customer_supplied && <span className="text-paragraph-sm text-primary-base">Customer's material</span>}
          </span>
        )} />
      {editable && <AddLineButton label="Add material" onClick={() => setOpen({ i: addLine(), isNew: true })} />}
      <Sheet open={Boolean(l)} onClose={close} icon={RiNodeTree} title={l ? (open?.isNew ? 'New material' : `Material ${at + 1}`) : ''}
        footer={l && (
          <>
            <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(at); setOpen(null) }}>Remove</Button>
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Material">
              <Lookup<Item> endpoint="/masters/items/" size="medium" value={l.component} display={(it) => `${it.code} - ${it.name}`} aria-label="Material"
                onChange={(v, rec) => setLine(at, { component: v, component_code: rec?.code, component_name: rec?.name, uom: rec?.uom_code })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Quantity per piece${l.uom ? ` (${l.uom})` : ''}`}>
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.qty} onChange={(v) => setLine(at, { qty: v })} />
              </Field>
              <Field label="Waste %">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.waste_pct} onChange={(v) => setLine(at, { waste_pct: v })} />
              </Field>
            </div>
            <Field label="Taken from" hint="Blank = the store chosen on the production entry">
              <Select value={l.issue_location ?? ''} placeholder="Store on the entry" options={locOptions(locations)}
                onChange={(v) => setLine(at, { issue_location: v ? Number(v) : null, issue_location_code: locations.find((loc) => String(loc.id) === v)?.code })} />
            </Field>
            <Checkbox label="Customer's material (job work: taken from the job work store)" checked={l.is_customer_supplied} onChange={(v) => setLine(at, { is_customer_supplied: v })} />
          </div>
        )}
      </Sheet>
    </div>
  )
}

// ---------------------------------------------------------------- inspection check sheets (S1041)

const SHEET_COLUMNS: GridColumn<CheckSheet>[] = [
  { key: 'item', label: 'Item', width: 300, fixed: true, filter: 'text', text: (r) => `${r.item_code} ${r.item_name}`,
    cell: (r) => <>{itemCell(r)}<UnitTag row={r} className="ml-1.5" /></> },
  { key: 'rev', label: 'Rev.', width: 70, align: 'right', filter: 'number', cell: (r) => r.rev_no },
  { key: 'rev_date', label: 'Rev. date', width: 110, filter: 'date', text: (r) => date(r.rev_date), cell: (r) => date(r.rev_date) },
  { key: 'parameters', label: 'Parameters', width: 320, filter: 'text', sortable: false, text: (r) => r.parameters.map((p) => p.parameter).join(', '),
    cell: (r) => <span className="text-text-sub-600">{r.parameters.map((p) => p.parameter).join(', ')}</span> },
  { key: 'status', label: 'Status', width: 120, filter: { options: APPROVAL }, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

export function CheckSheetList() {
  return useIsPhone() ? <CheckSheetListPhone /> : <CheckSheetListGrid />
}

/** On a phone: check sheets as cards that load 30 at a time. */
function CheckSheetListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<CheckSheet>('/production/check-sheets/', { search: debounced }, true)
  return (
    <div>
      <PageHeader title="Inspection check sheets" code="S1041" icon={RiListCheck3}
        description="What QC checks on each part, with limits. Readings outside the limits are marked not OK automatically.">
        {can('production.add_inspectionplan') && <ButtonLink tone="primary" icon={RiAddLine} to="/production/check-sheets/new">New check sheet</ButtonLink>}
      </PageHeader>
      <TextInput icon={RiSearchLine} className="mb-3 w-full" aria-label="Search" placeholder="Item" value={search} onChange={setSearch} />
      <CardList list={cards} noun="check sheets" getKey={(r) => r.id} empty="No check sheets yet." onOpen={(r) => navigate(`/production/check-sheets/${r.id}`)} render={(r) => (
        <ListCard title={r.item_code} right={<span className="text-paragraph-sm text-text-sub-600">rev {r.rev_no}</span>}
          subtitle={r.item_name} meta={r.parameters.map((p) => p.parameter).join(', ')}
          status={<StatusBadge status={r.status} label={r.status_display} />} />
      )} />
    </div>
  )
}

function CheckSheetListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(SHEET_COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) => api<Page<CheckSheet>>(`/production/check-sheets/${qs({ ...grid.params, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({ queryKey: ['/production/check-sheets', grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  const actions: GridAction[] = can('production.add_inspectionplan')
    ? [{ label: 'New check sheet', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/production/check-sheets/new') }] : []
  return (
    <div>
      <PageHeader title="Inspection check sheets" code="S1041" icon={RiListCheck3}
        description="What QC checks on each part, with limits. Readings outside the limits are marked not OK automatically." />
      <DataGrid listKey="production-check-sheets" title="Inspection check sheets" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/production/check-sheets/${r.id}`)} actions={actions} noun="check sheets"
        onRefresh={() => void list.refetch()} empty="No check sheet matches." />
    </div>
  )
}

type SheetForm = Omit<Partial<CheckSheet>, 'parameters'> & { parameters: InspectionParameter[] }
const blankParam = (): InspectionParameter => ({ parameter: '', method: '', specification: '', instrument: '', target: null, lsl: null, usl: null, sample_size: 1 })

export function CheckSheetEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const isPhone = useIsPhone()
  const [form, setForm] = useState<SheetForm>({ rev_date: today(), remarks: '', parameters: [blankParam()] })
  const [notice, setNotice] = useState('')
  const sheet = useQuery({ queryKey: ['/production/check-sheets', id], queryFn: () => api<CheckSheet>(`/production/check-sheets/${id}/`), enabled: !isNew })
  useEffect(() => { if (sheet.data) setForm({ ...sheet.data }) }, [sheet.data])
  const status = sheet.data?.status ?? 'D'
  const editable = status === 'D' && can(isNew ? 'production.add_inspectionplan' : 'production.change_inspectionplan')
  const set = (patch: Partial<SheetForm>) => setForm((f) => ({ ...f, ...patch }))
  const setP = (i: number, patch: Partial<InspectionParameter>) => set({ parameters: form.parameters.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  const done = (saved: CheckSheet, msg: string) => {
    queryClient.setQueryData(['/production/check-sheets', String(saved.id)], saved)
    void queryClient.invalidateQueries({ queryKey: ['/production/check-sheets'] })
    setNotice(msg)
    if (String(saved.id) !== id) navigate(`/production/check-sheets/${saved.id}`, { replace: isNew })
  }
  const num = (v: string | null) => (v === '' || v == null ? null : v)
  const payload = () => ({ ...form, parameters: form.parameters.filter((p) => p.parameter.trim()).map((p) => ({ ...p, target: num(p.target), lsl: num(p.lsl), usl: num(p.usl), sample_size: p.sample_size || 1 })) })
  const save = useMutation({
    mutationFn: () => (isNew ? api<CheckSheet>('/production/check-sheets/', { method: 'POST', json: payload() }) : api<CheckSheet>(`/production/check-sheets/${id}/`, { method: 'PUT', json: payload() })),
    onSuccess: (s) => done(s, 'Saved as a draft. Approve it so QC uses it.'),
  })
  const act = useMutation({
    mutationFn: async (verb: 'approve' | 'new-revision') => {
      if (verb === 'approve' && editable) await save.mutateAsync() // approve what is on screen, not the last save
      return api<CheckSheet>(`/production/check-sheets/${id}/${verb}/`, { method: 'POST', json: {} })
    },
    onSuccess: (s, verb) => done(s, verb === 'approve' ? `Revision ${s.rev_no} approved.` : `Revision ${s.rev_no} opened as a draft.`),
  })
  if (!isNew && sheet.isLoading) return <Loading />
  const err = save.error ?? act.error
  const cell = (i: number, k: keyof InspectionParameter, w: string, numeric = false) => (
    <TextInput size="xsmall" className={w} align={numeric ? 'right' : undefined} type={numeric ? 'number' : 'text'} step="any" aria-label={`${k} ${i + 1}`}
      value={(form.parameters[i][k] ?? '') as string} onChange={(v) => setP(i, { [k]: k === 'sample_size' ? Number(v) || 1 : v } as Partial<InspectionParameter>)} />
  )
  return (
    <div>
      <PageHeader title={isNew ? 'New check sheet' : `Check sheet ${sheet.data?.item_code} · rev ${sheet.data?.rev_no}`} code="S1041" icon={RiListCheck3}
        badge={!isNew ? <StatusBadge status={status} label={sheet.data?.status_display} /> : undefined}
        description="Give lower and upper limits for measured checks; leave them blank for visual checks, which QC marks OK or not OK.">
        <ButtonLink icon={RiArrowLeftLine} to="/production/check-sheets">List</ButtonLink>
        {!isNew && status === 'A' && can('production.add_inspectionplan') && <Button icon={RiFileCopyLine} onClick={() => act.mutate('new-revision')} disabled={act.isPending}>New revision</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save draft</Button>}
        {!isNew && status === 'D' && can('production.approve_inspectionplan') && <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => act.mutate('approve')} disabled={act.isPending}>Approve</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      <div className="flex flex-col gap-6">
        <Card title="Item">
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Item" error={fieldError(err, 'item')} wide>
              <Lookup<Item> endpoint="/masters/items/" value={form.item ?? null} disabled={!isNew} display={(i) => `${i.code} - ${i.name}`} onChange={(v) => set({ item: v ?? undefined })} aria-label="Item" />
            </Field>
            <Field label="Revision date"><TextInput type="date" value={form.rev_date} onChange={(v) => set({ rev_date: v })} /></Field>
            <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
        </Card>
        <Card title="Checks" bodyClassName="p-3" actions={editable && !isPhone ? <Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => set({ parameters: [...form.parameters, blankParam()] })}>Add check</Button> : undefined}>
          {(fieldError(err, 'parameters') || fieldError(err, 'lsl')) && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'parameters') ?? fieldError(err, 'lsl')}</p>}
          {isPhone ? (
            <ParamPhoneLines params={form.parameters} editable={editable} setP={setP}
              removeParam={(i) => set({ parameters: form.parameters.filter((_, j) => j !== i) })}
              addParam={() => { set({ parameters: [...form.parameters, blankParam()] }); return form.parameters.length }} />
          ) : (
          <Table dense>
            <thead><tr><Th className="w-8">#</Th><Th>Check</Th><Th>Method</Th><Th>Specification</Th><Th>Instrument</Th><Th align="right">Lower limit</Th><Th align="right">Upper limit</Th><Th align="right">Samples</Th>{editable && <Th />}</tr></thead>
            <tbody>
              {form.parameters.map((p, i) => editable ? (
                <Tr key={i}>
                  <Td muted>{i + 1}</Td><Td>{cell(i, 'parameter', 'w-52')}</Td><Td>{cell(i, 'method', 'w-28')}</Td><Td>{cell(i, 'specification', 'w-44')}</Td>
                  <Td>{cell(i, 'instrument', 'w-36')}</Td><Td align="right">{cell(i, 'lsl', 'w-24', true)}</Td><Td align="right">{cell(i, 'usl', 'w-24', true)}</Td>
                  <Td align="right">{cell(i, 'sample_size', 'w-16', true)}</Td>
                  <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove check ${i + 1}`} onClick={() => set({ parameters: form.parameters.filter((_, j) => j !== i) })} /></Td>
                </Tr>
              ) : (
                <Tr key={i}>
                  <Td muted>{i + 1}</Td><Td strong>{p.parameter}</Td><Td muted>{p.method}</Td><Td>{p.specification}</Td><Td muted>{p.instrument}</Td>
                  <Td align="right">{p.lsl != null ? Number(p.lsl) : ''}</Td><Td align="right">{p.usl != null ? Number(p.usl) : ''}</Td><Td align="right">{p.sample_size}</Td>
                </Tr>
              ))}
              {form.parameters.length === 0 && <EmptyRow colSpan={9} icon={RiListCheck3}>Add the checks QC does.</EmptyRow>}
            </tbody>
          </Table>
          )}
        </Card>
      </div>
    </div>
  )
}

/** Check sheet checks on a phone: a card per check with its limits; a tap opens every column in a sheet. */
function ParamPhoneLines({ params, editable, setP, removeParam, addParam }: {
  params: InspectionParameter[]; editable: boolean
  setP: (i: number, patch: Partial<InspectionParameter>) => void; removeParam: (i: number) => void; addParam: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !params[i]?.parameter.trim(), removeParam)
  const at = open?.i ?? -1
  const p = at >= 0 ? params[at] : undefined
  const limits = (x: InspectionParameter) => (x.lsl != null && x.lsl !== '') || (x.usl != null && x.usl !== '')
    ? `${x.lsl != null && x.lsl !== '' ? Number(x.lsl) : '–'} to ${x.usl != null && x.usl !== '' ? Number(x.usl) : '–'}` : 'OK / not OK'
  const text = (k: 'parameter' | 'method' | 'specification' | 'instrument', label: string) => (
    <Field label={label}><TextInput size="medium" value={p?.[k] ?? ''} onChange={(v) => setP(at, { [k]: v })} /></Field>
  )
  return (
    <div>
      <Cards items={params.map((x, i) => ({ x, i }))} getKey={({ x, i }) => x.id ?? `n${i}`} empty="Add the checks QC does."
        onOpen={editable ? ({ i }) => setOpen({ i, isNew: false }) : undefined}
        render={({ x, i }) => (
          <span className="flex min-w-0 flex-col gap-0.5 text-left">
            <span className="truncate text-label-md text-text-strong-950">{x.parameter.trim() ? `${i + 1}. ${x.parameter}` : <span className="text-text-sub-600">Name the check</span>}</span>
            {(x.specification || x.method || x.instrument) && <span className="truncate text-paragraph-sm text-text-sub-600">{[x.specification, x.method, x.instrument].filter(Boolean).join(' · ')}</span>}
            {x.parameter.trim() && <CardFigures items={[['Limits', limits(x)], ['Samples', x.sample_size || 1], ['', '']]} />}
          </span>
        )} />
      {editable && <AddLineButton label="Add check" onClick={() => setOpen({ i: addParam(), isNew: true })} />}
      <Sheet open={Boolean(p)} onClose={close} icon={RiListCheck3} title={p ? (open?.isNew ? 'New check' : `Check ${at + 1}`) : ''}
        footer={p && (
          <>
            <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeParam(at); setOpen(null) }}>Remove</Button>
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {p && (
          <div className="flex flex-col gap-4 pb-2">
            {text('parameter', 'Check')}
            {text('specification', 'Specification')}
            <div className="grid grid-cols-2 gap-3">
              {text('method', 'Method')}
              {text('instrument', 'Instrument')}
              <Field label="Lower limit" hint="Blank for a visual check">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={p.lsl ?? ''} onChange={(v) => setP(at, { lsl: v })} />
              </Field>
              <Field label="Upper limit">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={p.usl ?? ''} onChange={(v) => setP(at, { usl: v })} />
              </Field>
              <Field label="Samples">
                <TextInput size="medium" align="right" type="number" inputMode="numeric" value={String(p.sample_size ?? 1)} onChange={(v) => setP(at, { sample_size: Number(v) || 1 })} />
              </Field>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  )
}
