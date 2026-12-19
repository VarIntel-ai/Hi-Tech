import {
  RiAddLine, RiArrowLeftLine, RiCloseCircleLine, RiDeleteBinLine, RiErrorWarningLine, RiFlaskLine, RiHammerLine, RiSaveLine,
  RiSendPlaneLine, RiToolsLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Sheet, SheetTotal } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import {
  Button, ButtonLink, Card, cn, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, IconButton, InlineField, Loading, Modal, Notice,
  PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useDebounced } from '../../components/ui'
import { date, firstOfMonth, qty, today } from '../../format'
import { PhoneFilters, useSeries } from '../purchase/common'
import { locOptions, useLocations, useProdList } from './Masters'
import type { Machine, Operator, PendingWoLine, ProductionEntry, ProductionLine, Reason, ReasonQty, Shift } from './types'
import { UnitTag } from '../../components/UnitTag'
import { SeriesSelect, useDocSeries } from '../../series'

const STATUSES = [{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]
const n = (v: string | number | null | undefined) => Number(v || 0)

const ENTRY_COLUMNS: GridColumn<ProductionEntry>[] = [
  { key: 'number', label: 'Number', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number || '—'}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
  { key: 'shift', label: 'Shift', width: 90, filter: 'text', text: (r) => r.shift_code, cell: (r) => <span className="text-text-sub-600">{r.shift_code}</span> },
  { key: 'items', label: 'Items', width: 260, filter: 'text', text: (r) => r.lines.map((l) => l.item_code).join(', '), cell: (r) => r.lines.map((l) => l.item_code).join(', ') },
  { key: 'made', label: 'Made', width: 100, align: 'right', filter: 'number', text: (r) => r.totals.prod_qty, cell: (r) => qty(r.totals.prod_qty) },
  { key: 'rejected', label: 'Rejected', width: 100, align: 'right', filter: 'number', text: (r) => r.totals.rej_qty,
    cell: (r) => (n(r.totals.rej_qty) ? <span className="text-error-base">{qty(r.totals.rej_qty)}</span> : '') },
  { key: 'good', label: 'Good', width: 100, align: 'right', filter: 'number', text: (r) => r.totals.ok_qty, cell: (r) => <span className="font-medium">{qty(r.totals.ok_qty)}</span> },
  { key: 'status', label: 'Status', width: 130, filter: { options: STATUSES }, text: (r) => r.status_display, cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

export function ProductionList() {
  return useIsPhone() ? <ProductionListPhone /> : <ProductionListGrid />
}

function ProductionListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(ENTRY_COLUMNS, { status: '', from: firstOfMonth(), to: today() }, '-date')
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const fetchPage = (p: number, size: number) =>
    api<Page<ProductionEntry>>(`/production/entries/${qs({ ...grid.params, from: undefined, to: undefined, status, date_from: from, date_to: to, page: p, page_size: size })}`, { allUnits: true })
  const list = useQuery({ queryKey: ['/production/entries', grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  const actions: GridAction[] = can('production.add_productionentry')
    ? [{ label: 'New entry', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/production/entries/new') }] : []
  return (
    <div>
      <PageHeader title="Production entry" code="S4004" icon={RiToolsLine}
        description="What was made each shift against work orders: good and rejected quantity, machine, operator and hours. Posting uses up material by the BOM and puts the parts in stock (or in QC hold)." />
      <DataGrid listKey="production-entries" title="Production entry" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/production/entries/${r.id}`)} actions={actions} noun="entries"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty="No production matches. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-40" value={f.draft.status} placeholder="All statuses" options={STATUSES} onChange={(v) => f.apply({ status: v })} />
        </>} />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function ProductionListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState(firstOfMonth())
  const [to, setTo] = useState(today())
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<ProductionEntry>('/production/entries/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, true)
  return (
    <div>
      <PageHeader title="Production entry" code="S4004" icon={RiToolsLine}
        description="What was made each shift against work orders: good and rejected quantity, machine, operator and hours. Posting uses up material by the BOM and puts the parts in stock (or in QC hold).">
        {can('production.add_productionentry') && <ButtonLink tone="primary" icon={RiAddLine} to="/production/entries/new">New entry</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="Number, item, work order"
        from={from} to={to} onFrom={setFrom} onTo={setTo} status={status} onStatus={setStatus} statuses={STATUSES} />
      <CardList list={cards} noun="entries" getKey={(r) => r.id} empty="No production in this period." onOpen={(r) => navigate(`/production/entries/${r.id}`)}
        render={(r) => (
          <ListCard title={r.number || 'Draft'} right={`${qty(r.totals.ok_qty)} good`} subtitle={r.lines.map((l) => l.item_code).join(', ')}
            meta={[date(r.date), r.shift_code, n(r.totals.rej_qty) ? `${qty(r.totals.rej_qty)} rejected` : ''].filter(Boolean).join(' · ')}
            status={<StatusBadge status={r.status} label={r.status_display} />} />
        )} />
    </div>
  )
}

type Line = ProductionLine & { key: string }
type Form = Omit<Partial<ProductionEntry>, 'lines'> & { lines: Line[] }
let seq = 0

export function ProductionEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>({ date: today(), shift: null, remarks: '', lines: [] })
  const [process, setProcess] = useState<number | null>(Number(params.get('location')) || null)
  const [notice, setNotice] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [reasonsFor, setReasonsFor] = useState<number | null>(null)
  // On a phone the reasons open from a line's sheet, which closes to make room; it opens again when they are done.
  const [backToSheet, setBackToSheet] = useState(false)
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)

  const entry = useQuery({ queryKey: ['/production/entries', id], queryFn: () => api<ProductionEntry>(`/production/entries/${id}/`), enabled: !isNew })
  const series = useSeries('PE')
  const locs = useLocations()
  const shifts = useProdList<Shift>('/production/shifts/')
  const machines = useProdList<Machine>('/production/machines/')
  const operators = useProdList<Operator>('/production/operators/')
  const status = entry.data?.status ?? 'D'
  const editable = status === 'D' && can(isNew ? 'production.add_productionentry' : 'production.change_productionentry')
  const pending = useQuery({
    queryKey: ['/production/entries/pending-lines', process, isNew ? null : id],
    queryFn: () => api<PendingWoLine[]>(`/production/entries/pending-lines/${qs({ location: process, entry: isNew ? undefined : id })}`),
    enabled: editable,
  })

  useEffect(() => { if (entry.data) setForm({ ...entry.data, lines: entry.data.lines.map((l) => ({ ...l, key: `s${l.id}` })) }) }, [entry.data])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))
  useEffect(() => {
    if (isNew && !form.from_location && locs.data?.length) setForm((f) => ({ ...f, from_location: (locs.data.find((l) => l.code === 'RMS') ?? locs.data[0]).id }))
  }, [isNew, form.from_location, locs.data])

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<Line>) => setForm((f) => ({ ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }))
  const balances = new Map((pending.data ?? []).map((p) => [p.wo_line, p]))

  function add(p: PendingWoLine) {
    set({ lines: [...form.lines, {
      key: `n${++seq}`, wo_line: p.wo_line, wo_number: p.wo_number, lot_no: p.lot_no, party_name: p.party_name, item: p.item, item_code: p.item_code,
      item_name: p.item_name, uom: p.uom, prod_qty: p.balance_qty, rej_qty: '0', hours: '0', operator: null, machine: p.machine, to_location: p.output_location,
      reasons: [],
    }] })
  }

  const done = (saved: ProductionEntry, msg: string) => {
    queryClient.setQueryData(['/production/entries', String(saved.id)], saved)
    for (const k of ['/production/entries', '/production/entries/pending-lines', '/production/work-orders', '/production/inspections']) void queryClient.invalidateQueries({ queryKey: [k] })
    setNotice(msg)
    setCancelling(false)
    if (isNew) navigate(`/production/entries/${saved.id}`, { replace: true })
  }
  const payload = () => ({ ...form, lines: form.lines.map((l) => ({
    wo_line: l.wo_line, prod_qty: l.prod_qty || '0', rej_qty: l.rej_qty || '0', hours: l.hours || '0', operator: l.operator, machine: l.machine,
    to_location: l.to_location, reasons: l.reasons.filter((r) => n(r.qty)).map((r) => ({ reason: r.reason, qty: r.qty })),
  })) })
  const save = useMutation({
    mutationFn: () => (isNew ? api<ProductionEntry>('/production/entries/', { method: 'POST', json: payload() }) : api<ProductionEntry>(`/production/entries/${id}/`, { method: 'PUT', json: payload() })),
    onSuccess: (e) => done(e, 'Saved as a draft. Check the material used below, then post.'),
  })
  const act = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'post' | 'cancel'; body?: unknown }) => {
      if (verb === 'post' && editable) await save.mutateAsync() // post what is on screen, not the last save
      return api<ProductionEntry>(`/production/entries/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (e, { verb }) => done(e, verb === 'post'
      ? `Posted as ${e.number}. ${e.lines.some((l) => l.needs_qc) ? 'Parts that need inspection are in QC hold.' : 'Good parts are in stock.'}`
      : 'Cancelled; material and parts are back where they were.'),
  })
  const remove = useMutation({
    mutationFn: () => api(`/production/entries/${id}/`, { method: 'DELETE' }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['/production/entries'] }); navigate('/production/entries') },
  })
  if (!isNew && entry.isLoading) return <Loading />
  const err = save.error ?? act.error ?? remove.error
  const e = entry.data
  const used = new Set(form.lines.map((l) => l.wo_line))
  const available = (pending.data ?? []).filter((p) => !used.has(p.wo_line))
  const machineOpts = (machines.data ?? []).map((m) => ({ value: m.id, label: m.code }))
  const operatorOpts = (operators.data ?? []).map((o) => ({ value: o.id, label: o.name }))
  const tot = (k: 'prod_qty' | 'rej_qty') => form.lines.reduce((s, l) => s + n(l[k]), 0)

  return (
    <div>
      <PageHeader title={isNew ? 'New production entry' : `Production ${e?.number || '(draft)'}`} code="S4004" icon={RiToolsLine}
        badge={!isNew ? <StatusBadge status={status} label={e?.status_display} /> : undefined}
        description="Pick the work order lines run in this shift, then enter how many were made and how many rejected.">
        <ButtonLink icon={RiArrowLeftLine} to="/production/entries">List</ButtonLink>
        {!isNew && status === 'D' && can('production.delete_productionentry') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => remove.mutate()} disabled={remove.isPending}>Delete draft</Button>}
        {status === 'P' && can('production.cancel_productionentry') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel entry</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save draft</Button>}
        {!isNew && status === 'D' && can('production.post_productionentry') && <Button tone="primary" icon={RiSendPlaneLine} onClick={() => { setNotice(''); act.mutate({ verb: 'post' }) }} disabled={act.isPending}>Post</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {e?.cancel_reason && <Notice tone="information">Cancelled: {e.cancel_reason}</Notice>}
      <div className="flex flex-col gap-6">
        <Card title="Entry">
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Series" error={fieldError(err, 'series')}>
              <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
            </Field>
            <Field label="Number"><TextInput readOnly value={form.number || '(on posting)'} /></Field>
            <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
            <Field label="Shift"><Select value={form.shift ?? ''} placeholder="—" options={(shifts.data ?? []).map((s) => ({ value: s.id, label: s.name }))} onChange={(v) => set({ shift: v ? Number(v) : null })} /></Field>
            <Field label="Use material from" hint="For BOM lines that do not name their own store" error={fieldError(err, 'from_location')}>
              <Select value={form.from_location ?? ''} options={locOptions(locs.data)} onChange={(v) => set({ from_location: Number(v) })} />
            </Field>
            <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
        </Card>

        {editable && (
          <Card title="Open work orders" icon={RiHammerLine} description="Approved work order lines with quantity still to make." bodyClassName="p-3"
            actions={<Select size="xsmall" className="w-56" aria-label="Process" value={process ?? ''} placeholder="All processes" options={locOptions(locs.data)} onChange={(v) => setProcess(v ? Number(v) : null)} />}>
            {isPhone ? (
              <Cards items={available} getKey={(p) => p.wo_line} empty={`No approved work order with a balance${process ? ' at this process' : ''}.`}
                onOpen={(p) => { add(p); setOpenLine(form.lines.length) }}
                render={(p) => (
                  <span className="flex min-w-0 flex-col gap-0.5 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">{p.item_code}</span>
                      <span className="flex shrink-0 items-center gap-1 text-label-sm text-primary-base"><RiAddLine className="size-4" aria-hidden />Add</span>
                    </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600">{p.item_name}</span>
                    <CardFigures items={[['To make', qty(p.balance_qty)], ['Planned', qty(p.plan_qty)], ['Process', p.location_code]]} />
                    <span className="text-paragraph-xs text-text-sub-600">{[p.wo_number, p.party_name, p.lot_no, p.machine_code].filter(Boolean).join(' · ')}</span>
                  </span>
                )} />
            ) : (
            <Table dense>
              <thead><tr><Th>Work order</Th><Th>Date</Th><Th>Customer / lot</Th><Th>Process</Th><Th>Item</Th><Th align="right">Planned</Th><Th align="right">To make</Th><Th>Machine</Th><Th /></tr></thead>
              <tbody>
                {available.map((p) => (
                  <Tr key={p.wo_line}>
                    <Td strong className="whitespace-nowrap">{p.wo_number}</Td><Td className="whitespace-nowrap">{date(p.wo_date)}</Td>
                    <Td muted>{[p.party_name, p.lot_no].filter(Boolean).join(' · ')}</Td><Td>{p.location_code}</Td>
                    <Td><span className="font-medium">{p.item_code}</span> <span className="text-text-sub-600">{p.item_name}</span></Td>
                    <Td align="right" className="tabular-nums">{qty(p.plan_qty)}</Td>
                    <Td align="right" strong className="tabular-nums">{qty(p.balance_qty)}</Td>
                    <Td muted>{p.machine_code}</Td>
                    <Td><Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => add(p)}>Add</Button></Td>
                  </Tr>
                ))}
                {!pending.isLoading && available.length === 0 && <EmptyRow colSpan={9} icon={RiHammerLine}>No approved work order with a balance{process ? ' at this process' : ''}.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </Card>
        )}

        <Card title="Production" icon={RiToolsLine} bodyClassName="p-3">
          {(fieldError(err, 'lines') || fieldError(err, 'non_field_errors')) && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines') ?? fieldError(err, 'non_field_errors')}</p>}
          {isPhone ? (
            <div>
              <Cards items={form.lines.map((l, i) => ({ l, i }))} getKey={({ l }) => l.key}
                empty={editable ? 'Tap an open work order line above to add it.' : 'No lines.'}
                onOpen={({ i }) => setOpenLine(i)}
                render={({ l }) => {
                  const rej = l.reasons.filter((r) => r.kind !== 'B').reduce((s, r) => s + n(r.qty), 0)
                  const mismatch = n(l.rej_qty) > 0 && rej !== n(l.rej_qty)
                  return (
                    <span className="flex min-w-0 flex-col gap-0.5 text-left">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                        {!editable && l.qc && (l.qc.inspection ? <StatusBadge status={l.qc.result} label={l.qc.result_display} /> : <span className="text-label-sm text-warning-base">QC waiting</span>)}
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                      <CardFigures items={[
                        ['Made', qty(l.prod_qty)],
                        ['Rejected', <span key="v" className={n(l.rej_qty) ? 'text-error-base' : ''}>{qty(l.rej_qty || 0)}</span>],
                        ['Good', qty(n(l.prod_qty) - n(l.rej_qty))],
                      ]} />
                      <span className={mismatch ? 'text-paragraph-xs text-error-base' : 'text-paragraph-xs text-text-sub-600'}>
                        {mismatch ? 'Rejection reasons don\'t add up · ' : ''}{[l.wo_number, l.operator_name ?? operatorOpts.find((o) => o.value === l.operator)?.label, l.machine_code ?? machineOpts.find((m) => m.value === l.machine)?.label].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  )
                }} />
              {form.lines.length > 0 && <SheetTotal label="Good parts in total" value={qty(tot('prod_qty') - tot('rej_qty'))} />}
              <ProdLineSheet line={openLine != null ? form.lines[openLine] : undefined} editable={editable} balance={openLine != null ? balances.get(form.lines[openLine]?.wo_line)?.balance_qty : undefined}
                machineOpts={machineOpts} operatorOpts={operatorOpts} locOpts={locOptions(locs.data)}
                onChange={(patch) => openLine != null && setLine(openLine, patch)} onClose={() => setOpenLine(null)}
                onReasons={() => { setReasonsFor(openLine); setBackToSheet(true); setOpenLine(null) }}
                onRemove={() => { if (openLine != null) set({ lines: form.lines.filter((_, j) => j !== openLine) }); setOpenLine(null) }} />
            </div>
          ) : (
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th><Th>Work order</Th><Th className={editable ? 'min-w-[200px]' : undefined}>Item</Th><Th align="right">Made</Th><Th align="right">Rejected</Th><Th align="right">Good</Th>
              <Th align="right">Hours</Th>{editable ? <><Th>Operator</Th><Th>Machine</Th></> : <Th>Operator / machine</Th>}<Th className={editable ? 'min-w-[160px]' : undefined}>Good parts to</Th><Th className="whitespace-nowrap">Reasons</Th>{!editable && <Th>QC</Th>}{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const bal = balances.get(l.wo_line)
                const rej = l.reasons.filter((r) => r.kind !== 'B').reduce((s, r) => s + n(r.qty), 0)
                const reasonMismatch = n(l.rej_qty) > 0 && rej !== n(l.rej_qty)
                return (
                  <Tr key={l.key}>
                    <Td muted>{i + 1}</Td>
                    <Td className="whitespace-nowrap">{l.wo_number}<div className="text-paragraph-xs text-text-sub-600">{[l.party_name, l.lot_no].filter(Boolean).join(' · ')}</div></Td>
                    <Td><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span>
                      {editable && bal && <div className="text-paragraph-xs text-text-sub-600">to make {qty(bal.balance_qty)}</div>}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" className="w-24" align="right" type="number" step="any" aria-label={`Made ${i + 1}`} value={l.prod_qty} onChange={(v) => setLine(i, { prod_qty: v })} /> : qty(l.prod_qty)}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" className="w-20" align="right" type="number" step="any" aria-label={`Rejected ${i + 1}`} value={l.rej_qty} onChange={(v) => setLine(i, { rej_qty: v })} /> : (n(l.rej_qty) ? qty(l.rej_qty) : '')}</Td>
                    <Td align="right" strong className="tabular-nums">{qty(n(l.prod_qty) - n(l.rej_qty))}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" className="w-16" align="right" type="number" step="any" aria-label={`Hours ${i + 1}`} value={l.hours} onChange={(v) => setLine(i, { hours: v })} /> : (n(l.hours) || '')}</Td>
                    {editable ? <>
                      <Td><Select size="xsmall" className="w-36" aria-label={`Operator ${i + 1}`} value={l.operator ?? ''} placeholder="—" options={operatorOpts} onChange={(v) => setLine(i, { operator: v ? Number(v) : null })} /></Td>
                      <Td><Select size="xsmall" className="w-28" aria-label={`Machine ${i + 1}`} value={l.machine ?? ''} placeholder="—" options={machineOpts} onChange={(v) => setLine(i, { machine: v ? Number(v) : null })} /></Td>
                    </> : <Td>{l.operator_name}<div className="text-paragraph-xs text-text-sub-600">{l.machine_code}</div></Td>}
                    <Td>{editable ? <Select size="xsmall" className="w-36 shrink-0" aria-label={`Good parts to ${i + 1}`} value={l.to_location ?? ''} placeholder="Default store" options={locOptions(locs.data)} onChange={(v) => setLine(i, { to_location: v ? Number(v) : null })} />
                      : l.to_location_code}</Td>
                    <Td className="whitespace-nowrap">
                      {(editable || l.reasons.length > 0) && (
                        <Button size="xsmall" tone={reasonMismatch ? 'danger' : l.reasons.length ? 'soft' : 'ghost'} icon={reasonMismatch ? RiErrorWarningLine : undefined} title={l.reasons.map((r) => `${r.reason_name ?? ''} ${Number(r.qty)}${r.kind === 'B' ? ' h' : ''}`).join(', ')} onClick={() => setReasonsFor(i)}>
                          {l.reasons.length ? `${l.reasons.length} reason${l.reasons.length > 1 ? 's' : ''}` : 'Add reasons'}
                        </Button>
                      )}
                    </Td>
                    {!editable && <Td className="whitespace-nowrap">{l.qc ? (l.qc.inspection ? <Link to={`/quality/inspections/${l.qc.inspection}`}><StatusBadge status={l.qc.result} label={l.qc.result_display} /></Link> : <span className="text-warning-base">waiting</span>) : <span className="text-text-sub-600">not needed</span>}</Td>}
                    {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                  </Tr>
                )
              })}
              {form.lines.length === 0 && <EmptyRow colSpan={12} icon={RiToolsLine}>Add lines from the open work orders above.</EmptyRow>}
            </tbody>
            {form.lines.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={3} align="right" className="font-normal text-text-sub-600">Total</Tf>
                <Tf align="right" className="tabular-nums">{qty(tot('prod_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(tot('rej_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(tot('prod_qty') - tot('rej_qty'))}</Tf>
                <Tf colSpan={editable ? 6 : 6} />
              </tr></tfoot>
            )}
          </Table>
          )}
        </Card>

        {e && e.lines.some((l) => l.consumption?.length) && (
          <Card title={status === 'D' ? 'Material that will be used' : 'Material used'} icon={RiFlaskLine} description="Worked out from each item's BOM for the quantity made." bodyClassName="p-3">
            {isPhone ? (
              <Cards items={e.lines.flatMap((l) => (l.consumption ?? []).map((c, j) => ({ l, c, k: `${l.id}-${j}` })))} getKey={(x) => x.k}
                render={({ l, c }) => (
                  <ListCard title={c.item_code} right={`${qty(c.qty)} ${c.uom}`} subtitle={c.item_name}
                    meta={[`for ${l.item_code}`, `from ${c.location_code}`, c.customer_supplied ? "customer's" : ''].filter(Boolean).join(' · ')} />
                )} />
            ) : (
            <Table dense>
              <thead><tr><Th>For</Th><Th>Material</Th><Th>From store</Th><Th align="right">Quantity</Th><Th>Unit</Th><Th>Customer's</Th></tr></thead>
              <tbody>
                {e.lines.flatMap((l) => (l.consumption ?? []).map((c, j) => (
                  <Tr key={`${l.id}-${j}`}>
                    <Td muted>{l.item_code}</Td>
                    <Td><span className="font-medium">{c.item_code}</span> <span className="text-text-sub-600">{c.item_name}</span></Td>
                    <Td>{c.location_code}</Td>
                    <Td align="right" className="tabular-nums">{qty(c.qty)}</Td>
                    <Td muted>{c.uom}</Td>
                    <Td>{c.customer_supplied ? 'Yes' : ''}</Td>
                  </Tr>
                )))}
              </tbody>
            </Table>
            )}
          </Card>
        )}
      </div>
      {reasonsFor !== null && form.lines[reasonsFor] && (
        <ReasonsDialog line={form.lines[reasonsFor]} editable={editable}
          onClose={() => { if (backToSheet) setOpenLine(reasonsFor); setBackToSheet(false); setReasonsFor(null) }}
          onApply={(reasons) => { setLine(reasonsFor, { reasons }); if (backToSheet) setOpenLine(reasonsFor); setBackToSheet(false); setReasonsFor(null) }} />
      )}
      {cancelling && <ReasonDialog title="Cancel this production entry?" busy={act.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => act.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
  )
}

type Opt = { value: number; label: string }

/** One production line on a phone: made, rejected, hours, who and where, and the rejection reasons. */
function ProdLineSheet({ line: l, editable, balance, machineOpts, operatorOpts, locOpts, onChange, onClose, onReasons, onRemove }: {
  line?: Line; editable: boolean; balance?: string; machineOpts: Opt[]; operatorOpts: Opt[]; locOpts: { value: number; label: string }[]
  onChange: (patch: Partial<Line>) => void; onClose: () => void; onReasons: () => void; onRemove: () => void
}) {
  const rej = l ? l.reasons.filter((r) => r.kind !== 'B').reduce((s, r) => s + n(r.qty), 0) : 0
  const mismatch = l ? n(l.rej_qty) > 0 && rej !== n(l.rej_qty) : false
  return (
    <Sheet open={Boolean(l)} onClose={onClose} icon={RiToolsLine} title={l?.item_code ?? ''}
      footer={l && (editable ? (
        <>
          <Button tone="danger" icon={RiDeleteBinLine} onClick={onRemove}>Remove</Button>
          <Button tone="primary" onClick={onClose}>Done</Button>
        </>
      ) : <Button onClick={onClose}>Close</Button>)}>
      {l && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{l.item_name}<br />{[l.wo_number, l.party_name, l.lot_no].filter(Boolean).join(' · ')}{balance ? ` · to make ${qty(balance)}` : ''}</p>
          <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <div className="grid grid-cols-2 gap-3">
            <Field label={l.uom ? `Made (${l.uom})` : 'Made'}>
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.prod_qty} onChange={(v) => onChange({ prod_qty: v })} />
            </Field>
            <Field label="Rejected">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rej_qty} onChange={(v) => onChange({ rej_qty: v })} />
            </Field>
            <Field label="Hours">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.hours} onChange={(v) => onChange({ hours: v })} />
            </Field>
            <Field label="Machine">
              <Select value={l.machine ?? ''} placeholder="—" options={machineOpts} onChange={(v) => onChange({ machine: v ? Number(v) : null, machine_code: machineOpts.find((m) => m.value === Number(v))?.label })} />
            </Field>
          </div>
          <Field label="Operator">
            <Select value={l.operator ?? ''} placeholder="—" options={operatorOpts} onChange={(v) => onChange({ operator: v ? Number(v) : null, operator_name: operatorOpts.find((o) => o.value === Number(v))?.label })} />
          </Field>
          <Field label="Good parts to">
            <Select value={l.to_location ?? ''} placeholder="Default store" options={locOpts} onChange={(v) => onChange({ to_location: v ? Number(v) : null })} />
          </Field>
          </fieldset>
          <Button tone={mismatch ? 'danger' : 'neutral'} icon={mismatch ? RiErrorWarningLine : undefined} onClick={onReasons}>
            {l.reasons.length ? `Reasons: ${l.reasons.map((r) => `${r.reason_name ?? ''} ${Number(r.qty)}${r.kind === 'B' ? ' h' : ''}`).join(', ')}` : 'Add rejection / breakdown reasons'}
          </Button>
          {mismatch && <p className="m-0 text-paragraph-md text-error-base">The reasons add up to {qty(rej)}, but {qty(l.rej_qty)} were rejected.</p>}
          <p className="m-0 flex justify-between rounded-2xl bg-bg-white-0 p-4 text-label-md text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
            <span className="text-text-sub-600">Good parts</span><span className="tabular-nums">{qty(n(l.prod_qty) - n(l.rej_qty))}</span>
          </p>
        </div>
      )}
    </Sheet>
  )
}

/** Legacy frmSRReason_DX: split rejected parts by reason, and breakdown hours by reason. */
function ReasonsDialog({ line, editable, onClose, onApply }: { line: Line; editable: boolean; onClose: () => void; onApply: (r: ReasonQty[]) => void }) {
  const reasons = useProdList<Reason>('/production/reasons/')
  const [values, setValues] = useState<Record<number, string>>(() => Object.fromEntries(line.reasons.map((r) => [r.reason, String(Number(r.qty))])))
  const all = reasons.data ?? []
  const rej = all.filter((r) => r.kind === 'R')
  const brk = all.filter((r) => r.kind === 'B')
  const sum = (list: Reason[]) => list.reduce((s, r) => s + n(values[r.id]), 0)
  const rejTotal = sum(rej)
  const ok = rejTotal === n(line.rej_qty)
  const grid = (list: Reason[], unit: string) => (
    <Table dense>
      <tbody>
        {list.map((r) => (
          <Tr key={r.id}>
            <Td>{r.name} <span className="text-paragraph-xs text-text-sub-600">{r.code}</span></Td>
            <Td align="right"><span className="inline-flex items-center justify-end gap-2">{editable
              ? <TextInput size="xsmall" className="w-24" align="right" type="number" step="any" min="0" aria-label={r.name} value={values[r.id] ?? ''} onChange={(v) => setValues((m) => ({ ...m, [r.id]: v }))} />
              : (values[r.id] ?? '')} <span className="w-9 text-left text-paragraph-xs text-text-sub-600">{unit}</span></span></Td>
          </Tr>
        ))}
        {list.length === 0 && <EmptyRow colSpan={2}>No reasons in the master.</EmptyRow>}
      </tbody>
    </Table>
  )
  return (
    <Modal wide title={`Reasons for ${line.item_code}`} onClose={onClose}
      description={`Rejected: ${qty(line.rej_qty)}. Split it by reason; add machine breakdown hours if the line stopped.`}
      footer={editable ? <><Button onClick={onClose}>Close</Button><Button tone="primary" onClick={() => onApply(all.filter((r) => n(values[r.id])).map((r) => ({ reason: r.id, reason_name: r.name, kind: r.kind, qty: values[r.id] })))}>Use these</Button></> : <Button onClick={onClose}>Close</Button>}>
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <div className="mb-2 flex items-center justify-between text-label-sm"><span>Rejection</span>
            <span className={cn('text-paragraph-xs', ok ? 'text-success-base' : 'text-error-base')}>{qty(rejTotal)} of {qty(line.rej_qty)}</span></div>
          {grid(rej, 'pcs')}
        </div>
        <div>
          <div className="mb-2 text-label-sm">Machine breakdown</div>
          {grid(brk, 'hours')}
        </div>
      </div>
    </Modal>
  )
}
