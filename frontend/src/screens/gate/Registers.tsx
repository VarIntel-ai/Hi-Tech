import { ShareMenu } from '../../components/ShareMenu'
import { useQuery } from '@tanstack/react-query'
import { RiArchiveStackLine, RiBookOpenLine, RiCalendarLine, RiFileExcel2Line } from '@remixicon/react'
import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { api, qs } from '../../api/client'
import type { Item, Location, Party } from '../../api/types'
import { Lookup } from '../../components/Lookup'
import { Button, Card, EmptyRow, ErrorBanner, FilterBar, HintText, InlineField, PageHeader, Select, Table, Td, Tf, Th, TextInput, Tr, useFilters } from '../../components/ui'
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
        <div className="w-60">
          <Lookup<Party> endpoint="/masters/parties/" value={Number(party) || null} display={(p) => `${p.code} - ${p.name}`} onChange={(id) => setParty(id ? String(id) : '')} placeholder="All parties" aria-label="Party" />
        </div>
      )}
      <div className="w-60">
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
  return (
    <div>
      <PageHeader title="Daily stock register" code="S3018" icon={RiCalendarLine} description="Opening, receipts, issues and closing of every item, store by store, for each day it moved.">
        <Button icon={RiFileExcel2Line} disabled={!rows.length} onClick={() => csv('daily-stock',
          ['Item', 'Item name', 'Unit', 'Store', 'Owner', 'Date', 'Opening', 'In', 'Out', 'Closing'],
          rows.flatMap((r) => r.days.length ? r.days.map((d) => [r.item_code, r.item_name, r.uom, r.location_code, r.owner_name, d.date, d.opening, d.qty_in, d.qty_out, d.closing])
            : [[r.item_code, r.item_name, r.uom, r.location_code, r.owner_name, '', r.opening, '0', '0', r.closing]]))}>Export CSV</Button>
        <ShareMenu onPrint={() => window.print()} disabled={!rows.length} />
      </PageHeader>
      <ErrorBanner error={report.error} />
      <Card flush>
        <Filters from={f.draft.from} to={f.draft.to} setFrom={f.set('from')} setTo={f.set('to')} item={f.draft.item} setItem={f.set('item')}
          onSearch={() => f.apply()} dirty={f.dirty}>
          <div className="w-48">
            <Lookup<Location> endpoint="/masters/locations/" value={Number(f.draft.location) || null} display={(l) => `${l.code} - ${l.name}`} onChange={(id) => f.set('location')(id ? String(id) : '')} placeholder="All stores" aria-label="Store" />
          </div>
        </Filters>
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
      </Card>
    </div>
  )
}
