import { RiBarChart2Line, RiFileExcel2Line, RiFileList2Line, RiPieChart2Line } from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { api, qs } from '../../api/client'
import { Link, useNavigate } from 'react-router-dom'
import { CardFigures, Cards } from '../../components/CardList'
import { useIsPhone } from '../../platform/screen'
import { Button, Card, cn, EmptyRow, ErrorBanner, FilterBar, InlineField, PageHeader, Select, Table, Td, TextInput, Tf, Th, Tr, useFilters } from '../../components/ui'
import { date, firstOfMonth, qty, today } from '../../format'
import { useProdList } from './Masters'
import type { Machine, Operator, Shift } from './types'
import { UnitTag } from '../../components/UnitTag'

const n = (v: string | number | null | undefined) => Number(v || 0)

function toCsv(rows: object[], filename: string) {
  if (!rows.length) return
  const cols = Object.keys(rows[0])
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const url = URL.createObjectURL(new Blob([[cols.join(','), ...rows.map((r) => cols.map((c) => esc((r as Record<string, unknown>)[c])).join(','))].join('\n')], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function Period({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  return <>
    <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={setFrom} /></InlineField>
    <InlineField label="To"><TextInput type="date" className="w-40" value={to} onChange={setTo} /></InlineField>
  </>
}

interface RegRow {
  id: number; entry: number; date: string; number: string; shift: string; wo_number: string; wo_type: string; party_name: string; item_code: string
  item_name: string; uom: string; machine: string; operator: string; prod_qty: string; rej_qty: string; ok_qty: string; hours: string; rej_pct: string
  reasons: string; breakdown: string
}

/** Legacy S4005 Production Register / S4025 Daily Production. */
export function ProductionRegister() {
  const f = useFilters({ from: firstOfMonth(), to: today(), machine: '', operator: '', shift: '' })
  const { from, to, machine, operator, shift } = f.applied
  const machines = useProdList<Machine>('/production/machines/')
  const operators = useProdList<Operator>('/production/operators/')
  const shifts = useProdList<Shift>('/production/shifts/')
  const reg = useQuery({
    queryKey: ['/production/reports/register', from, to, machine, operator, shift],
    queryFn: () => api<RegRow[]>(`/production/reports/register/${qs({ from, to, machine, operator, shift })}`, { allUnits: true }),
  })
  const rows = reg.data ?? []
  const sum = (k: keyof RegRow) => rows.reduce((s, r) => s + n(r[k]), 0)
  const isPhone = useIsPhone()
  const navigate = useNavigate()
  return (
    <div>
      <PageHeader title="Production register" code="S4005" icon={RiFileList2Line} description="Posted production by day, machine, operator and shift, with rejections and breakdowns.">
        {!isPhone && <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows, `production-${from}-${to}.csv`)}>Export CSV</Button>}
      </PageHeader>
      <ErrorBanner error={reg.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} />
          <Select aria-label="Machine" className="w-40" value={f.draft.machine} placeholder="All machines" options={(machines.data ?? []).map((m) => ({ value: m.id, label: m.code }))} onChange={f.set('machine')} />
          <Select aria-label="Operator" className="w-44" value={f.draft.operator} placeholder="All operators" options={(operators.data ?? []).map((o) => ({ value: o.id, label: o.name }))} onChange={f.set('operator')} />
          <Select aria-label="Shift" className="w-32" value={f.draft.shift} placeholder="All shifts" options={(shifts.data ?? []).map((s) => ({ value: s.id, label: s.name }))} onChange={f.set('shift')} />
        </FilterBar>
        {isPhone ? (
          <div className="p-2">
            <Cards items={rows} getKey={(r) => r.id} empty={reg.isLoading ? 'Loading…' : 'No production in this period.'}
              onOpen={(r) => navigate(`/production/entries/${r.entry}`)}
              render={(r) => (
                <span className="flex min-w-0 flex-col gap-1 text-left">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                    <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(r.ok_qty)} <span className="text-paragraph-xs font-normal text-text-sub-600">good</span></span>
                  </span>
                  <span className="truncate text-paragraph-sm text-text-sub-600">{date(r.date)} · {r.number} · {[r.shift, r.machine, r.operator].filter(Boolean).join(' · ')}</span>
                  <CardFigures items={[['Made', qty(r.prod_qty)], ['Rejected', <span key="r" className={n(r.rej_qty) > 0 ? 'text-error-base' : ''}>{n(r.rej_qty) ? `${qty(r.rej_qty)} (${r.rej_pct}%)` : '–'}</span>], ['Hours', n(r.hours) || '–']]} />
                  {(r.reasons || r.breakdown) && <span className="text-paragraph-xs text-text-sub-600">{[r.reasons, r.breakdown].filter(Boolean).join(' · ')}</span>}
                </span>
              )} />
            {rows.length > 0 && (
              <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950">
                <span className="text-text-sub-600">Made {qty(sum('prod_qty'))} · rejected {qty(sum('rej_qty'))}</span><span className="tabular-nums">Good {qty(sum('ok_qty'))}</span>
              </p>
            )}
          </div>
        ) : (
        <div className="p-2">
          <Table dense>
            <thead><tr><Th>Date</Th><Th>Entry</Th><Th>Shift</Th><Th>Work order</Th><Th>Item</Th><Th>Machine</Th><Th>Operator</Th><Th align="right">Made</Th><Th align="right">Rejected</Th><Th align="right">Rej. %</Th><Th align="right">Good</Th><Th align="right">Hours</Th><Th>Reasons</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.id}>
                  <Td className="whitespace-nowrap">{date(r.date)}</Td>
                  <Td strong><Link className="hover:underline" to={`/production/entries/${r.entry}`}>{r.number}</Link><UnitTag row={r} className="ml-1.5" /></Td>
                  <Td muted>{r.shift}</Td>
                  <Td muted className="whitespace-nowrap">{r.wo_number}{r.party_name && <div className="text-paragraph-xs">{r.party_name}</div>}</Td>
                  <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                  <Td>{r.machine}</Td><Td>{r.operator}</Td>
                  <Td align="right" className="tabular-nums">{qty(r.prod_qty)}</Td>
                  <Td align="right" className={cn('tabular-nums', n(r.rej_qty) > 0 && 'text-error-base')}>{n(r.rej_qty) ? qty(r.rej_qty) : ''}</Td>
                  <Td align="right" className="tabular-nums">{n(r.rej_pct) ? `${r.rej_pct}%` : ''}</Td>
                  <Td align="right" strong className="tabular-nums">{qty(r.ok_qty)}</Td>
                  <Td align="right" className="tabular-nums">{n(r.hours) || ''}</Td>
                  <Td muted className="max-w-[260px] text-paragraph-xs">{[r.reasons, r.breakdown].filter(Boolean).join(' · ')}</Td>
                </Tr>
              ))}
              {!reg.isLoading && rows.length === 0 && <EmptyRow colSpan={13} icon={RiFileList2Line}>No production in this period.</EmptyRow>}
            </tbody>
            {rows.length > 0 && <tfoot><tr>
              <Tf colSpan={7}>Total</Tf>
              <Tf align="right" className="tabular-nums">{qty(sum('prod_qty'))}</Tf>
              <Tf align="right" className="tabular-nums">{qty(sum('rej_qty'))}</Tf>
              <Tf align="right" className="tabular-nums">{sum('prod_qty') ? `${((sum('rej_qty') * 100) / sum('prod_qty')).toFixed(2)}%` : ''}</Tf>
              <Tf align="right" className="tabular-nums">{qty(sum('ok_qty'))}</Tf>
              <Tf align="right" className="tabular-nums">{sum('hours') || ''}</Tf>
              <Tf />
            </tr></tfoot>}
          </Table>
        </div>
        )}
      </Card>
    </div>
  )
}

interface PvaRow {
  work_order: number; wo_number: string; date: string; status: string; status_display: string; wo_type: string; party_name: string; location_code: string
  lot_no: string; item_code: string; item_name: string; uom: string; machine: string; plan_qty: string; produced_qty: string; rejected_qty: string
  ok_qty: string; balance_qty: string; achieved_pct: string | null
}

/** Legacy S4015 Production Plan v/s Actual and S4029 Work Order Status. */
export function PlanVsActual() {
  const f = useFilters({ from: firstOfMonth(), to: today(), status: 'A' })
  const { from, to, status } = f.applied
  const pva = useQuery({
    queryKey: ['/production/reports/plan-vs-actual', from, to, status],
    queryFn: () => api<PvaRow[]>(`/production/reports/plan-vs-actual/${qs({ from, to, status })}`, { allUnits: true }),
  })
  const rows = pva.data ?? []
  const isPhone = useIsPhone()
  const navigate = useNavigate()
  return (
    <div>
      <PageHeader title="Plan vs actual" code="S4015" icon={RiBarChart2Line} description="Each work order line: planned, made, rejected and still to make.">
        {!isPhone && <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows, `plan-vs-actual-${from}-${to}.csv`)}>Export CSV</Button>}
      </PageHeader>
      <ErrorBanner error={pva.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} />
          <Select aria-label="Status" className="w-44" value={f.draft.status} placeholder="Open and closed" options={[{ value: 'A', label: 'Open (approved)' }, { value: 'C', label: 'Closed' }]} onChange={f.set('status')} />
        </FilterBar>
        {isPhone ? (
          <div className="p-2">
            <Cards items={rows.map((r, i) => ({ r, i }))} getKey={({ i }) => i} empty={pva.isLoading ? 'Loading…' : 'No work orders in this period.'}
              onOpen={({ r }) => navigate(`/production/work-orders/${r.work_order}`)}
              render={({ r }) => {
                const pct = r.achieved_pct == null ? null : Number(r.achieved_pct)
                return (
                  <span className="flex min-w-0 flex-col gap-1 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                    <span className="shrink-0 text-label-md tabular-nums text-text-strong-950"><span className={cn(pct != null && (pct >= 100 ? 'text-success-base' : pct < 50 ? 'text-error-base' : 'text-warning-base'))}>{pct == null ? '' : `${pct}%`}</span></span>
                  </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600">{r.wo_number} · {date(r.date)}{r.party_name ? ` · ${r.party_name}` : ''}{r.machine ? ` · ${r.machine}` : ''}</span>
                    <CardFigures items={[['Planned', qty(r.plan_qty)], ['Made', qty(r.produced_qty)], ['To make', qty(r.balance_qty)]]} />
                  </span>
                )
              }} />
          </div>
        ) : (
        <div className="p-2">
          <Table dense>
            <thead><tr><Th>Work order</Th><Th>Date</Th><Th>Customer</Th><Th>Process</Th><Th>Item</Th><Th>Machine</Th><Th align="right">Planned</Th><Th align="right">Made</Th><Th align="right">Rejected</Th><Th align="right">To make</Th><Th align="right">Achieved</Th></tr></thead>
            <tbody>
              {rows.map((r, i) => {
                const pct = r.achieved_pct == null ? null : Number(r.achieved_pct)
                return (
                  <Tr key={i}>
                    <Td strong><Link className="hover:underline" to={`/production/work-orders/${r.work_order}`}>{r.wo_number}</Link><UnitTag row={r} className="ml-1.5" /></Td>
                    <Td className="whitespace-nowrap">{date(r.date)}</Td>
                    <Td>{r.party_name}</Td><Td>{r.location_code}</Td>
                    <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                    <Td muted>{r.machine}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.plan_qty)}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.produced_qty)}</Td>
                    <Td align="right" className={cn('tabular-nums', n(r.rejected_qty) > 0 && 'text-error-base')}>{n(r.rejected_qty) ? qty(r.rejected_qty) : ''}</Td>
                    <Td align="right" strong className="tabular-nums">{qty(r.balance_qty)}</Td>
                    <Td align="right" className={cn('tabular-nums', pct != null && (pct >= 100 ? 'text-success-base' : pct < 50 ? 'text-error-base' : 'text-warning-base'))}>{pct == null ? '' : `${pct}%`}</Td>
                  </Tr>
                )
              })}
              {!pva.isLoading && rows.length === 0 && <EmptyRow colSpan={11} icon={RiBarChart2Line}>No work orders in this period.</EmptyRow>}
            </tbody>
          </Table>
        </div>
        )}
      </Card>
    </div>
  )
}

interface RejRow { key: string; production: string; qc: string; total: string; produced: string | null; rej_pct: string | null }

/** Legacy S1526 Rejection Analysis. */
export function RejectionAnalysis() {
  const f = useFilters({ from: firstOfMonth(), to: today(), group: 'reason' })
  const { from, to, group } = f.applied
  const rej = useQuery({
    queryKey: ['/production/reports/rejection-analysis', from, to, group],
    queryFn: () => api<RejRow[]>(`/production/reports/rejection-analysis/${qs({ from, to, group })}`, { allUnits: true }),
  })
  const rows = rej.data ?? []
  const max = Math.max(1, ...rows.map((r) => n(r.total)))
  const label = { reason: 'Reason', item: 'Item', machine: 'Machine', operator: 'Operator' }[group]
  return (
    <div>
      <PageHeader title="Rejection analysis" code="S1526" icon={RiPieChart2Line} description="Rejected parts in production and at QC (including held parts later rejected), biggest first.">
        <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows, `rejection-${group}-${from}-${to}.csv`)}>Export CSV</Button>
      </PageHeader>
      <ErrorBanner error={rej.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <Period from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} />
          <Select aria-label="Group by" className="w-44" value={f.draft.group} onChange={f.set('group')}
            options={[{ value: 'reason', label: 'By reason' }, { value: 'item', label: 'By item' }, { value: 'machine', label: 'By machine' }, { value: 'operator', label: 'By operator' }]} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>{label}</Th><Th align="right">In production</Th><Th align="right">At QC</Th><Th align="right">Total</Th>{group !== 'reason' && <><Th align="right">Made</Th><Th align="right">Rej. %</Th></>}<Th className="w-[30%]" /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.key}>
                  <Td strong>{r.key}</Td>
                  <Td align="right" className="tabular-nums">{n(r.production) ? qty(r.production) : ''}</Td>
                  <Td align="right" className="tabular-nums">{n(r.qc) ? qty(r.qc) : ''}</Td>
                  <Td align="right" strong className="tabular-nums">{qty(r.total)}</Td>
                  {group !== 'reason' && <><Td align="right" className="tabular-nums">{qty(r.produced)}</Td><Td align="right" className="tabular-nums">{r.rej_pct ? `${r.rej_pct}%` : ''}</Td></>}
                  <Td>
                    <div className="flex h-2 overflow-hidden rounded-full bg-bg-weak-50" title={`${label} ${r.key}: production ${r.production}, QC ${r.qc}`}>
                      <div className="h-full bg-error-base" style={{ width: `${(n(r.production) / max) * 100}%` }} />
                      <div className="ml-0.5 h-full bg-warning-base" style={{ width: `${(n(r.qc) / max) * 100}%` }} />
                    </div>
                  </Td>
                </Tr>
              ))}
              {!rej.isLoading && rows.length === 0 && <EmptyRow colSpan={7} icon={RiPieChart2Line}>No rejections in this period.</EmptyRow>}
            </tbody>
          </Table>
          {rows.length > 0 && <p className="mt-2 flex items-center gap-4 px-2 text-paragraph-xs text-text-sub-600">
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-error-base" />In production</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-warning-base" />At QC</span>
          </p>}
        </div>
      </Card>
    </div>
  )
}
