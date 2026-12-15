import {
  RiArrowLeftLine, RiCheckboxCircleLine, RiCloseCircleLine, RiErrorWarningLine, RiPauseCircleLine, RiSaveLine, RiSearchEyeLine, RiShieldCheckLine,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import { useSession } from '../../auth/session'
import { DataGrid, useGrid, type GridColumn } from '../../components/DataGrid'
import {
  Button, ButtonLink, Card, cn, EmptyRow, ErrorBanner, Facts, Field, fieldError, FormGrid, Loading, Modal, Notice, PageHeader,
  Select, StatusBadge, Table, Td, TextInput, Th, Tr,
} from '../../components/ui'
import { date, dateTime, qty, today } from '../../format'
import { useProdList } from './Masters'
import { HOLD_REASONS, type Inspection, type InspectionParameter, type Lot, type PendingQc, type Reason } from './types'
import { UnitTag } from '../../components/UnitTag'

const n = (v: string | number | null | undefined) => Number(v || 0)

function LotFacts({ lot }: { lot: Lot }) {
  return <Facts items={[
    ['Item', <span><b>{lot.item_code}</b> {lot.item_name}</span>],
    ['Production', `${lot.entry_number} · ${date(lot.date)}`],
    ['Work order', [lot.wo_number, lot.lot_no && `lot ${lot.lot_no}`].filter(Boolean).join(' · ')],
    ...(lot.party_name ? [['Customer', lot.party_name] as [string, string]] : []),
    ...(lot.machine_code || lot.operator_name ? [['Machine / operator', [lot.machine_code, lot.operator_name].filter(Boolean).join(' · ')] as [string, string]] : []),
    ['Lot quantity', <b>{qty(lot.ok_qty)} {lot.uom}</b>],
    ['Accepted parts go to', lot.to_location_code],
  ]} />
}

const RESULTS = [{ value: 'OK', label: 'Accepted' }, { value: 'NG', label: 'Not OK' }, { value: 'HL', label: 'On hold' }]
const itemText = (i: Inspection) => `${i.lot.item_code} ${i.lot.item_name}`
const itemCell = (i: Inspection) => <span><span className="font-medium">{i.lot.item_code}</span> <span className="text-text-sub-600">{i.lot.item_name}</span></span>
const entryCell = (i: Inspection) => <span className="font-medium text-text-strong-950">{i.lot.entry_number}<UnitTag row={i} className="ml-1.5" /></span>
const decided = (i: Inspection) => i.result === 'HL' && Boolean(i.decision_at)

const DONE_COLUMNS: GridColumn<Inspection>[] = [
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (i) => date(i.date), cell: (i) => date(i.date) },
  { key: 'entry', label: 'Production', width: 130, fixed: true, filter: 'text', text: (i) => i.lot.entry_number, cell: entryCell },
  { key: 'item', label: 'Item', width: 280, filter: 'text', text: itemText, cell: itemCell },
  { key: 'lot', label: 'Lot', width: 90, align: 'right', filter: 'number', text: (i) => i.lot.ok_qty, cell: (i) => qty(i.lot.ok_qty) },
  { key: 'accepted', label: 'Accepted', width: 100, align: 'right', filter: 'number', text: (i) => i.accepted_qty, cell: (i) => qty(i.accepted_qty) },
  { key: 'rejected', label: 'Rejected', width: 100, align: 'right', filter: 'number', text: (i) => i.rejected_qty,
    cell: (i) => (n(i.rejected_qty) ? <span className="text-error-base">{qty(i.rejected_qty)}</span> : '') },
  { key: 'hold', label: 'Hold', width: 90, align: 'right', filter: 'number', text: (i) => i.hold_qty, cell: (i) => (n(i.hold_qty) ? qty(i.hold_qty) : '') },
  { key: 'result', label: 'Result', width: 130, filter: { options: RESULTS }, text: (i) => (decided(i) ? 'Hold decided' : i.result_display),
    cell: (i) => <StatusBadge status={decided(i) ? 'OK' : i.result} label={decided(i) ? 'Hold decided' : i.result_display} /> },
  { key: 'by', label: 'By', width: 130, filter: 'text', text: (i) => i.inspected_by_name, cell: (i) => <span className="text-text-sub-600">{i.inspected_by_name}</span> },
]

const HELD_COLUMNS: GridColumn<Inspection>[] = [
  { key: 'date', label: 'Inspected', width: 110, filter: 'date', text: (i) => date(i.date), cell: (i) => date(i.date) },
  { key: 'entry', label: 'Production', width: 130, fixed: true, filter: 'text', text: (i) => i.lot.entry_number, cell: entryCell },
  { key: 'party', label: 'Customer', width: 200, filter: 'text', text: (i) => i.lot.party_name, cell: (i) => i.lot.party_name },
  { key: 'item', label: 'Item', width: 280, filter: 'text', text: itemText, cell: itemCell },
  { key: 'hold', label: 'On hold', width: 100, align: 'right', filter: 'number', text: (i) => i.hold_qty, cell: (i) => <span className="font-medium">{qty(i.hold_qty)}</span> },
  { key: 'hold_reason', label: 'Why', width: 180, filter: { options: HOLD_REASONS }, text: (i) => i.hold_reason_display, cell: (i) => i.hold_reason_display },
  { key: 'remarks', label: 'Remarks', width: 220, filter: 'text', cell: (i) => <span className="text-text-sub-600">{i.remarks}</span>, text: (i) => i.remarks },
]

/** Legacy S1509 / S1511 pending list: production lots waiting for inspection, and inspections done. */
export function QcPending() {
  const navigate = useNavigate()
  const { can } = useSession()
  // The open tab is in the address (?tab=done), so a refresh stays on it.
  const [params, setParams] = useSearchParams()
  const tab: 'pending' | 'done' = params.get('tab') === 'done' ? 'done' : 'pending'
  const setTab = (t: 'pending' | 'done') => setParams((p) => { const n = new URLSearchParams(p); if (t === 'done') n.set('tab', 'done'); else n.delete('tab'); return n })
  const grid = useGrid(DONE_COLUMNS, {}, '-date')
  const { page, size } = grid
  const pending = useQuery({ queryKey: ['/production/inspections', 'pending'], queryFn: () => api<PendingQc[]>('/production/inspections/pending/', { oneUnit: true }), enabled: tab === 'pending' })
  const fetchDone = (p: number, n: number) =>
    api<Page<Inspection>>(`/production/inspections/${qs({ ...grid.params, page: p, page_size: n, is_cancelled: 'false' })}`, { allUnits: true })
  const done = useQuery({
    queryKey: ['/production/inspections', 'done', grid.params, page, size],
    queryFn: () => fetchDone(page, size),
    enabled: tab === 'done', placeholderData: keepPreviousData,
  })
  return (
    <div>
      <PageHeader title="Production inspection" code="S1511" icon={RiShieldCheckLine}
        description="Lots from posted production whose item needs QC. Accepted parts move from QC hold to the store; rejected ones to the rejection store.">
        <div className="flex rounded-lg bg-bg-weak-50 p-1 ring-1 ring-inset ring-stroke-soft-200">
          {(['pending', 'done'] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)} className={cn('rounded-md px-3 py-1 text-label-sm', tab === t ? 'bg-bg-white-0 text-text-strong-950 shadow-regular-xs' : 'text-text-sub-600')}>
              {t === 'pending' ? `Waiting${pending.data ? ` (${pending.data.length})` : ''}` : 'Inspected'}
            </button>
          ))}
        </div>
      </PageHeader>
      {tab === 'pending' && <ErrorBanner error={pending.error} />}
      {tab === 'pending' ? (
        <Card flush>
          <div className="p-2">
            <Table>
              <thead><tr><Th>Production</Th><Th>Date</Th><Th align="right">Age</Th><Th>Work order / lot</Th><Th>Customer</Th><Th>Item</Th><Th align="right">Lot qty</Th><Th>Machine</Th><Th /></tr></thead>
              <tbody>
                {(pending.data ?? []).map((p) => (
                  <Tr key={p.production_line}>
                    <Td strong>{p.entry_number}<UnitTag row={p} className="ml-1.5" /></Td>
                    <Td className="whitespace-nowrap">{date(p.date)}</Td>
                    <Td align="right" className={cn(p.age_days > 1 && 'font-medium text-warning-base')}>{p.age_days}d</Td>
                    <Td muted>{[p.wo_number, p.lot_no].filter(Boolean).join(' · ')}</Td>
                    <Td>{p.party_name}</Td>
                    <Td><span className="font-medium">{p.item_code}</span> <span className="text-text-sub-600">{p.item_name}</span></Td>
                    <Td align="right" strong className="tabular-nums">{qty(p.ok_qty)} <span className="font-normal text-text-sub-600">{p.uom}</span></Td>
                    <Td muted>{p.machine_code}</Td>
                    <Td>{can('production.add_inspection') && <ButtonLink size="xsmall" tone="primary" icon={RiSearchEyeLine} to={`/quality/inspect/${p.production_line}`}>Inspect</ButtonLink>}</Td>
                  </Tr>
                ))}
                {!pending.isLoading && !pending.data?.length && <EmptyRow colSpan={9} icon={RiShieldCheckLine}>Nothing waiting for inspection.</EmptyRow>}
              </tbody>
            </Table>
          </div>
        </Card>
      ) : (
        <DataGrid listKey="quality-inspections" title="Inspected lots" grid={grid} fetchPage={fetchDone} data={done.data} loading={done.isFetching} error={done.error}
          rowKey={(i) => i.id} onOpen={(i) => navigate(`/quality/inspections/${i.id}`)} noun="inspections"
          onRefresh={() => void done.refetch()} empty="No inspections match." />
      )}
    </div>
  )
}

interface Sheet { lot: Lot & { production_line: number }; plan: { id: number; rev_no: number; parameters: (InspectionParameter & { id: number })[] } | null }
type Reading = { values: string[]; is_ok: boolean; observation: string }
const EMPTY_READING: Reading = { values: [], is_ok: true, observation: '' }

function measuredOk(p: InspectionParameter, values: string[]): boolean | null {
  const nums = values.filter((v) => v !== '').map(Number)
  if (!nums.length) return null
  return nums.every((v) => (p.lsl == null || v >= Number(p.lsl)) && (p.usl == null || v <= Number(p.usl)))
}

/** Legacy frmCMINSPARA: readings against the check sheet, then accepted / rejected / on hold. */
export function InspectForm() {
  const { lineId } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sheet = useQuery({ queryKey: ['/production/inspections/check-sheet', lineId], queryFn: () => api<Sheet>(`/production/inspections/check-sheet/${qs({ production_line: lineId })}`) })
  const reasons = useProdList<Reason>('/production/reasons/')
  const [when, setWhen] = useState(today())
  const [formNo, setFormNo] = useState('')
  const [readings, setReadings] = useState<Record<number, Reading>>({})
  const [q, setQ] = useState<{ accepted: string; rejected: string; hold: string }>({ accepted: '', rejected: '0', hold: '0' })
  const [rejectReason, setRejectReason] = useState<number | null>(null)
  const [holdReason, setHoldReason] = useState('')
  const [remarks, setRemarks] = useState('')
  const save = useMutation({
    mutationFn: () => api<Inspection>('/production/inspections/', { method: 'POST', json: {
      production_line: Number(lineId), date: when, form_no: formNo, accepted_qty: q.accepted || lot?.ok_qty, rejected_qty: q.rejected || '0', hold_qty: q.hold || '0',
      reject_reason: n(q.rejected) ? rejectReason : null, hold_reason: n(q.hold) ? holdReason : '', remarks,
      readings: (sheet.data?.plan?.parameters ?? []).map((p) => ({ parameter: p.id, values: (readings[p.id]?.values ?? []).filter((v) => v !== ''), is_ok: readings[p.id]?.is_ok ?? true, observation: readings[p.id]?.observation ?? '' })),
    } }),
    onSuccess: (i) => {
      for (const k of ['/production/inspections', '/production/entries']) void queryClient.invalidateQueries({ queryKey: [k] })
      navigate(`/quality/inspections/${i.id}`, { replace: true })
    },
  })
  if (sheet.isLoading) return <Loading />
  if (!sheet.data) return <ErrorBanner error={sheet.error} />
  const lot = sheet.data.lot
  const plan = sheet.data.plan
  const accepted = q.accepted === '' ? n(lot.ok_qty) - n(q.rejected) - n(q.hold) : n(q.accepted)
  const balanced = accepted + n(q.rejected) + n(q.hold) === n(lot.ok_qty)
  const setR = (id: number, patch: Partial<Reading>) => setReadings((m) => ({ ...m, [id]: { ...(m[id] ?? EMPTY_READING), ...patch } }))
  const anyNg = (plan?.parameters ?? []).some((p) => {
    const r = readings[p.id]
    const measured = p.lsl != null || p.usl != null
    return measured ? measuredOk(p, r?.values ?? []) === false : r?.is_ok === false
  })
  const err = save.error
  return (
    <div>
      <PageHeader title={`Inspect ${lot.item_code}`} code="S1511" icon={RiSearchEyeLine} description="Enter the readings for each check, then how many parts are accepted, rejected or put on hold.">
        <ButtonLink icon={RiArrowLeftLine} to="/quality/inspection">Back</ButtonLink>
        <Button tone="primary" icon={RiSaveLine} disabled={save.isPending || !balanced} onClick={() => save.mutate()}>Save inspection</Button>
      </PageHeader>
      <ErrorBanner error={err} />
      {anyNg && <Notice tone="warning">Some readings are outside the limits. Reject or hold the affected parts.</Notice>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card title={plan ? `Check sheet rev ${plan.rev_no}` : 'No approved check sheet'} bodyClassName="p-3"
            description={plan ? 'Measured checks are judged against the limits automatically.' : 'This item has no approved check sheet. You can still accept or reject the lot.'}>
            {plan && (
              <Table dense>
                <thead><tr><Th>Check</Th><Th>Specification</Th><Th>Readings</Th><Th>Result</Th></tr></thead>
                <tbody>
                  {plan.parameters.map((p) => {
                    const r = readings[p.id]
                    const measured = p.lsl != null || p.usl != null
                    const auto = measured ? measuredOk(p, r?.values ?? []) : null
                    return (
                      <Tr key={p.id}>
                        <Td><span className="font-medium">{p.parameter}</span><div className="text-paragraph-xs text-text-sub-600">{[p.method, p.instrument].filter(Boolean).join(' · ')}</div></Td>
                        <Td muted>{p.specification}{measured && <div className="text-paragraph-xs">{p.lsl != null ? Number(p.lsl) : '…'} to {p.usl != null ? Number(p.usl) : '…'}</div>}</Td>
                        <Td>
                          {measured ? (
                            <div className="flex flex-wrap gap-1">
                              {Array.from({ length: Math.min(p.sample_size || 1, 13) }).map((_, k) => {
                                const v = r?.values?.[k] ?? ''
                                const bad = v !== '' && measuredOk(p, [v]) === false
                                return <TextInput key={k} size="xsmall" className={cn('w-20', bad && '[&_input]:text-error-base')} hasError={bad} align="right" type="number" step="any" aria-label={`${p.parameter} sample ${k + 1}`}
                                  value={v} onChange={(val) => { const vals = [...(r?.values ?? [])]; vals[k] = val; setR(p.id, { values: vals }) }} />
                              })}
                            </div>
                          ) : <TextInput size="xsmall" className="w-56" aria-label={`${p.parameter} observation`} placeholder="Observation" value={r?.observation ?? ''} onChange={(val) => setR(p.id, { observation: val })} />}
                        </Td>
                        <Td>{measured
                          ? (auto == null ? <span className="text-text-soft-400">—</span> : auto ? <span className="text-success-base">OK</span> : <span className="font-medium text-error-base">Not OK</span>)
                          : <Select size="xsmall" className="w-28" aria-label={`${p.parameter} result`} value={r?.is_ok === false ? 'N' : 'Y'} onChange={(val) => setR(p.id, { is_ok: val === 'Y' })} options={[{ value: 'Y', label: 'OK' }, { value: 'N', label: 'Not OK' }]} />}</Td>
                      </Tr>
                    )
                  })}
                </tbody>
              </Table>
            )}
          </Card>
          <Card title="Decision">
            <FormGrid className="lg:grid-cols-3 xl:grid-cols-3">
              <Field label="Accepted" error={fieldError(err, 'accepted_qty')} hint={q.accepted === '' ? 'Rest of the lot' : undefined}>
                <TextInput type="number" step="any" align="right" value={q.accepted === '' ? String(accepted) : q.accepted} onChange={(v) => setQ({ ...q, accepted: v })} />
              </Field>
              <Field label="Rejected"><TextInput type="number" step="any" align="right" value={q.rejected} onChange={(v) => setQ({ ...q, rejected: v })} /></Field>
              <Field label="On hold"><TextInput type="number" step="any" align="right" value={q.hold} onChange={(v) => setQ({ ...q, hold: v })} /></Field>
              {n(q.rejected) > 0 && (
                <Field label="Rejection reason" error={fieldError(err, 'reject_reason')}>
                  <Select value={rejectReason ?? ''} placeholder="Choose" options={(reasons.data ?? []).filter((r) => r.kind === 'R').map((r) => ({ value: r.id, label: r.name }))} onChange={(v) => setRejectReason(v ? Number(v) : null)} />
                </Field>
              )}
              {n(q.hold) > 0 && (
                <Field label="Hold reason" error={fieldError(err, 'hold_reason')}>
                  <Select value={holdReason} placeholder="Choose" options={HOLD_REASONS} onChange={setHoldReason} />
                </Field>
              )}
              <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={when} onChange={setWhen} /></Field>
              <Field label="Report / form no."><TextInput value={formNo} onChange={setFormNo} /></Field>
              <Field label="Remarks" wide><TextInput value={remarks} onChange={setRemarks} /></Field>
            </FormGrid>
            {!balanced && <p className="mt-3 text-paragraph-xs text-error-base">Accepted + rejected + on hold must equal the lot quantity ({qty(lot.ok_qty)}).</p>}
          </Card>
        </div>
        <Card title="Lot"><LotFacts lot={lot} /></Card>
      </div>
    </div>
  )
}

/** One inspection, with cancel and the held-parts decision. */
export function InspectionView() {
  const { id } = useParams()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [deciding, setDeciding] = useState(false)
  const [notice, setNotice] = useState('')
  const insp = useQuery({ queryKey: ['/production/inspections', id], queryFn: () => api<Inspection>(`/production/inspections/${id}/`) })
  const cancel = useMutation({
    mutationFn: () => api<Inspection>(`/production/inspections/${id}/cancel/`, { method: 'POST', json: {} }),
    onSuccess: (i) => { queryClient.setQueryData(['/production/inspections', id], i); void queryClient.invalidateQueries({ queryKey: ['/production/inspections'] }); setNotice('Inspection cancelled; the lot is waiting for QC again.') },
  })
  if (insp.isLoading) return <Loading />
  const i = insp.data
  if (!i) return <ErrorBanner error={insp.error} />
  const needsDecision = !i.is_cancelled && n(i.hold_qty) > 0 && !i.decision_at
  return (
    <div>
      <PageHeader title={`Inspection of ${i.lot.item_code}`} code="S1511" icon={RiShieldCheckLine}
        badge={i.is_cancelled ? <StatusBadge status="X" label="Cancelled" /> : <StatusBadge status={i.result === 'HL' && i.decision_at ? 'OK' : i.result} label={i.result === 'HL' && i.decision_at ? 'Hold decided' : i.result_display} />}>
        <ButtonLink icon={RiArrowLeftLine} to="/quality/inspection">Back</ButtonLink>
        {!i.is_cancelled && !i.decision_at && can('production.delete_inspection') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => cancel.mutate()} disabled={cancel.isPending}>Cancel inspection</Button>}
        {needsDecision && can('production.decide_inspection') && <Button tone="primary" icon={RiPauseCircleLine} onClick={() => setDeciding(true)}>Decide held parts</Button>}
      </PageHeader>
      <ErrorBanner error={cancel.error} />
      {notice && <Notice tone="success">{notice}</Notice>}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card title="Result">
            <Facts items={[
              ['Date', `${date(i.date)}${i.form_no ? ` · report ${i.form_no}` : ''}`],
              ['Accepted', <b className="text-success-base">{qty(i.accepted_qty)}</b>],
              ['Rejected', n(i.rejected_qty) ? <span className="text-error-base">{qty(i.rejected_qty)} · {i.reject_reason_name}</span> : '—'],
              ['On hold', n(i.hold_qty) ? `${qty(i.hold_qty)} · ${i.hold_reason_display}` : '—'],
              ...(i.remarks ? [['Remarks', i.remarks] as [string, string]] : []),
              ['Inspected by', `${i.inspected_by_name} · ${dateTime(i.created_at)}`],
              ...(i.decision_at ? [['Hold decision', `OK ${qty(i.dev_ok_qty)} · rejected ${qty(i.dev_reject_qty)} · rework ${qty(i.dev_rework_qty)}`] as [string, string],
                ['Decided by', `${i.decision_by_name} · ${dateTime(i.decision_at)} · ${i.decision_remarks}`] as [string, string]] : []),
            ]} />
          </Card>
          <Card title={i.plan_rev != null ? `Readings (check sheet rev ${i.plan_rev})` : 'Readings'} bodyClassName="p-3">
            <Table dense>
              <thead><tr><Th>Check</Th><Th>Specification</Th><Th>Readings</Th><Th>Result</Th></tr></thead>
              <tbody>
                {i.readings.map((r) => (
                  <Tr key={r.parameter}>
                    <Td strong>{r.name}</Td>
                    <Td muted>{r.specification}</Td>
                    <Td className="tabular-nums">{r.values.length ? r.values.join(', ') : r.observation}</Td>
                    <Td>{r.is_ok ? <span className="inline-flex items-center gap-1 text-success-base"><RiCheckboxCircleLine className="size-4" />OK</span> : <span className="inline-flex items-center gap-1 font-medium text-error-base"><RiErrorWarningLine className="size-4" />Not OK</span>}</Td>
                  </Tr>
                ))}
                {i.readings.length === 0 && <EmptyRow colSpan={4}>No readings recorded.</EmptyRow>}
              </tbody>
            </Table>
          </Card>
        </div>
        <Card title="Lot"><LotFacts lot={i.lot} /></Card>
      </div>
      {deciding && <DecideDialog insp={i} onClose={() => setDeciding(false)} onDone={(d) => { queryClient.setQueryData(['/production/inspections', id], d); void queryClient.invalidateQueries({ queryKey: ['/production/inspections'] }); setDeciding(false); setNotice('Decision saved; parts moved.') }} />}
    </div>
  )
}

/** Legacy S1521 deviation approval + S1503 disposition, in one step. */
function DecideDialog({ insp, onClose, onDone }: { insp: Inspection; onClose: () => void; onDone: (i: Inspection) => void }) {
  const [v, setV] = useState({ ok: insp.hold_qty, reject: '0', rework: '0', remarks: '' })
  const decide = useMutation({
    mutationFn: () => api<Inspection>(`/production/inspections/${insp.id}/decide/`, { method: 'POST', json: { dev_ok_qty: v.ok || '0', dev_reject_qty: v.reject || '0', dev_rework_qty: v.rework || '0', decision_remarks: v.remarks } }),
    onSuccess: onDone,
  })
  const total = n(v.ok) + n(v.reject) + n(v.rework)
  return (
    <Modal title={`Decide ${qty(insp.hold_qty)} held parts`} icon={RiPauseCircleLine} onClose={onClose}
      description={`On hold for: ${insp.hold_reason_display}. OK parts go to ${insp.lot.to_location_code}; rejected to the rejection store; rework to the rework store.`}
      footer={<><Button onClick={onClose}>Close</Button><Button tone="primary" disabled={decide.isPending || total !== n(insp.hold_qty) || !v.remarks.trim()} onClick={() => decide.mutate()}>Save decision</Button></>}>
      <ErrorBanner error={decide.error} />
      <FormGrid className="lg:grid-cols-3 xl:grid-cols-3">
        <Field label="OK (use as is)"><TextInput type="number" step="any" align="right" value={v.ok} onChange={(x) => setV({ ...v, ok: x })} /></Field>
        <Field label="Reject"><TextInput type="number" step="any" align="right" value={v.reject} onChange={(x) => setV({ ...v, reject: x })} /></Field>
        <Field label="Rework"><TextInput type="number" step="any" align="right" value={v.rework} onChange={(x) => setV({ ...v, rework: x })} /></Field>
        <Field label="Decision / approved by" wide hint="e.g. Deviation approved by customer QA, mail dated …"><TextInput value={v.remarks} onChange={(x) => setV({ ...v, remarks: x })} /></Field>
      </FormGrid>
      {total !== n(insp.hold_qty) && <p className="mt-2 text-paragraph-xs text-error-base">The three must add up to {qty(insp.hold_qty)}.</p>}
    </Modal>
  )
}

/** Legacy S1503 Deviation: held parts waiting for a decision. */
export function HeldParts() {
  const navigate = useNavigate()
  const grid = useGrid(HELD_COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) =>
    api<Page<Inspection>>(`/production/inspections/${qs({ ...grid.params, on_hold: 1, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({ queryKey: ['/production/inspections', 'held', grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  return (
    <div>
      <PageHeader title="Held parts & deviation" code="S1503" icon={RiPauseCircleLine}
        description="Parts QC put on hold (deviation, rework, segregation, waiting for a certificate). Open one to record the decision." />
      <DataGrid listKey="quality-held" title="Held parts" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(i) => i.id} onOpen={(i) => navigate(`/quality/inspections/${i.id}`)} noun="held lots"
        onRefresh={() => void list.refetch()} empty="Nothing on hold." />
    </div>
  )
}
