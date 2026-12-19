import { ShareMenu } from '../../components/ShareMenu'
import { useMutation, useQuery } from '@tanstack/react-query'
import { RiArrowDownSLine, RiArrowRightSLine, RiFileExcel2Line, RiTimeLine } from '@remixicon/react'
import { Fragment, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, qs } from '../../api/client'
import type { Item, Party, PendingChallanRow, PendingChallanTotal } from '../../api/types'
import { CardFigures } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { useIsPhone } from '../../platform/screen'
import { Button, Card, cn, EmptyRow, ErrorBanner, FilterBar, HintText, InlineField, Loading, PageHeader, Select, Table, Td, Tf, Th, TextInput, Tr, useFilters } from '../../components/ui'
import { date, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'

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

type Qty = 'received_qty' | 'dispatched_qty' | 'rejected_qty' | 'balance_qty'
const QTYS: Qty[] = ['received_qty', 'dispatched_qty', 'rejected_qty', 'balance_qty']
const OVERDUE_DAYS = 300

/** Party and item wise pending job work challans (legacy "F57 Pending Report"). A year of challans is tens of thousands
 *  of lines, so the report opens on party and item totals and an item's challans load when it is opened. */
export function PendingChallans() {
  // A pending report has no start date: an old challan that is still open is exactly what it is for, and the home
  // screen counts every open challan whatever its age.
  // Party and item are lookups holding an id, kept as text in the address.
  const f = useFilters({ from: '', to: today(), party: '', min_age: '', item: '', show: 'pending' })
  const { from, to, party, min_age: minAge, item, show } = f.applied
  const filters = { from, to, party, item, show, min_age: minAge }
  const report = useQuery({
    queryKey: ['pending-challans', 'totals', from, to, party, item, show, minAge],
    queryFn: () => api<PendingChallanTotal[]>(`/gate/pending-challans/${qs({ ...filters, group: 'item' })}`, { allUnits: true }),
  })
  const totals = useMemo(() => report.data ?? [], [report.data])
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })

  // Party, then its items, like the old printed report.
  const groups = useMemo(() => {
    const byParty = new Map<string, { name: string; items: PendingChallanTotal[] }>()
    for (const t of totals) {
      const p = byParty.get(t.party_code) ?? { name: t.party_name, items: [] }
      p.items.push(t)
      byParty.set(t.party_code, p)
    }
    return [...byParty.entries()]
  }, [totals])
  const sum = (list: PendingChallanTotal[], k: Qty) => list.reduce((s, r) => s + Number(r[k]), 0)
  const challans = totals.reduce((s, t) => s + t.challans, 0)
  const isPhone = useIsPhone()

  // Export takes every line for the filters, fetched only when asked for.
  const exporter = useMutation({
    mutationFn: () => api<PendingChallanRow[]>(`/gate/pending-challans/${qs(filters)}`, { allUnits: true }),
    onSuccess: exportCsv,
  })

  return (
    <div>
      <PageHeader title="Pending challan report (job work)" code="S3015" icon={RiTimeLine} description="Party and item wise balance of job work challans still to be returned.">
        <Button icon={RiFileExcel2Line} onClick={() => exporter.mutate()} disabled={!totals.length || exporter.isPending}>{exporter.isPending ? 'Preparing…' : 'Export CSV'}</Button>
        <ShareMenu onPrint={() => window.print()} disabled={!totals.length} />
      </PageHeader>
      <ErrorBanner error={report.error ?? exporter.error} />
      <Card flush>
        <FilterBar className="no-print" onSearch={() => f.apply()} dirty={f.dirty}>
          <InlineField label="From"><TextInput type="date" className="w-40" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="Up to"><TextInput type="date" className="w-40" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <div className="w-60 max-md:w-full">
            <Lookup<Party> endpoint="/masters/parties/" value={Number(f.draft.party) || null} display={(p) => `${p.code} - ${p.name}`} onChange={(id) => f.set('party')(id ? String(id) : '')} placeholder="All parties" aria-label="Party" />
          </div>
          <div className="w-60 max-md:w-full">
            <Lookup<Item> endpoint="/masters/items/" value={Number(f.draft.item) || null} display={(i) => `${i.code} - ${i.name}`} onChange={(id) => f.set('item')(id ? String(id) : '')} placeholder="All items" aria-label="Item" />
          </div>
          <Select aria-label="Show" className="w-36" value={f.draft.show} onChange={f.set('show')}
            options={[{ value: 'pending', label: 'Pending' }, { value: 'complete', label: 'Complete' }, { value: 'all', label: 'All' }]} />
          <InlineField label="Age at least"><TextInput type="number" className="w-24" value={f.draft.min_age} onChange={f.set('min_age')} suffix="days" aria-label="Minimum age in days" /></InlineField>
        </FilterBar>
        <div className="no-print flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stroke-soft-200 px-5 py-3">
          {!report.isLoading && totals.length > 0 && (
            <span className="text-label-sm text-text-strong-950">{groups.length} parties · {totals.length} items · {challans.toLocaleString('en-IN')} challans</span>
          )}
          <HintText>Open an item to see its challans. Dispatches on posted sales invoices to the same party for the same item are set against the oldest challan first. Under GST, material received for job work must go back within one year; challans older than {OVERDUE_DAYS} days are highlighted.</HintText>
        </div>
        <div className="p-2">
          {isPhone ? (
            // Phones: each party with its items as cards; tap an item to see its challans.
            <div className="flex flex-col gap-5 px-1">
              {groups.map(([code, p]) => (
                <section key={code}>
                  <h2 className="mb-2 flex items-baseline justify-between gap-3 px-1 text-label-md text-text-strong-950">
                    <span className="truncate">{p.name}</span><span className="shrink-0 tabular-nums">{qty(sum(p.items, 'balance_qty'))} left</span>
                  </h2>
                  <div className="flex flex-col gap-2">
                    {p.items.map((t) => {
                      const key = `${t.party}-${t.item}`
                      return <PhoneItem key={key} total={t} open={open.has(key)} onToggle={() => toggle(key)} filters={filters} />
                    })}
                  </div>
                </section>
              ))}
              {report.isLoading && <Loading />}
              {!report.isLoading && !totals.length && <p className="py-10 text-center text-paragraph-sm text-text-sub-600">Nothing pending for these filters.</p>}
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
                {p.items.map((t) => {
                  const key = `${t.party}-${t.item}`
                  return (
                    <Fragment key={key}>
                      <ItemRow total={t} open={open.has(key)} onToggle={() => toggle(key)} />
                      {open.has(key) && <ItemLines total={t} filters={filters} />}
                    </Fragment>
                  )
                })}
                <tr><Tf colSpan={4}>Party total</Tf>
                  {QTYS.map((k) => <Tf key={k} align="right" className="tabular-nums">{qty(sum(p.items, k))}</Tf>)}<Tf /></tr>
                <tr aria-hidden="true"><td colSpan={9} className="h-3 p-0" /></tr>
              </tbody>
            ))}
            {report.isLoading && <tbody><tr><td colSpan={9}><Loading /></td></tr></tbody>}
            {!report.isLoading && !totals.length && <tbody><EmptyRow colSpan={9} icon={RiTimeLine}>Nothing pending for these filters.</EmptyRow></tbody>}
          </Table>
          )}
        </div>
      </Card>
    </div>
  )
}

/** Phones: one item of a party as a card; tap it to show or hide its challans as cards below. */
function PhoneItem({ total: t, open, onToggle, filters }: { total: PendingChallanTotal; open: boolean; onToggle: () => void; filters: Record<string, string> }) {
  const Icon = open ? RiArrowDownSLine : RiArrowRightSLine
  const overdue = t.oldest_age_days > OVERDUE_DAYS && Number(t.balance_qty) > 0
  const navigate = useNavigate()
  const lines = useQuery({
    queryKey: ['pending-challans', 'lines', t.party, t.item, filters],
    queryFn: () => api<PendingChallanRow[]>(`/gate/pending-challans/${qs({ ...filters, party: String(t.party), item: String(t.item) })}`, { allUnits: true }),
    enabled: open,
  })
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={onToggle} className="list-card w-full text-left">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1 truncate text-label-md text-text-strong-950"><Icon className="size-4 shrink-0 text-text-sub-600" aria-hidden />{t.item_code}</span>
            <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(t.balance_qty)} left</span>
          </span>
          <span className="truncate text-paragraph-sm text-text-sub-600">{t.item_name} · {t.challans.toLocaleString('en-IN')} challan{t.challans === 1 ? '' : 's'}</span>
          <CardFigures items={[
            ['Received', qty(t.received_qty)], ['Sent back', qty(t.dispatched_qty)],
            ['Oldest', <span key="v" className={overdue ? 'text-error-base' : ''}>{t.oldest_age_days} days</span>],
          ]} />
        </span>
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-2 pl-4">
          {lines.isLoading && <Loading />}
          <ErrorBanner error={lines.error} />
          {(lines.data ?? []).map((r) => {
            const late = r.age_days > OVERDUE_DAYS && Number(r.balance_qty) > 0
            return (
              <button key={`${r.receipt_id}-${r.item}`} type="button" className="list-card w-full text-left" onClick={() => navigate(`/gate/receipts/${r.receipt_id}`)}>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{r.receipt_number}<UnitTag row={r} className="ml-1.5" /></span>
                    <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{qty(r.balance_qty)} left</span>
                  </span>
                  <span className="text-paragraph-sm text-text-sub-600">F57 {r.f57_no || r.challan_no} · {date(r.f57_date || r.challan_date)}{r.po_no ? ` · PO ${r.po_no}` : ''}</span>
                  <CardFigures items={[
                    ['Received', qty(r.received_qty)], ['Sent back', qty(r.dispatched_qty)],
                    ['Age', <span key="v" className={late ? 'text-error-base' : ''}>{r.age_days} days</span>],
                  ]} />
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** One item of a party with its totals; click to show or hide its challans. */
function ItemRow({ total: t, open, onToggle }: { total: PendingChallanTotal; open: boolean; onToggle: () => void }) {
  const Icon = open ? RiArrowDownSLine : RiArrowRightSLine
  const overdue = t.oldest_age_days > OVERDUE_DAYS && Number(t.balance_qty) > 0
  return (
    <Tr className="cursor-pointer" onClick={onToggle}>
      <Td colSpan={4}>
        <button type="button" aria-expanded={open} className="flex items-center gap-1.5 text-left" onClick={(e) => { e.stopPropagation(); onToggle() }}>
          <Icon className="size-4 shrink-0 text-text-sub-600" aria-hidden />
          <span className="font-medium">{t.item_code}</span>
          <span className="text-text-sub-600">{t.item_name}</span>
          <span className="text-paragraph-xs text-text-soft-400">· {t.challans.toLocaleString('en-IN')} challan{t.challans === 1 ? '' : 's'}</span>
        </button>
      </Td>
      {QTYS.map((k) => <Td key={k} align="right" strong={k === 'balance_qty'} className="tabular-nums">{qty(t[k])}</Td>)}
      <Td align="right" className="tabular-nums">
        <span title="Oldest challan" className={cn(overdue && 'rounded-md bg-error-lighter px-1.5 py-0.5 font-medium text-error-base')}>{t.oldest_age_days}</span>
      </Td>
    </Tr>
  )
}

/** The challans of one party and item, loaded when the item is opened. */
function ItemLines({ total: t, filters }: { total: PendingChallanTotal; filters: Record<string, string> }) {
  const lines = useQuery({
    queryKey: ['pending-challans', 'lines', t.party, t.item, filters],
    queryFn: () => api<PendingChallanRow[]>(`/gate/pending-challans/${qs({ ...filters, party: String(t.party), item: String(t.item) })}`, { allUnits: true }),
  })
  if (lines.isLoading) return <tr><td colSpan={9}><Loading /></td></tr>
  if (lines.error) return <tr><td colSpan={9}><ErrorBanner error={lines.error} /></td></tr>
  return (
    <>
      {(lines.data ?? []).map((r) => {
        const overdue = r.age_days > OVERDUE_DAYS && Number(r.balance_qty) > 0
        return (
          <Tr key={`${r.receipt_id}-${r.item}`}>
            <Td className="whitespace-nowrap pl-8"><Link to={`/gate/receipts/${r.receipt_id}`} className="font-medium">{r.receipt_number}</Link><UnitTag row={r} className="ml-1.5" /> <span className="text-paragraph-xs text-text-sub-600">{date(r.receipt_date)}</span></Td>
            <Td>{r.f57_no} <span className="text-paragraph-xs text-text-sub-600">{date(r.f57_date)}</span></Td>
            <Td>{r.po_no}</Td>
            <Td>{r.challan_no} <span className="text-paragraph-xs text-text-sub-600">{date(r.challan_date)}</span></Td>
            {QTYS.map((k) => <Td key={k} align="right" strong={k === 'balance_qty'} className="tabular-nums">{qty(r[k])}</Td>)}
            <Td align="right" className="tabular-nums">
              <span className={cn(overdue && 'rounded-md bg-error-lighter px-1.5 py-0.5 font-medium text-error-base')}>{r.age_days}</span>
            </Td>
          </Tr>
        )
      })}
    </>
  )
}
