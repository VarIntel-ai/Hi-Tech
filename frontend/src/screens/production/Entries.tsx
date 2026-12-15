import {
  RiAddLine, RiArrowLeftLine, RiCloseCircleLine, RiDeleteBinLine, RiErrorWarningLine, RiFlaskLine, RiHammerLine, RiSaveLine,
  RiSendPlaneLine, RiToolsLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import { useSession } from '../../auth/session'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import {
  Button, ButtonLink, Card, cn, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, IconButton, InlineField, Loading, Modal, Notice,
  PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr } from '../../components/ui'
import { date, firstOfMonth, qty, today } from '../../format'
import { useSeries } from '../purchase/common'
import { locOptions, useLocations, useProdList } from './Masters'
import type { Machine, Operator, PendingWoLine, ProductionEntry, ProductionLine, Reason, ReasonQty, Shift } from './types'
import { UnitTag } from '../../components/UnitTag'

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
  useEffect(() => {
    if (isNew && series.data && !form.series) setForm((f) => ({ ...f, series: series.data.find((s) => s.is_default)?.id ?? series.data[0]?.id }))
  }, [isNew, series.data, form.series])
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
    mutationFn: ({ verb, body }: { verb: 'post' | 'cancel'; body?: unknown }) => api<ProductionEntry>(`/production/entries/${id}/${verb}/`, { method: 'POST', json: body ?? {} }),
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
              <Select value={form.series ?? ''} disabled={!isNew} onChange={(v) => set({ series: Number(v) })} options={(series.data ?? []).map((s) => ({ value: s.id, label: `${s.code} — next ${s.preview}` }))} />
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
          </Card>
        )}

        <Card title="Production" icon={RiToolsLine} bodyClassName="p-3">
          {(fieldError(err, 'lines') || fieldError(err, 'non_field_errors')) && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines') ?? fieldError(err, 'non_field_errors')}</p>}
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th><Th>Work order</Th><Th className={editable ? 'min-w-[200px]' : undefined}>Item</Th><Th align="right">Made</Th><Th align="right">Rejected</Th><Th align="right">Good</Th>
              <Th align="right">Hours</Th>{editable ? <><Th>Operator</Th><Th>Machine</Th></> : <Th>Operator / machine</Th>}<Th>Good parts to</Th><Th>Reasons</Th>{!editable && <Th>QC</Th>}{editable && <Th />}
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
                    <Td>{editable ? <Select size="xsmall" className="w-36" aria-label={`Good parts to ${i + 1}`} value={l.to_location ?? ''} placeholder="Default store" options={locOptions(locs.data)} onChange={(v) => setLine(i, { to_location: v ? Number(v) : null })} />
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
        </Card>

        {e && e.lines.some((l) => l.consumption?.length) && (
          <Card title={status === 'D' ? 'Material that will be used' : 'Material used'} icon={RiFlaskLine} description="Worked out from each item's BOM for the quantity made." bodyClassName="p-3">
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
          </Card>
        )}
      </div>
      {reasonsFor !== null && form.lines[reasonsFor] && (
        <ReasonsDialog line={form.lines[reasonsFor]} editable={editable} onClose={() => setReasonsFor(null)}
          onApply={(reasons) => { setLine(reasonsFor, { reasons }); setReasonsFor(null) }} />
      )}
      {cancelling && <ReasonDialog title="Cancel this production entry?" busy={act.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => act.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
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
            <Td align="right">{editable
              ? <TextInput size="xsmall" className="w-24" align="right" type="number" step="any" min="0" aria-label={r.name} value={values[r.id] ?? ''} onChange={(v) => setValues((m) => ({ ...m, [r.id]: v }))} />
              : (values[r.id] ?? '')} <span className="text-paragraph-xs text-text-sub-600">{unit}</span></Td>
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
