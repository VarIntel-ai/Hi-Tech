import { RiArchive2Line, RiFileExcel2Line, RiLineChartLine, RiRoadMapLine } from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { api, qs, fromThisUnit } from '../../api/client'
import type { Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { useNavigate } from 'react-router-dom'
import { CardFigures, Cards } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, Checkbox, cn, EmptyRow, ErrorBanner, FilterBar, InlineField, PageHeader, Select, Table, Td, TextInput, Tf, Th, Tr, useFilters,
} from '../../components/ui'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'

function toCsv(rows: Record<string, unknown>[], filename: string) {
  if (!rows.length) return
  const cols = Object.keys(rows[0])
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const text = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

interface PlanRow {
  di: number; di_line: number; party: number; party_name: string; di_date: string; di_no: string; removal_at: string | null; unload_time: string
  item: number; item_code: string; item_name: string; uom: string; di_qty: string; packed_qty: string; invoiced_qty: string; balance_qty: string; free_stock: string
}

/** Legacy S5032: DI quantity against what is packed and invoiced, with free stock, in despatch order. */
export function DespatchPlanning() {
  const { can } = useSession()
  // From two weeks back or the first of the month, whichever is earlier: a delivery that is late from last month still shows.
  const earliest = () => {
    const d = new Date()
    d.setDate(d.getDate() - 14)
    const back = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return back < firstOfMonth() ? back : firstOfMonth()
  }
  const f = useFilters({ from: earliest(), to: today(), party: '', pending: '1' })
  const { from, to } = f.applied
  const partyId = Number(f.applied.party) || null
  const pending = f.applied.pending === '1'
  const plan = useQuery({
    queryKey: ['/despatch/planning', from, to, partyId, pending],
    queryFn: () => api<PlanRow[]>(`/despatch/planning/${qs({ date_from: from, date_to: to, party: partyId, pending: pending ? 1 : 0 })}`, { allUnits: true }),
  })
  const rows = plan.data ?? []
  const sum = (k: keyof PlanRow) => rows.reduce((s, r) => s + Number(r[k]), 0)
  const isPhone = useIsPhone()
  const navigate = useNavigate()
  const canPack = can('despatch.add_packinglist')
  return (
    <div>
      <PageHeader title="Despatch planning" code="S5032" icon={RiRoadMapLine}
        description="What customers asked for (DI), what is packed and invoiced, what is still to go, and whether free stock covers it. Earliest despatch time first.">
        <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows as unknown as Record<string, unknown>[], `despatch-plan-${from}-${to}.csv`)}>Export CSV</Button>
      </PageHeader>
      <ErrorBanner error={plan.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <InlineField label="DI from"><TextInput type="date" className="w-40" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-40" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <div className="w-72 max-md:w-full"><Lookup<Party> endpoint="/masters/parties/" value={Number(f.draft.party) || null} display={(x) => `${x.code} - ${x.name}`} onChange={(pid) => f.set('party')(pid ? String(pid) : '')} aria-label="Customer" placeholder="All customers" /></div>
          <Checkbox label="Pending only" checked={f.draft.pending === '1'} onChange={(on) => f.set('pending')(on ? '1' : '0')} />
        </FilterBar>
        <div className="p-2">
          {isPhone ? (
            <>
              <Cards items={rows} getKey={(r) => r.di_line}
                empty={plan.isLoading ? 'Loading…' : pending ? 'Nothing pending: every DI in this period is packed.' : 'No DI in this period.'}
                onOpen={canPack ? (r) => { if (Number(r.balance_qty) > 0) navigate(`/despatch/packing-lists/new?party=${r.party}`) } : undefined}
                render={(r) => {
                  const short = Number(r.balance_qty) > 0 && Number(r.free_stock) < Number(r.balance_qty)
                  const left = Number(r.balance_qty) > 0
                  return (
                    <span className="flex min-w-0 flex-col gap-0.5 text-left">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                        <span className={cn('shrink-0 text-label-md tabular-nums', left ? 'text-text-strong-950' : 'text-success-base')}>{left ? `${qty(r.balance_qty)} to pack` : 'Packed'}</span>
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{r.party_name}</span>
                      <span className="text-paragraph-sm text-text-sub-600">DI {r.di_no} · {r.removal_at ? `by ${dateTime(r.removal_at)}` : date(r.di_date)}</span>
                      <CardFigures items={[
                        ['DI qty', qty(r.di_qty)], ['Packed', qty(r.packed_qty)],
                        ['Free stock', <span key="v" className={short ? 'text-error-base' : ''}>{qty(r.free_stock)}</span>],
                      ]} />
                      {left && canPack && <span className="mt-1 text-label-sm text-primary-base">Tap to pack →</span>}
                    </span>
                  )
                }} />
              {rows.length > 0 && <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950"><span>Still to pack</span><span className="tabular-nums">{qty(sum('balance_qty'))}</span></p>}
            </>
          ) : (
          <Table>
            <thead><tr>
              <Th>Despatch by</Th><Th>Customer</Th><Th>DI no.</Th><Th>DI date</Th><Th className="min-w-[200px]">Item</Th>
              <Th align="right">DI qty</Th><Th align="right">Packed</Th><Th align="right">Invoiced</Th><Th align="right">To pack</Th><Th align="right">Free stock</Th><Th />
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                const short = Number(r.balance_qty) > 0 && Number(r.free_stock) < Number(r.balance_qty)
                return (
                  <Tr key={r.di_line}>
                    <Td className="whitespace-nowrap">{r.removal_at ? dateTime(r.removal_at) : <span className="text-text-sub-600">{r.unload_time || '—'}</span>}</Td>
                    <Td>{r.party_name}</Td>
                    <Td strong>{r.di_no}<UnitTag row={r} className="ml-1.5" /></Td>
                    <Td className="whitespace-nowrap">{date(r.di_date)}</Td>
                    <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                    <Td align="right" className="tabular-nums">{qty(r.di_qty)}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.packed_qty)}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.invoiced_qty)}</Td>
                    <Td align="right" strong className="tabular-nums">{qty(r.balance_qty)}</Td>
                    <Td align="right" className={cn('tabular-nums', short && 'font-medium text-error-base')} title={short ? 'Free stock does not cover the quantity still to pack' : undefined}>{qty(r.free_stock)}</Td>
                    <Td>{Number(r.balance_qty) > 0 && can('despatch.add_packinglist') && <ButtonLink size="xsmall" tone="soft" icon={RiArchive2Line} to={(r as { _unit?: number })._unit ? `/despatch/packing-lists/new?party=${r.party}&unit=${(r as { _unit?: number })._unit}` : fromThisUnit(`/despatch/packing-lists/new?party=${r.party}`)}>Pack</ButtonLink>}</Td>
                  </Tr>
                )
              })}
              {!plan.isLoading && rows.length === 0 && <EmptyRow colSpan={11} icon={RiRoadMapLine}>{pending ? 'Nothing pending: every DI in this period is packed.' : 'No DI in this period.'}</EmptyRow>}
            </tbody>
            {rows.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={5}>Total</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum('di_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum('packed_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum('invoiced_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum('balance_qty'))}</Tf>
                <Tf colSpan={2} />
              </tr></tfoot>
            )}
          </Table>
          )}
        </div>
      </Card>
    </div>
  )
}

interface PerfRow {
  party: number; party_name: string; item: number; item_code: string; item_name: string; uom: string; scheduled_qty: string; despatched_qty: string
  balance_qty: string; excess_qty: string; achieved_pct: string | null; despatched_value: string; tentative_1: string; tentative_2: string
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** Legacy S5006 Sale Schedule Performance: monthly schedule against posted invoices. */
export function SchedulePerformance() {
  const now = new Date()
  const f = useFilters({ year: String(now.getFullYear()), month: String(now.getMonth() + 1), party: '', pending: '' })
  const year = Number(f.applied.year) || now.getFullYear()
  const month = Number(f.applied.month)
  const partyId = Number(f.applied.party) || null
  const pendingOnly = f.applied.pending === '1'
  const perf = useQuery({
    queryKey: ['/despatch/schedule-performance', year, month, partyId],
    queryFn: () => api<PerfRow[]>(`/despatch/schedule-performance/${qs({ year, month, party: partyId })}`, { allUnits: true }),
  })
  const rows = (perf.data ?? []).filter((r) => !pendingOnly || Number(r.balance_qty) > 0)
  const sum = (k: keyof PerfRow) => rows.reduce((s, r) => s + Number(r[k]), 0)
  const sched = sum('scheduled_qty')
  const isPhone = useIsPhone()
  const pctTone = (pct: number | null) => pct == null ? '' : pct >= 100 ? 'text-success-base' : pct < 50 ? 'text-error-base' : 'text-warning-base'
  return (
    <div>
      <PageHeader title="Schedule performance" code="S5006" icon={RiLineChartLine}
        description="How much of each customer's monthly schedule was despatched (posted invoices in that month).">
        <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => toCsv(rows as unknown as Record<string, unknown>[], `schedule-performance-${year}-${month}.csv`)}>Export CSV</Button>
      </PageHeader>
      <ErrorBanner error={perf.error} />
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <Select aria-label="Month" className="w-40" value={f.draft.month} onChange={f.set('month')} options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />
          <TextInput aria-label="Year" type="number" className="w-28" value={f.draft.year} onChange={f.set('year')} />
          <div className="w-72 max-md:w-full"><Lookup<Party> endpoint="/masters/parties/" value={Number(f.draft.party) || null} display={(x) => `${x.code} - ${x.name}`} onChange={(pid) => f.set('party')(pid ? String(pid) : '')} aria-label="Customer" placeholder="All customers" /></div>
          <Checkbox label="Pending only" checked={f.draft.pending === '1'} onChange={(on) => f.set('pending')(on ? '1' : '')} />
        </FilterBar>
        <div className="p-2">
          {isPhone ? (
            <>
              <Cards items={rows} getKey={(r) => `${r.party}-${r.item}`} empty={perf.isLoading ? 'Loading…' : 'No schedule entered for this month.'}
                render={(r) => {
                  const pct = r.achieved_pct == null ? null : Number(r.achieved_pct)
                  return (
                    <span className="flex min-w-0 flex-col gap-0.5 text-left">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                        <span className={cn('shrink-0 text-label-md tabular-nums', pctTone(pct))}>{pct == null ? '—' : `${pct}% done`}</span>
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{r.party_name}</span>
                      <CardFigures items={[['Scheduled', qty(r.scheduled_qty)], ['Despatched', qty(r.despatched_qty)], ['Balance', qty(r.balance_qty)]]} />
                    </span>
                  )
                }} />
              {rows.length > 0 && (
                <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950">
                  <span>{qty(sum('despatched_qty'))} of {qty(sched)} despatched</span>
                  <span className="tabular-nums">{sched ? `${((sum('despatched_qty') * 100) / sched).toFixed(1)}%` : ''}</span>
                </p>
              )}
            </>
          ) : (
          <Table>
            <thead><tr>
              <Th>Customer</Th><Th className="min-w-[200px]">Item</Th><Th align="right">Scheduled</Th><Th align="right">Despatched</Th><Th align="right">Balance</Th>
              <Th align="right">Excess</Th><Th align="right">Achieved</Th><Th align="right">Value despatched</Th><Th align="right">Next 2 months (tent.)</Th>
            </tr></thead>
            <tbody>
              {rows.map((r) => {
                const pct = r.achieved_pct == null ? null : Number(r.achieved_pct)
                return (
                  <Tr key={`${r.party}-${r.item}`}>
                    <Td>{r.party_name}<UnitTag row={r} className="ml-1.5" /></Td>
                    <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                    <Td align="right" className="tabular-nums">{qty(r.scheduled_qty)}</Td>
                    <Td align="right" className="tabular-nums">{qty(r.despatched_qty)}</Td>
                    <Td align="right" strong className="tabular-nums">{qty(r.balance_qty)}</Td>
                    <Td align="right" className="tabular-nums">{Number(r.excess_qty) ? qty(r.excess_qty) : ''}</Td>
                    <Td align="right" className={cn('tabular-nums', pct != null && (pct >= 100 ? 'text-success-base' : pct < 50 ? 'text-error-base' : 'text-warning-base'))}>{pct == null ? '—' : `${pct}%`}</Td>
                    <Td align="right" className="tabular-nums">{money(r.despatched_value)}</Td>
                    <Td align="right" muted className="tabular-nums">{qty(r.tentative_1)} / {qty(r.tentative_2)}</Td>
                  </Tr>
                )
              })}
              {!perf.isLoading && rows.length === 0 && <EmptyRow colSpan={9} icon={RiLineChartLine}>No schedule entered for this month.</EmptyRow>}
            </tbody>
            {rows.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={2}>Total</Tf>
                <Tf align="right" className="tabular-nums">{qty(sched)}</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum('despatched_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum('balance_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum('excess_qty'))}</Tf>
                <Tf align="right" className="tabular-nums">{sched ? `${((sum('despatched_qty') * 100) / sched).toFixed(1)}%` : ''}</Tf>
                <Tf align="right" className="tabular-nums">{money(sum('despatched_value'))}</Tf>
                <Tf />
              </tr></tfoot>
            )}
          </Table>
          )}
        </div>
      </Card>
    </div>
  )
}
