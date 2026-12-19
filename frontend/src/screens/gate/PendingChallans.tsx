import { ShareMenu } from '../../components/ShareMenu'
import { useQuery } from '@tanstack/react-query'
import { RiFileExcel2Line, RiTimeLine } from '@remixicon/react'
import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, qs } from '../../api/client'
import type { Item, Party, PendingChallanRow } from '../../api/types'
import { CardFigures, Cards } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { useIsPhone } from '../../platform/screen'
import { Button, Card, cn, EmptyRow, ErrorBanner, FilterBar, HintText, InlineField, PageHeader, Select, Table, Td, Tf, Th, TextInput, Tr } from '../../components/ui'
import { date, qty, today } from '../../format'

function exportCsv(rows: PendingChallanRow[]) {
  const cols: (keyof PendingChallanRow)[] = ['party_code', 'party_name', 'item_code', 'item_name', 'receipt_number', 'receipt_date', 'f57_no', 'f57_date', 'challan_no', 'challan_date', 'po_no', 'received_qty', 'dispatched_qty', 'rejected_qty', 'balance_qty', 'age_days']
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`
  const text = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `pending-challans-${today()}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

/** Party and item wise pending job work challans (legacy "F57 Pending Report"). */
export function PendingChallans() {
  const [params] = useSearchParams()
  // A pending report has no start date: an old challan that is still open is exactly what it is for, and the home
  // screen counts every open challan whatever its age.
  const [from, setFrom] = useState('')
  const [to, setTo] = useState(today())
  const [party, setParty] = useState<number | null>(params.get('party') ? Number(params.get('party')) : null)
  const [minAge, setMinAge] = useState(params.get('min_age') ?? '')
  const [item, setItem] = useState<number | null>(null)
  const [show, setShow] = useState('pending')
  const report = useQuery({
    queryKey: ['pending-challans', from, to, party, item, show],
    queryFn: () => api<PendingChallanRow[]>(`/gate/pending-challans/${qs({ from, to, party, item, show })}`),
  })
  const rows = useMemo(() => (report.data ?? []).filter((r) => !minAge || r.age_days >= Number(minAge)), [report.data, minAge])

  // Group by party, then item, with totals, like the old printed report.
  const groups = useMemo(() => {
    const byParty = new Map<string, { name: string; items: Map<string, PendingChallanRow[]> }>()
    for (const r of rows) {
      const p = byParty.get(r.party_code) ?? { name: r.party_name, items: new Map() }
      const key = `${r.item_code}\u0000${r.item_name}`
      p.items.set(key, [...(p.items.get(key) ?? []), r])
      byParty.set(r.party_code, p)
    }
    return [...byParty.entries()]
  }, [rows])
  const sum = (list: PendingChallanRow[], k: 'received_qty' | 'dispatched_qty' | 'rejected_qty' | 'balance_qty') => list.reduce((s, r) => s + Number(r[k]), 0)
  const isPhone = useIsPhone()
  const navigate = useNavigate()

  return (
    <div>
      <PageHeader title="Pending challan report (job work)" code="S3015" icon={RiTimeLine} description="Party and item wise balance of job work challans still to be returned.">
        <Button icon={RiFileExcel2Line} onClick={() => exportCsv(rows)} disabled={!rows.length}>Export CSV</Button>
        <ShareMenu onPrint={() => window.print()} disabled={!rows.length} />
      </PageHeader>
      <ErrorBanner error={report.error} />
      <Card flush>
        <FilterBar className="no-print">
          <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={setFrom} /></InlineField>
          <InlineField label="Up to"><TextInput type="date" className="w-40" value={to} onChange={setTo} /></InlineField>
          <div className="w-60 max-md:w-full">
            <Lookup<Party> endpoint="/masters/parties/" value={party} display={(p) => `${p.code} - ${p.name}`} onChange={(id) => setParty(id)} placeholder="All parties" aria-label="Party" />
          </div>
          <div className="w-60 max-md:w-full">
            <Lookup<Item> endpoint="/masters/items/" value={item} display={(i) => `${i.code} - ${i.name}`} onChange={(id) => setItem(id)} placeholder="All items" aria-label="Item" />
          </div>
          <Select aria-label="Show" className="w-36" value={show} onChange={setShow}
            options={[{ value: 'pending', label: 'Pending' }, { value: 'complete', label: 'Complete' }, { value: 'all', label: 'All' }]} />
          <InlineField label="Age at least"><TextInput type="number" className="w-24" value={minAge} onChange={setMinAge} suffix="days" aria-label="Minimum age in days" /></InlineField>
        </FilterBar>
        <div className="no-print border-b border-stroke-soft-200 px-5 py-3">
          <HintText>Dispatches on posted sales invoices to the same party for the same item are set against the oldest challan first. Under GST, material received for job work must go back within one year; challans older than 300 days are highlighted.</HintText>
        </div>
        <div className="p-2">
          {isPhone ? (
            <div className="flex flex-col gap-5 px-1">
              {groups.map(([code, p]) => {
                const all = [...p.items.values()].flat()
                return (
                  <section key={code}>
                    <h2 className="mb-2 flex items-baseline justify-between gap-3 px-1 text-label-md text-text-strong-950">
                      <span className="truncate">{p.name}</span><span className="shrink-0 tabular-nums">{qty(sum(all, 'balance_qty'))} left</span>
                    </h2>
                    <Cards items={all} getKey={(r) => `${r.receipt_id}-${r.item}`} onOpen={(r) => navigate(`/gate/receipts/${r.receipt_id}`)}
                      render={(r) => {
                        const overdue = r.age_days > 300 && Number(r.balance_qty) > 0
                        return (
                          <span className="flex min-w-0 flex-col gap-0.5 text-left">
                            <span className="flex items-baseline justify-between gap-3">
                              <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                              <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(r.balance_qty)} left</span>
                            </span>
                            <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name}</span>
                            <span className="text-paragraph-sm text-text-sub-600">{r.receipt_number} · F57 {r.f57_no || r.challan_no} · {date(r.f57_date || r.challan_date)}</span>
                            <CardFigures items={[
                              ['Received', qty(r.received_qty)], ['Sent back', qty(r.dispatched_qty)],
                              ['Age', <span key="v" className={overdue ? 'text-error-base' : ''}>{r.age_days} days</span>],
                            ]} />
                          </span>
                        )
                      }} />
                  </section>
                )
              })}
              {!report.isLoading && !rows.length && <p className="py-10 text-center text-paragraph-sm text-text-sub-600">Nothing pending for these filters.</p>}
            </div>
          ) : (
          <Table dense>
            <thead>
              <tr><Th>Entry no.</Th><Th>F57 no. & date</Th><Th>PO no.</Th><Th>Challan no. & date</Th><Th align="right">Rec. qty</Th><Th align="right">Desp. qty</Th><Th align="right">Rej./scrap</Th><Th align="right">Bal. qty</Th><Th align="right">Age (days)</Th></tr>
            </thead>
            {groups.map(([code, p]) => (
              <tbody key={code}>
                <tr>
                  <Td colSpan={9} className="bg-primary-alpha-10 text-paragraph-sm">
                    <span className="font-medium">Party {code}</span> <span className="text-text-sub-600">{p.name}</span>
                  </Td>
                </tr>
                {[...p.items.entries()].map(([key, list]) => (
                  <ItemGroup key={key} label={key.replace('\u0000', ' — ')} list={list} sum={sum} />
                ))}
                {(() => {
                  const all = [...p.items.values()].flat()
                  return (
                    <tr><Tf colSpan={4}>Party total</Tf>
                      <Tf align="right" className="tabular-nums">{qty(sum(all, 'received_qty'))}</Tf><Tf align="right" className="tabular-nums">{qty(sum(all, 'dispatched_qty'))}</Tf>
                      <Tf align="right" className="tabular-nums">{qty(sum(all, 'rejected_qty'))}</Tf><Tf align="right" className="tabular-nums">{qty(sum(all, 'balance_qty'))}</Tf><Tf /></tr>
                  )
                })()}
                <tr aria-hidden="true"><td colSpan={9} className="h-3 p-0" /></tr>
              </tbody>
            ))}
            {!report.isLoading && !rows.length && <tbody><EmptyRow colSpan={9} icon={RiTimeLine}>Nothing pending for these filters.</EmptyRow></tbody>}
          </Table>
          )}
        </div>
      </Card>
    </div>
  )
}

function ItemGroup({ label, list, sum }: { label: string; list: PendingChallanRow[]; sum: (l: PendingChallanRow[], k: 'received_qty' | 'dispatched_qty' | 'rejected_qty' | 'balance_qty') => number }) {
  return (
    <>
      <tr><Td colSpan={9} className="pt-3 text-label-xs uppercase tracking-wide text-text-sub-600">Item {label}</Td></tr>
      {list.map((r) => {
        const overdue = r.age_days > 300 && Number(r.balance_qty) > 0
        return (
          <Tr key={`${r.receipt_id}-${r.item}`}>
            <Td className="whitespace-nowrap"><Link to={`/gate/receipts/${r.receipt_id}`} className="font-medium">{r.receipt_number}</Link> <span className="text-paragraph-xs text-text-sub-600">{date(r.receipt_date)}</span></Td>
            <Td>{r.f57_no} <span className="text-paragraph-xs text-text-sub-600">{date(r.f57_date)}</span></Td>
            <Td>{r.po_no}</Td>
            <Td>{r.challan_no} <span className="text-paragraph-xs text-text-sub-600">{date(r.challan_date)}</span></Td>
            <Td align="right" className="tabular-nums">{qty(r.received_qty)}</Td>
            <Td align="right" className="tabular-nums">{qty(r.dispatched_qty)}</Td>
            <Td align="right" className="tabular-nums">{qty(r.rejected_qty)}</Td>
            <Td align="right" strong className="tabular-nums">{qty(r.balance_qty)}</Td>
            <Td align="right" className="tabular-nums">
              <span className={cn(overdue && 'rounded-md bg-error-lighter px-1.5 py-0.5 font-medium text-error-base')}>{r.age_days}</span>
            </Td>
          </Tr>
        )
      })}
      <tr><Td colSpan={4} className="border-t border-t-stroke-sub-300 font-medium text-text-sub-600">Item total</Td>
        <Td align="right" className="border-t border-t-stroke-sub-300 font-medium tabular-nums">{qty(sum(list, 'received_qty'))}</Td><Td align="right" className="border-t border-t-stroke-sub-300 font-medium tabular-nums">{qty(sum(list, 'dispatched_qty'))}</Td>
        <Td align="right" className="border-t border-t-stroke-sub-300 font-medium tabular-nums">{qty(sum(list, 'rejected_qty'))}</Td><Td align="right" className="border-t border-t-stroke-sub-300 font-medium tabular-nums">{qty(sum(list, 'balance_qty'))}</Td><Td className="border-t border-t-stroke-sub-300" /></tr>
    </>
  )
}
