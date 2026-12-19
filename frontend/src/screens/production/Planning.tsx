import { RiAlertLine, RiCalendarScheduleLine, RiFileExcel2Line, RiHammerLine, RiStackLine } from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, qs } from '../../api/client'
import { useSession } from '../../auth/session'
import { CardFigures, Cards } from '../../components/CardList'
import { Sheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, Card, cn, EmptyRow, ErrorBanner, FilterBar, InlineField, Modal, Notice, PageHeader, Select, Table, Td, TextInput, Th, Tr, useFilters,
} from '../../components/ui'
import { qty, today } from '../../format'
import { useSeries } from '../purchase/common'
import { SeriesSelect, useDocSeries } from '../../series'

interface PlanRow {
  item: number; item_code: string; item_name: string; uom: string; parties: { id: number; name: string }[]
  scheduled: string; despatched: string; finished_stock: string; on_work_orders: string; to_make: string
  bom: number | null; bom_location: string; is_jobwork: boolean
}
interface MaterialRow {
  item: number; item_code: string; item_name: string; uom: string; customer_supplied: boolean
  required: string; committed: string; in_stock: string; on_order: string; shortage: string; short_after_orders: string
}
interface Material { rows: MaterialRow[]; missing_bom: string[] }

const n = (v: string | number | null | undefined) => Number(v || 0)
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function toCsv(rows: object[], filename: string) {
  if (!rows.length) return
  const cols = Object.keys(rows[0])
  const esc = (v: unknown) => `"${String(typeof v === 'object' && v !== null ? JSON.stringify(v) : v ?? '').replace(/"/g, '""')}"`
  const url = URL.createObjectURL(new Blob([[cols.join(','), ...rows.map((r) => cols.map((c) => esc((r as Record<string, unknown>)[c])).join(','))].join('\n')], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** Material needed against free stock and open purchase orders; red when short even after the orders arrive. */
function MaterialTable({ data, loading, showPlan }: { data?: Material; loading: boolean; showPlan: boolean }) {
  const rows = data?.rows ?? []
  const isPhone = useIsPhone()
  if (isPhone) return (
    <Cards items={rows} getKey={(r) => r.item} empty={loading ? 'Loading…' : 'No material needed.'}
      render={(r) => (
        <span className="flex min-w-0 flex-col gap-0.5 text-left">
          <span className="flex items-baseline justify-between gap-3">
            <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
            {n(r.short_after_orders) > 0
              ? <span className="shrink-0 text-label-md text-error-base">Short {qty(r.short_after_orders)}</span>
              : n(r.shortage) > 0 ? <span className="shrink-0 text-label-sm text-success-base">Covered by orders</span> : null}
          </span>
          <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}{r.customer_supplied ? " · customer's material" : ''}</span>
          <CardFigures items={[
            ['Needed', `${qty(n(r.required) + n(r.committed))} ${r.uom}`],
            ['Free stock', qty(r.in_stock)],
            ['On order', n(r.on_order) ? qty(r.on_order) : '–'],
          ]} />
        </span>
      )} />
  )
  return (
    <Table dense>
      <thead><tr>
        <Th>Material</Th><Th>Unit</Th>{showPlan && <Th align="right">For this plan</Th>}<Th align="right">Open work orders</Th>
        <Th align="right">Free stock</Th><Th align="right">Shortage</Th><Th align="right">On order (PO)</Th><Th align="right">Still short</Th>
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <Tr key={r.item}>
            <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span>
              {r.customer_supplied && <span className="ml-2 rounded bg-bg-weak-50 px-1.5 py-0.5 text-paragraph-xs text-text-sub-600">customer's material</span>}</Td>
            <Td muted>{r.uom}</Td>
            {showPlan && <Td align="right" className="tabular-nums">{n(r.required) ? qty(r.required) : ''}</Td>}
            <Td align="right" className="tabular-nums">{n(r.committed) ? qty(r.committed) : ''}</Td>
            <Td align="right" className="tabular-nums">{qty(r.in_stock)}</Td>
            <Td align="right" className={cn('tabular-nums', n(r.shortage) > 0 && 'text-warning-base')}>{n(r.shortage) ? qty(r.shortage) : ''}</Td>
            <Td align="right" className="tabular-nums">{n(r.on_order) ? qty(r.on_order) : ''}</Td>
            <Td align="right" strong className={cn('tabular-nums', n(r.short_after_orders) > 0 && 'text-error-base')}>
              {n(r.short_after_orders) ? qty(r.short_after_orders) : n(r.shortage) ? 'covered' : ''}
            </Td>
          </Tr>
        ))}
        {!loading && rows.length === 0 && <EmptyRow colSpan={showPlan ? 8 : 7} icon={RiStackLine}>No material needed.</EmptyRow>}
      </tbody>
    </Table>
  )
}

export function ProductionPlan() {
  const now = new Date()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const f = useFilters({ year: String(now.getFullYear()), month: String(now.getMonth() + 1), upto: '' })
  const { year, month, upto } = f.applied
  const [plan, setPlan] = useState<Record<number, string>>({})
  const [confirming, setConfirming] = useState(false)
  const [made, setMade] = useState<{ id: number; number: string; location: string; lines: number }[]>([])
  const data = useQuery({
    queryKey: ['/production/plan', year, month, upto],
    queryFn: () => api<{ plan: PlanRow[] } & Material>(`/production/plan/${qs({ year, month, upto })}`),
  })
  const rows = useMemo(() => data.data?.plan ?? [], [data.data])
  useEffect(() => { setPlan(Object.fromEntries(rows.map((r) => [r.item, n(r.to_make) > 0 ? r.to_make : '']))) }, [rows])
  const chosen = rows.filter((r) => n(plan[r.item]) > 0 && r.bom)
  const make = useMutation({
    mutationFn: (body: object) => api<{ work_orders: typeof made }>('/production/plan/work-orders/', { method: 'POST', json: body }),
    onSuccess: (res) => {
      setMade(res.work_orders)
      setConfirming(false)
      void queryClient.invalidateQueries({ queryKey: ['/production/plan'] })
    },
  })
  const years = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].map((y) => ({ value: String(y), label: String(y) }))
  const isPhone = useIsPhone()
  const [openRow, setOpenRow] = useState<PlanRow | null>(null)
  if (isPhone) return (
    <div>
      <PageHeader title="Production plan" code="S4009" icon={RiCalendarScheduleLine}
        description="What the customers' schedules still need made this month. Tap an item to change how many to plan." />
      <ErrorBanner error={data.error} />
      {made.length > 0 && (
        <Notice tone="success" className="mb-4">
          Draft work orders made: {made.map((w, i) => <span key={w.id}>{i > 0 && ', '}<Link className="font-medium underline" to={`/production/work-orders/${w.id}`}>{w.number}</Link> ({w.location})</span>)}.
          Approve them on the work order screen.
        </Notice>
      )}
      {(data.data?.missing_bom.length ?? 0) > 0 && (
        <Notice tone="warning" className="mb-4">No approved BOM for {data.data?.missing_bom.join(', ')}: they can't be planned yet.</Notice>
      )}
      <div className="mb-3 grid grid-cols-2 gap-2">
        <Select aria-label="Month" value={month} onChange={(v) => f.apply({ month: v })} options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />
        <Select aria-label="Year" value={year} onChange={(v) => f.apply({ year: v })} options={years} />
        <InlineField label="Up to day" className="col-span-2"><TextInput className="w-full" type="number" inputMode="numeric" placeholder="All days" value={upto} onChange={(v) => f.apply({ upto: v })} /></InlineField>
      </div>
      <Cards items={rows} getKey={(r) => r.item} marked={(r) => n(plan[r.item]) > 0 && Boolean(r.bom)}
        empty={data.isLoading ? 'Loading…' : 'No customer schedule for this month. Enter schedules on the Monthly schedule screen.'}
        onOpen={can('production.add_workorder') ? (r) => r.bom && setOpenRow(r) : undefined}
        render={(r) => (
          <span className="flex min-w-0 flex-col gap-0.5 text-left">
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
              <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{n(plan[r.item]) > 0 ? `Plan ${qty(plan[r.item])}` : ''}</span>
            </span>
            <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name} · {r.parties.map((p) => p.name).join(', ')}</span>
            <CardFigures items={[
              ['Scheduled', qty(r.scheduled)],
              ['On work orders', n(r.on_work_orders) ? qty(r.on_work_orders) : '–'],
              ['To make', <span key="v" className={n(r.to_make) > 0 ? 'text-warning-base' : ''}>{n(r.to_make) ? qty(r.to_make) : '—'}</span>],
            ]} />
            <span className={r.bom ? 'text-paragraph-xs text-text-sub-600' : 'text-paragraph-xs text-warning-base'}>
              {r.bom ? `${r.bom_location}${r.is_jobwork ? ' · job work' : ''}` : 'No approved BOM'} · despatched {qty(r.despatched)} · in stock {qty(r.finished_stock)}
            </span>
          </span>
        )} />
      <h2 className="mb-2 mt-6 text-label-md text-text-sub-600">Material for this plan</h2>
      <MaterialTable data={data.data} loading={data.isLoading} showPlan />
      {can('production.add_workorder') && chosen.length > 0 && (
        <div className="sticky bottom-0 z-10 mt-4 rounded-2xl bg-bg-white-0 p-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200">
          <Button tone="primary" icon={RiHammerLine} className="w-full" onClick={() => setConfirming(true)}>Make work orders for {chosen.length} item{chosen.length === 1 ? '' : 's'}</Button>
        </div>
      )}
      <Sheet open={Boolean(openRow)} onClose={() => setOpenRow(null)} icon={RiCalendarScheduleLine} title={openRow?.item_code ?? ''}
        footer={openRow && (
          <>
            <Button onClick={() => { setPlan((p) => ({ ...p, [openRow.item]: '' })); setOpenRow(null) }}>Don't plan</Button>
            <Button tone="primary" onClick={() => setOpenRow(null)}>Done</Button>
          </>
        )}>
        {openRow && (
          <div className="flex flex-col gap-4 pb-2">
            <p className="m-0 text-paragraph-md text-text-sub-600">{openRow.item_name}<br />Still to make this month: {qty(openRow.to_make)} {openRow.uom}</p>
            <InlineField label={`Plan now (${openRow.uom})`}>
              <TextInput size="medium" className="w-full" align="right" type="number" inputMode="decimal" value={plan[openRow.item] ?? ''}
                onChange={(v) => setPlan((p) => ({ ...p, [openRow.item]: v }))} />
            </InlineField>
          </div>
        )}
      </Sheet>
      {confirming && <MakeDialog rows={chosen} plan={plan} busy={make.isPending} error={make.error} onClose={() => setConfirming(false)}
        onSubmit={(series, when) => make.mutate({
          series, date: when, remarks: `From ${MONTHS[Number(month) - 1]} ${year} schedule`,
          lines: chosen.map((r) => ({ item: r.item, qty: plan[r.item], party: r.is_jobwork ? r.parties[0]?.id : null })),
        })} />}
    </div>
  )
  return (
    <div>
      <PageHeader title="Production plan" code="S4009" icon={RiCalendarScheduleLine}
        description="What the customers' schedules still need made this month, and the material for it.">
        <Button icon={RiFileExcel2Line} disabled={!data.data?.rows.length} onClick={() => toCsv(data.data?.rows ?? [], `material-${year}-${month}.csv`)}>Export material</Button>
        {can('production.add_workorder') && (
          <Button tone="primary" icon={RiHammerLine} disabled={!chosen.length} onClick={() => setConfirming(true)}>Make work orders</Button>
        )}
      </PageHeader>
      <ErrorBanner error={data.error} />
      {made.length > 0 && (
        <Notice tone="success" className="mb-4">
          Draft work orders made: {made.map((w, i) => <span key={w.id}>{i > 0 && ', '}<Link className="font-medium underline" to={`/production/work-orders/${w.id}`}>{w.number}</Link> ({w.location})</span>)}.
          Approve them on the work order screen.
        </Notice>
      )}
      {(data.data?.missing_bom.length ?? 0) > 0 && (
        <Notice tone="warning" className="mb-4">No approved BOM for {data.data?.missing_bom.join(', ')}: their material is not counted and they can't be planned yet.</Notice>
      )}
      <Card flush title="Plan" className="mb-4">
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <InlineField label="Month"><Select className="w-40" value={f.draft.month} onChange={f.set('month')} options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} /></InlineField>
          <InlineField label="Year"><Select className="w-28" value={f.draft.year} onChange={f.set('year')} options={years} /></InlineField>
          <InlineField label="Deliveries up to day"><TextInput className="w-24" type="number" placeholder="All" value={f.draft.upto} onChange={f.set('upto')} /></InlineField>
        </FilterBar>
        <div className="p-2">
          <Table dense>
            <thead><tr>
              <Th>Item</Th><Th>Customer</Th><Th>Process</Th><Th align="right">Scheduled</Th><Th align="right">Despatched</Th>
              <Th align="right">Finished stock</Th><Th align="right">On work orders</Th><Th align="right">To make</Th><Th align="right">Plan now</Th>
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.item}>
                  <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                  <Td muted>{r.parties.map((p) => p.name).join(', ')}</Td>
                  <Td muted>{r.bom ? `${r.bom_location}${r.is_jobwork ? ' · job work' : ''}` : <span className="text-warning-base">no approved BOM</span>}</Td>
                  <Td align="right" className="tabular-nums">{qty(r.scheduled)}</Td>
                  <Td align="right" className="tabular-nums">{n(r.despatched) ? qty(r.despatched) : ''}</Td>
                  <Td align="right" className="tabular-nums">{n(r.finished_stock) ? qty(r.finished_stock) : ''}</Td>
                  <Td align="right" className="tabular-nums">{n(r.on_work_orders) ? qty(r.on_work_orders) : ''}</Td>
                  <Td align="right" strong className="tabular-nums">{n(r.to_make) ? qty(r.to_make) : '—'}</Td>
                  <Td align="right">
                    <TextInput className="ml-auto w-28" align="right" type="number" disabled={!r.bom} value={plan[r.item] ?? ''}
                      onChange={(v) => setPlan((p) => ({ ...p, [r.item]: v }))} />
                  </Td>
                </Tr>
              ))}
              {!data.isLoading && rows.length === 0 && (
                <EmptyRow colSpan={9} icon={RiCalendarScheduleLine}>No customer schedule for this month. Enter schedules on the Monthly schedule screen.</EmptyRow>
              )}
            </tbody>
          </Table>
        </div>
      </Card>
      <Card flush title="Material" description="For the plan above plus what open work orders still need. Free stock leaves out QC hold, rejection and rework stores.">
        <div className="p-2"><MaterialTable data={data.data} loading={data.isLoading} showPlan /></div>
      </Card>
      {confirming && <MakeDialog rows={chosen} plan={plan} busy={make.isPending} error={make.error} onClose={() => setConfirming(false)}
        onSubmit={(series, when) => make.mutate({
          series, date: when, remarks: `From ${MONTHS[Number(month) - 1]} ${year} schedule`,
          lines: chosen.map((r) => ({ item: r.item, qty: plan[r.item], party: r.is_jobwork ? r.parties[0]?.id : null })),
        })} />}
    </div>
  )
}

function MakeDialog({ rows, plan, busy, error, onClose, onSubmit }: {
  rows: PlanRow[]; plan: Record<number, string>; busy: boolean; error: unknown; onClose: () => void; onSubmit: (series: number, when: string) => void
}) {
  const series = useSeries('WO')
  const [pick, setPick] = useState<number | null>(null)
  const [when, setWhen] = useState(today())
  const seriesList = useDocSeries(series.data, when, pick, true, setPick)
  const chosen = pick
  const shared = rows.filter((r) => r.is_jobwork && r.parties.length > 1)
  return (
    <Modal title="Make draft work orders" icon={RiHammerLine} onClose={onClose}
      description="One work order per process. They start as drafts awaiting approval."
      footer={<>
        <Button onClick={onClose}>Back</Button>
        <Button tone="primary" disabled={busy || !chosen} onClick={() => chosen && onSubmit(chosen, when)}>{busy ? 'Making…' : `Make for ${rows.length} item${rows.length > 1 ? 's' : ''}`}</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <ErrorBanner error={error} />
        <InlineField label="Series"><SeriesSelect className="w-72" list={seriesList} value={chosen} onChange={setPick} /></InlineField>
        <InlineField label="Date"><TextInput type="date" className="w-44" value={when} onChange={setWhen} /></InlineField>
        <ul className="text-paragraph-sm text-text-sub-600">
          {rows.map((r) => <li key={r.item}>{r.item_code}: <span className="font-medium text-text-strong-950">{qty(plan[r.item])}</span> at {r.bom_location}</li>)}
        </ul>
        {shared.length > 0 && (
          <Notice tone="warning"><RiAlertLine className="mr-1 inline size-4" />
            {shared.map((r) => r.item_code).join(', ')} is on more than one customer's schedule; the job work order is made for {shared[0].parties[0].name}. Change it on the work order if needed.
          </Notice>
        )}
      </div>
    </Modal>
  )
}

export function MaterialShortage() {
  const data = useQuery({ queryKey: ['/production/shortage'], queryFn: () => api<Material>('/production/shortage/') })
  const short = (data.data?.rows ?? []).filter((r) => n(r.short_after_orders) > 0).length
  const isPhone = useIsPhone()
  return (
    <div>
      <PageHeader title="Material shortage" code="S4010" icon={RiStackLine}
        description="What approved and draft work orders still need, against free stock and open purchase orders.">
        {!isPhone && <Button icon={RiFileExcel2Line} disabled={!data.data?.rows.length} onClick={() => toCsv(data.data?.rows ?? [], `material-shortage-${today()}.csv`)}>Export CSV</Button>}
      </PageHeader>
      <ErrorBanner error={data.error} />
      {short > 0 && <Notice tone="error" className="mb-4">{short} material{short > 1 ? 's are' : ' is'} short even after open purchase orders arrive.</Notice>}
      {isPhone ? <MaterialTable data={data.data} loading={data.isLoading} showPlan={false} />
        : <Card flush><div className="p-2"><MaterialTable data={data.data} loading={data.isLoading} showPlan={false} /></div></Card>}
    </div>
  )
}
