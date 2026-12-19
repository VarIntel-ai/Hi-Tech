import { ShareMenu } from '../../components/ShareMenu'
import { useQuery } from '@tanstack/react-query'
import { RiArchiveStackLine, RiBookOpenLine, RiCalendarLine, RiFileExcel2Line } from '@remixicon/react'
import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { api, qs } from '../../api/client'
import type { Item, Location, Party } from '../../api/types'
import { CardFigures, Cards } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { useIsPhone } from '../../platform/screen'
import { Button, Card, EmptyRow, ErrorBanner, FilterBar, HintText, InlineField, Loading, PageHeader, Select, Table, Td, Tf, Th, TextInput, Tr, useFilters } from '../../components/ui'
import { date, firstOfMonth, money, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'

function csv(name: string, head: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`
  const text = [head, ...rows].map((r) => r.map(esc).join(',')).join('\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${name}-${today()}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

const sum = <T,>(rows: T[], pick: (r: T) => string) => rows.reduce((s, r) => s + Number(pick(r)), 0)

/** The registers' filter bar. It shows the draft values (party and item hold an id as text); `onSearch` makes them the list's filters. */
function Filters({ from, to, setFrom, setTo, party, setParty, item, setItem, onSearch, dirty, children }: {
  from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void
  party?: string; setParty?: (v: string) => void; item: string; setItem: (v: string) => void
  onSearch: () => void; dirty: boolean; children?: React.ReactNode
}) {
  return (
    <FilterBar className="no-print" onSearch={onSearch} dirty={dirty}>
      <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={setFrom} /></InlineField>
      <InlineField label="Up to"><TextInput type="date" className="w-40" value={to} onChange={setTo} /></InlineField>
      {setParty && (
        <div className="w-60 max-md:w-full">
          <Lookup<Party> endpoint="/masters/parties/" value={Number(party) || null} display={(p) => `${p.code} - ${p.name}`} onChange={(id) => setParty(id ? String(id) : '')} placeholder="All parties" aria-label="Party" />
        </div>
      )}
      <div className="w-60 max-md:w-full">
        <Lookup<Item> endpoint="/masters/items/" value={Number(item) || null} display={(i) => `${i.code} - ${i.name}`} onChange={(id) => setItem(id ? String(id) : '')} placeholder="All items" aria-label="Item" />
      </div>
      {children}
    </FilterBar>
  )
}

interface Despatch { invoice_id: number | null; invoice_number: string; invoice_date: string | null; qty: string; value: string }
interface RegisterRow {
  receipt_id: number; receipt_number: string; receipt_date: string; party_code: string; party_name: string; f57_no: string; f57_date: string | null
  job_work: string; item: number; item_code: string; item_name: string; uom: string; challan_qty: string; received_qty: string; rejected_qty: string
  rate: string; received_value: string; despatched_qty: string; balance_qty: string; balance_value: string; despatches: Despatch[]
}

/** Every customer challan with the invoices that sent its parts back (legacy "Job Work Register"). */
export function JobWorkRegister() {
  const f = useFilters({ from: '2026-04-01', to: today(), party: '', item: '', show: 'all' })
  const { from, to, party, item, show } = f.applied
  const report = useQuery({
    queryKey: ['job-work-register', from, to, party, item, show],
    queryFn: () => api<RegisterRow[]>(`/gate/job-work-register/${qs({ from, to, party, item, show })}`, { allUnits: true }),
  })
  const rows = report.data ?? []
  const isPhone = useIsPhone()
  const exportRows = () => csv('job-work-register',
    ['Party', 'Receipt no.', 'Receipt date', '57F4 no.', '57F4 date', 'Item', 'Item name', 'Unit', 'Received', 'Rejected', 'Value', 'Invoice no.', 'Invoice date', 'Despatched', 'Balance'],
    rows.flatMap((r) => {
      const head = [r.party_name, r.receipt_number, r.receipt_date, r.f57_no, r.f57_date, r.item_code, r.item_name, r.uom, r.received_qty, r.rejected_qty, r.received_value]
      return r.despatches.length
        ? r.despatches.map((d, i) => [...head, d.invoice_number, d.invoice_date, d.qty, i === r.despatches.length - 1 ? r.balance_qty : ''])
        : [[...head, '', '', '0', r.balance_qty]]
    }))
  return (
    <div>
      <PageHeader title="Job work register" code="S3016" icon={RiBookOpenLine} description="Each customer challan received, the invoices that sent its parts back, and what is still with us.">
        <ShareMenu onPrint={() => window.print()} disabled={!rows.length} extra={[{ label: 'Export CSV', hint: 'opens in Excel', icon: RiFileExcel2Line, onSelect: exportRows }]} />
      </PageHeader>
      <ErrorBanner error={report.error} />
      <Card flush>
        <Filters from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} party={f.draft.party} setParty={f.set('party')}
          item={f.draft.item} setItem={f.set('item')} onSearch={() => f.apply()} dirty={f.dirty}>
          <Select aria-label="Show" className="w-36" value={f.draft.show} onChange={f.set('show')}
            options={[{ value: 'all', label: 'All' }, { value: 'pending', label: 'Pending' }, { value: 'complete', label: 'Complete' }]} />
        </Filters>
        <div className="no-print border-b border-stroke-soft-200 px-5 py-3">
          <HintText>The dates are the dates the material was received. Despatches are shown up to today.</HintText>
        </div>
        <div className="p-2">
          {isPhone ? (
            <div className="px-1">
              <Cards items={rows} getKey={(r) => `${r.receipt_id}-${r.item}`} empty={report.isLoading ? 'Loading…' : 'No challans for these filters.'}
                render={(r) => (
                  <span className="flex min-w-0 flex-col gap-0.5 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                      <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(r.balance_qty)} left</span>
                    </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600">{r.party_name}</span>
                    <span className="text-paragraph-sm text-text-sub-600">
                      <Link to={`/gate/receipts/${r.receipt_id}`}>{r.receipt_number}</Link> · 57F4 {r.f57_no} · {date(r.receipt_date)}
                    </span>
                    <CardFigures items={[['Received', qty(r.received_qty)], ['Sent back', qty(r.despatched_qty)], ['Value', `₹${money(r.received_value)}`]]} />
                    {r.despatches.length > 0 && (
                      <span className="mt-1 text-paragraph-sm text-text-sub-600">
                        Sent back on {r.despatches.map((d, i) => (
                          <Fragment key={i}>{i > 0 && ', '}{d.invoice_id ? <Link to={`/sales/invoices/${d.invoice_id}`}>{d.invoice_number}</Link> : d.invoice_number} ({qty(d.qty)})</Fragment>
                        ))}
                      </span>
                    )}
                  </span>
                )} />
              {rows.length > 0 && <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950"><span>Still with us</span><span className="tabular-nums">{qty(sum(rows, (r) => r.balance_qty))}</span></p>}
            </div>
          ) : (
          <Table dense>
            <thead>
              <tr><Th>Receipt</Th><Th>Party</Th><Th>57F4 no. & date</Th><Th>Item</Th><Th align="right">Received</Th><Th align="right">Rej.</Th><Th align="right">Value</Th>
                <Th>Sent back on</Th><Th align="right">Desp. qty</Th><Th align="right">Balance</Th></tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const list: (Despatch | null)[] = r.despatches.length ? r.despatches : [null]
                return list.map((d, i) => (
                  <Tr key={`${r.receipt_id}-${r.item}-${i}`}>
                    {i === 0 && (
                      <>
                        <Td rowSpan={list.length} className="whitespace-nowrap align-top"><Link to={`/gate/receipts/${r.receipt_id}`} className="font-medium">{r.receipt_number}</Link><UnitTag row={r} className="ml-1.5" /><br /><span className="text-paragraph-xs text-text-sub-600">{date(r.receipt_date)}</span></Td>
                        <Td rowSpan={list.length} className="align-top">{r.party_name}</Td>
                        <Td rowSpan={list.length} className="align-top">{r.f57_no} <span className="text-paragraph-xs text-text-sub-600">{date(r.f57_date)}</span></Td>
                        <Td rowSpan={list.length} className="align-top">{r.item_code}<br /><span className="text-paragraph-xs text-text-sub-600">{r.item_name}</span></Td>
                        <Td rowSpan={list.length} align="right" className="align-top tabular-nums">{qty(r.received_qty)}</Td>
                        <Td rowSpan={list.length} align="right" className="align-top tabular-nums">{Number(r.rejected_qty) ? qty(r.rejected_qty) : ''}</Td>
                        <Td rowSpan={list.length} align="right" className="align-top tabular-nums">{money(r.received_value)}</Td>
                      </>
                    )}
                    <Td className="whitespace-nowrap">
                      {d ? (d.invoice_id ? <Link to={`/sales/invoices/${d.invoice_id}`}>{d.invoice_number}</Link> : d.invoice_number) : <span className="text-text-soft-400">Not sent back yet</span>}
                      {d?.invoice_date && <span className="text-paragraph-xs text-text-sub-600"> {date(d.invoice_date)}</span>}
                    </Td>
                    <Td align="right" className="tabular-nums">{d ? qty(d.qty) : ''}</Td>
                    {i === 0 && <Td rowSpan={list.length} align="right" strong className="align-top tabular-nums">{qty(r.balance_qty)}</Td>}
                  </Tr>
                ))
              })}
              {!report.isLoading && !rows.length && <EmptyRow colSpan={10} icon={RiBookOpenLine}>No challans for these filters.</EmptyRow>}
            </tbody>
            {rows.length > 0 && (
              <tfoot><tr><Tf colSpan={4}>Total</Tf><Tf align="right" className="tabular-nums">{qty(sum(rows, (r) => r.received_qty))}</Tf>
                <Tf align="right" className="tabular-nums">{qty(sum(rows, (r) => r.rejected_qty))}</Tf><Tf align="right" className="tabular-nums">{money(sum(rows, (r) => r.received_value))}</Tf>
                <Tf /><Tf align="right" className="tabular-nums">{qty(sum(rows, (r) => r.despatched_qty))}</Tf><Tf align="right" className="tabular-nums">{qty(sum(rows, (r) => r.balance_qty))}</Tf></tr></tfoot>
            )}
          </Table>
          )}
        </div>
      </Card>
    </div>
  )
}

interface StockRow {
  party: number; party_code: string; party_name: string; item: number; item_code: string; item_name: string; uom: string
  opening: string; received: string; rejected: string; despatched: string; closing: string; closing_value: string
}

/** Customer and part wise stock of customer-owned parts (legacy "Stock Register - Job Work"). */
export function JobWorkStockRegister() {
  const f = useFilters({ from: firstOfMonth(), to: today(), party: '', item: '' })
  const { from, to, party, item } = f.applied
  const report = useQuery({
    queryKey: ['job-work-stock-register', from, to, party, item],
    queryFn: () => api<{ rows: StockRow[] }>(`/gate/job-work-stock-register/${qs({ from, to, party, item })}`, { allUnits: true }),
  })
  const rows = report.data?.rows ?? []
  const parties = [...new Set(rows.map((r) => r.party))]
  const cols: (keyof StockRow)[] = ['opening', 'received', 'rejected', 'despatched', 'closing']
  const isPhone = useIsPhone()
  return (
    <div>
      <PageHeader title="Stock register (job work)" code="S3017" icon={RiArchiveStackLine} description="Customers' parts lying with us: opening, received, sent back and closing for the period.">
        <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => csv('job-work-stock',
          ['Party', 'Item', 'Item name', 'Unit', 'Opening', 'Received', 'Rejected', 'Despatched', 'Closing', 'Closing value'],
          rows.map((r) => [r.party_name, r.item_code, r.item_name, r.uom, r.opening, r.received, r.rejected, r.despatched, r.closing, r.closing_value]))}>Export CSV</Button>
        <ShareMenu onPrint={() => window.print()} disabled={!rows.length} />
      </PageHeader>
      <ErrorBanner error={report.error} />
      <Card flush>
        <Filters from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} party={f.draft.party} setParty={f.set('party')}
          item={f.draft.item} setItem={f.set('item')} onSearch={() => f.apply()} dirty={f.dirty} />
        <div className="no-print border-b border-stroke-soft-200 px-5 py-3">
          <HintText>Closing = opening + received − rejected − despatched. The value is at the rate on the customer's challan.</HintText>
        </div>
        <div className="p-2">
          {isPhone ? (
            <div className="flex flex-col gap-5 px-1">
              {parties.map((id) => {
                const list = rows.filter((r) => r.party === id)
                return (
                  <section key={id}>
                    <h2 className="mb-2 flex items-baseline justify-between gap-3 px-1 text-label-md text-text-strong-950">
                      <span className="truncate">{list[0].party_name}</span><span className="shrink-0 tabular-nums">₹{money(sum(list, (r) => r.closing_value))}</span>
                    </h2>
                    <Cards items={list} getKey={(r) => r.item}
                      render={(r) => (
                        <span className="flex min-w-0 flex-col gap-0.5 text-left">
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                            <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(r.closing)} {r.uom}</span>
                          </span>
                          <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}</span>
                          <CardFigures items={[['Opening', qty(r.opening)], ['Received', qty(r.received)], ['Sent back', qty(r.despatched)]]} />
                        </span>
                      )} />
                  </section>
                )
              })}
              {!report.isLoading && !rows.length && <p className="py-10 text-center text-paragraph-sm text-text-sub-600">No job work stock in this period.</p>}
            </div>
          ) : (
          <Table dense>
            <thead><tr><Th>Item</Th><Th>Unit</Th><Th align="right">Opening</Th><Th align="right">Received</Th><Th align="right">Rej./scrap</Th><Th align="right">Despatched</Th><Th align="right">Closing</Th><Th align="right">Closing value</Th></tr></thead>
            {parties.map((id) => {
              const list = rows.filter((r) => r.party === id)
              return (
                <tbody key={id}>
                  <tr><Td colSpan={8} className="bg-primary-alpha-10 text-paragraph-sm"><span className="font-medium">Party {list[0].party_code}</span> <span className="text-text-sub-600">{list[0].party_name}</span></Td></tr>
                  {list.map((r) => (
                    <Tr key={r.item}>
                      <Td>{r.item_code} <span className="text-paragraph-xs text-text-sub-600">{r.item_name}</span><UnitTag row={r} className="ml-1.5" /></Td><Td muted>{r.uom}</Td>
                      {cols.map((c) => <Td key={c} align="right" strong={c === 'closing'} className="tabular-nums">{qty(r[c] as string)}</Td>)}
                      <Td align="right" className="tabular-nums">{money(r.closing_value)}</Td>
                    </Tr>
                  ))}
                  <tr><Tf colSpan={2}>Party total</Tf>{cols.map((c) => <Tf key={c} align="right" className="tabular-nums">{qty(sum(list, (r) => r[c] as string))}</Tf>)}
                    <Tf align="right" className="tabular-nums">{money(sum(list, (r) => r.closing_value))}</Tf></tr>
                  <tr aria-hidden="true"><td colSpan={8} className="h-3 p-0" /></tr>
                </tbody>
              )
            })}
            {!report.isLoading && !rows.length && <tbody><EmptyRow colSpan={8} icon={RiArchiveStackLine}>No job work stock in this period.</EmptyRow></tbody>}
          </Table>
          )}
        </div>
      </Card>
    </div>
  )
}

interface DailyRow {
  item: number; item_code: string; item_name: string; uom: string; location: number; location_code: string
  owner: number | null; owner_name: string
  opening: string; qty_in: string; qty_out: string; closing: string
  days: { date: string; opening: string; qty_in: string; qty_out: string; closing: string }[]
}

/** Day by day stock of each item in a store (legacy "Daily Stock Register"). */
export function DailyStockRegister() {
  const f = useFilters({ from: firstOfMonth(), to: today(), item: '', location: '' })
  const { from, to, item, location } = f.applied
  const report = useQuery({
    queryKey: ['daily-stock-register', from, to, item, location],
    queryFn: () => api<{ rows: DailyRow[] }>(`/inventory/daily-stock-register/${qs({ from, to, item, location })}`, { allUnits: true }),
  })
  const rows = report.data?.rows ?? []
  const isPhone = useIsPhone()
  return (
    <div>
      <PageHeader title="Daily stock register" code="S3018" icon={RiCalendarLine} description="Opening, receipts, issues and closing of every item, store by store, for each day it moved.">
        {!isPhone && <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => csv('daily-stock',
          ['Item', 'Item name', 'Unit', 'Store', 'Owner', 'Date', 'Opening', 'In', 'Out', 'Closing'],
          rows.flatMap((r) => r.days.length ? r.days.map((d) => [r.item_code, r.item_name, r.uom, r.location_code, r.owner_name, d.date, d.opening, d.qty_in, d.qty_out, d.closing])
            : [[r.item_code, r.item_name, r.uom, r.location_code, r.owner_name, '', r.opening, '0', '0', r.closing]]))}>Export CSV</Button>}
        <ShareMenu onPrint={() => window.print()} disabled={!rows.length} />
      </PageHeader>
      <ErrorBanner error={report.error} />
      <Card flush>
        <Filters from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} item={f.draft.item} setItem={f.set('item')}
          onSearch={() => f.apply()} dirty={f.dirty}>
          <div className="w-48 max-md:w-full">
            <Lookup<Location> endpoint="/masters/locations/" value={Number(f.draft.location) || null} display={(l) => `${l.code} - ${l.name}`} onChange={(id) => f.set('location')(id ? String(id) : '')} placeholder="All stores" aria-label="Store" />
          </div>
        </Filters>
        {isPhone ? (
          <div className="p-2">
            {report.isLoading ? <Loading /> : (
              <Cards items={rows} getKey={(r) => `${r.item}-${r.location}-${r.owner ?? ''}`} empty="No stock for these filters." render={(r) => (
                <span className="flex min-w-0 flex-col gap-1 text-left">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                    <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(r.closing)} <span className="text-paragraph-xs font-normal text-text-sub-600">{r.uom}</span></span>
                  </span>
                  <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name} · store {r.location_code}{r.owner_name ? ` · ${r.owner_name}` : ''}</span>
                  <CardFigures items={[['Opening', qty(r.opening)], ['Received', qty(r.qty_in)], ['Issued', qty(r.qty_out)]]} />
                  {r.days.length > 0 ? (
                    <span className="mt-1 flex flex-col gap-0.5 border-t border-stroke-soft-200 pt-2 text-paragraph-xs tabular-nums text-text-sub-600">
                      {r.days.map((d) => (
                        <span key={d.date} className="flex justify-between gap-2">
                          <span>{date(d.date)}</span>
                          <span>{Number(d.qty_in) ? <span className="text-success-base">+{qty(d.qty_in)} </span> : null}{Number(d.qty_out) ? <span className="text-error-base">−{qty(d.qty_out)} </span> : null}→ <span className="text-text-strong-950">{qty(d.closing)}</span></span>
                        </span>
                      ))}
                    </span>
                  ) : <span className="text-paragraph-xs text-text-sub-600">No movement</span>}
                </span>
              )} />
            )}
          </div>
        ) : (
        <div className="p-2">
          <Table dense>
            <thead><tr><Th>Date</Th><Th align="right">Opening</Th><Th align="right">Received</Th><Th align="right">Issued</Th><Th align="right">Closing</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={`${r.item}-${r.location}-${r.owner ?? 'own'}`}>
                  <tr><Td colSpan={5} className="bg-primary-alpha-10 text-paragraph-sm">
                    <span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name} · store {r.location_code} · {r.owner_name} · {r.uom}</span><UnitTag row={r} className="ml-1.5" />
                  </Td></tr>
                  {r.days.map((d) => (
                    <Tr key={d.date}>
                      <Td className="whitespace-nowrap">{date(d.date)}</Td><Td align="right" className="tabular-nums">{qty(d.opening)}</Td>
                      <Td align="right" className="tabular-nums">{Number(d.qty_in) ? qty(d.qty_in) : ''}</Td><Td align="right" className="tabular-nums">{Number(d.qty_out) ? qty(d.qty_out) : ''}</Td>
                      <Td align="right" strong className="tabular-nums">{qty(d.closing)}</Td>
                    </Tr>
                  ))}
                  <tr><Tf>{r.days.length ? 'Period total' : 'No movement'}</Tf><Tf align="right" className="tabular-nums">{qty(r.opening)}</Tf><Tf align="right" className="tabular-nums">{qty(r.qty_in)}</Tf>
                    <Tf align="right" className="tabular-nums">{qty(r.qty_out)}</Tf><Tf align="right" className="tabular-nums">{qty(r.closing)}</Tf></tr>
                </Fragment>
              ))}
              {!report.isLoading && !rows.length && <EmptyRow colSpan={5} icon={RiCalendarLine}>No stock for these filters.</EmptyRow>}
            </tbody>
          </Table>
        </div>
        )}
      </Card>
    </div>
  )
}
