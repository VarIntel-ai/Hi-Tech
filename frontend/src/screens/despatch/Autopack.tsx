import { RiCalendarCloseLine, RiCheckboxMultipleLine, RiHistoryLine, RiMagicLine } from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, qs } from '../../api/client'
import type { BillableLine, Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, Cards } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { useIsPhone } from '../../platform/screen'
import {
  Button, Card, Checkbox, EmptyRow, ErrorBanner, FilterBar, InlineField, Notice, PageHeader, Table, Td, TextInput, Tf, Th, Tr, useFilters,
} from '../../components/ui'
import { date, dateTime, money, qty, today } from '../../format'
import { useSeries } from '../purchase/common'
import { UnitTag } from '../../components/UnitTag'
import { SeriesSelect, useDocSeries } from '../../series'

function useBillable(partyId: number | null, enabled = true) {
  return useQuery({
    queryKey: ['/despatch/billable', partyId],
    queryFn: () => api<BillableLine[]>(`/despatch/billable/${qs({ party: partyId })}`, { oneUnit: true }),
    enabled,
  })
}

function LineTable({ rows, picked, toggle, toggleAll, showParty }: {
  rows: BillableLine[]; picked: Set<number>; toggle: (id: number) => void; toggleAll: (on: boolean) => void; showParty?: boolean
}) {
  const sel = rows.filter((r) => picked.has(r.id))
  if (useIsPhone()) return <LineCards rows={rows} picked={picked} toggle={toggle} toggleAll={toggleAll} showParty={showParty} />
  return (
    <Table dense>
      <thead><tr>
        <Th className="w-10"><Checkbox label="" checked={rows.length > 0 && sel.length === rows.length} onChange={toggleAll} /></Th>
        <Th>Packing list</Th>{showParty && <Th>Customer</Th>}<Th>From</Th><Th>Order / DI</Th><Th className="min-w-[200px]">Item</Th>
        <Th align="right">Qty</Th><Th align="right">Packets</Th><Th align="right">Rate</Th><Th align="right">Value</Th><Th align="right">Age (days)</Th>
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <Tr key={r.id} selected={picked.has(r.id)} onClick={() => toggle(r.id)}>
            <Td onClick={(e) => e.stopPropagation()}><Checkbox label="" checked={picked.has(r.id)} onChange={() => toggle(r.id)} /></Td>
            <Td className="whitespace-nowrap"><span className="font-medium">{r.packing_number}</span><UnitTag row={r} className="ml-1.5" /><div className="text-paragraph-xs text-text-sub-600">{date(r.packing_date)}</div></Td>
            {showParty && <Td>{r.party_name}</Td>}
            <Td muted>{r.location_code}</Td>
            <Td className="whitespace-nowrap">{r.order_number}{r.di_no && <div className="text-paragraph-xs text-text-sub-600">DI {r.di_no}</div>}</Td>
            <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
            <Td align="right" strong className="tabular-nums">{qty(r.qty)} <span className="text-paragraph-xs font-normal text-text-sub-600">{r.uom}</span></Td>
            <Td align="right" className="tabular-nums">{r.packets}</Td>
            <Td align="right" className="tabular-nums">{money(r.rate)}{Number(r.discount_pct) ? <div className="text-paragraph-xs text-text-sub-600">− {Number(r.discount_pct)}%</div> : null}</Td>
            <Td align="right" className="tabular-nums">{money(r.value)}</Td>
            <Td align="right" className={r.age_days > 7 ? 'font-medium text-warning-base' : ''}>{r.age_days}</Td>
          </Tr>
        ))}
      </tbody>
      {sel.length > 0 && (
        <tfoot><tr>
          <Tf colSpan={showParty ? 6 : 5} align="right" className="font-normal text-text-sub-600">{sel.length} line(s) ticked</Tf>
          <Tf align="right" className="tabular-nums">{qty(sel.reduce((s, r) => s + Number(r.qty), 0))}</Tf>
          <Tf align="right" className="tabular-nums">{sel.reduce((s, r) => s + r.packets, 0)}</Tf>
          <Tf />
          <Tf align="right" className="tabular-nums">{money(sel.reduce((s, r) => s + Number(r.value), 0))}</Tf>
          <Tf />
        </tr></tfoot>
      )}
    </Table>
  )
}

/** The same lines on a phone: one card each, a tap ticks it; the ticked total sits under the list. */
function LineCards({ rows, picked, toggle, toggleAll, showParty }: {
  rows: BillableLine[]; picked: Set<number>; toggle: (id: number) => void; toggleAll: (on: boolean) => void; showParty?: boolean
}) {
  if (!rows.length) return null
  const sel = rows.filter((r) => picked.has(r.id))
  const all = sel.length === rows.length
  return (
    <div>
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-paragraph-sm text-text-sub-600">{sel.length ? `${sel.length} of ${rows.length} ticked` : `${rows.length} line${rows.length === 1 ? '' : 's'}, tap to tick`}</span>
        <Button tone="ghost" onClick={() => toggleAll(!all)}>{all ? 'Untick all' : 'Tick all'}</Button>
      </div>
      <Cards items={rows} getKey={(r) => r.id} picked={(r) => picked.has(r.id)} onOpen={(r) => toggle(r.id)}
        render={(r) => (
          <span className="flex min-w-0 flex-col gap-0.5 text-left">
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
              <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(r.value)}</span>
            </span>
            <span className="truncate text-paragraph-sm text-text-sub-600">{showParty ? r.party_name : r.item_name}</span>
            <span className="text-paragraph-sm text-text-sub-600">{r.packing_number} · {date(r.packing_date)} · {r.location_code}</span>
            <CardFigures items={[
              ['Qty', `${qty(r.qty)} ${r.uom}`], ['Packets', r.packets],
              ['Age', <span key="v" className={r.age_days > 7 ? 'text-warning-base' : ''}>{r.age_days} day{r.age_days === 1 ? '' : 's'}</span>],
            ]} />
          </span>
        )} />
      {sel.length > 0 && (
        <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950">
          <span>{qty(sel.reduce((s, r) => s + Number(r.qty), 0))} pcs · {sel.reduce((s, r) => s + r.packets, 0)} packets</span>
          <span className="tabular-nums">₹{money(sel.reduce((s, r) => s + Number(r.value), 0))}</span>
        </p>
      )}
    </div>
  )
}

function usePicked(rows: BillableLine[]) {
  const [picked, setPicked] = useState<Set<number>>(new Set())
  useEffect(() => { setPicked((p) => new Set([...p].filter((id) => rows.some((r) => r.id === id)))) }, [rows])
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleAll = (on: boolean) => setPicked(on ? new Set(rows.map((r) => r.id)) : new Set())
  return { picked, toggle, toggleAll, clear: () => setPicked(new Set()) }
}

/** Legacy Autopack (S5045): one GST invoice for one customer from whole packing list lines. */
export function Autopack() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  // The customer is the list's filter (applied with Search); the invoice date and series are inputs to making the invoice, so they stay immediate.
  const f = useFilters({ party: '' })
  const partyId = Number(f.applied.party) || null
  const [when, setWhen] = useState(today())
  const [seriesId, setSeriesId] = useState<number | ''>('')
  const series = useSeries('SI')
  const billable = useBillable(partyId, Boolean(partyId))
  const rows = useMemo(() => billable.data ?? [], [billable.data])
  const { picked, toggle, toggleAll } = usePicked(rows)
  const seriesList = useDocSeries(series.data, when, seriesId || null, true, setSeriesId)
  // A customer with open 57F4 challans is billed as job work: pick the job work series (BJ) for them, the default for others.
  const openChallans = useQuery({
    queryKey: ['/gate/pending-challans', 'party', partyId],
    queryFn: () => api<unknown[]>(`/gate/pending-challans/?party=${partyId}`),
    enabled: Boolean(partyId),
  })
  useEffect(() => {
    if (!openChallans.data || !seriesList.length) return
    const bj = seriesList.find((s) => s.code === 'BJ')
    const normal = seriesList.find((s) => s.is_default) ?? seriesList.find((s) => s.code !== 'BJ')
    const pick = (openChallans.data.length > 0 ? bj : normal) ?? normal
    if (pick) setSeriesId(pick.id)
  }, [openChallans.data, seriesList])
  const isPhone = useIsPhone()
  const locations = new Set(rows.filter((r) => picked.has(r.id)).map((r) => r.location))
  const make = useMutation({
    mutationFn: () => api<{ invoice: number; grand_total: string }>('/despatch/autopack/', {
      method: 'POST', json: { party: partyId, series: seriesId, date: when, lines: [...picked] },
    }),
    onSuccess: (res) => {
      for (const k of ['/despatch/billable', '/despatch/packing-lists', '/sales/invoices']) void queryClient.invalidateQueries({ queryKey: [k] })
      navigate(`/sales/invoices/${res.invoice}`)
    },
  })
  return (
    <div>
      <PageHeader title="Autopack: invoice from packing lists" code="S5045" icon={RiMagicLine}
        description="Tick the packed lines to bill. A draft GST invoice is made with the order rates; check it, then post it as usual. Packing lists are billed whole.">
        {can('sales.add_salesinvoice') && (
          <Button tone="primary" icon={RiMagicLine} disabled={!picked.size || !seriesId || locations.size > 1 || make.isPending} onClick={() => make.mutate()}>
            {make.isPending ? 'Making invoice…' : `Make invoice${picked.size ? ` (${picked.size})` : ''}`}
          </Button>
        )}
      </PageHeader>
      <ErrorBanner error={make.error ?? billable.error} />
      {locations.size > 1 && <Notice tone="warning">The ticked lines are packed at different locations. One invoice can despatch from one location only.</Notice>}
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <div className="w-80 max-md:w-full"><Lookup<Party> endpoint="/masters/parties/" value={Number(f.draft.party) || null} display={(x) => `${x.code} - ${x.name}`} onChange={(pid) => f.set('party')(pid ? String(pid) : '')} aria-label="Customer" placeholder="Pick the customer" /></div>
          <InlineField label="Invoice date"><TextInput type="date" className="w-40" value={when} onChange={setWhen} /></InlineField>
          <SeriesSelect aria-label="Invoice series" className="w-72 max-md:w-full" list={seriesList} value={seriesId || null} onChange={setSeriesId} />
        </FilterBar>
        <div className="p-2">
          {partyId ? (
            <>
              <LineTable rows={rows} picked={picked} toggle={toggle} toggleAll={toggleAll} />
              {!billable.isLoading && rows.length === 0 && <EmptyState>Nothing to bill: every packing list of this customer is already invoiced.</EmptyState>}
            </>
          ) : <EmptyState>Pick the customer to see their packing lists waiting for an invoice.</EmptyState>}
        </div>
      </Card>
      {/* On a phone the button also waits at the bottom, under the thumb, once something is ticked. */}
      {isPhone && picked.size > 0 && can('sales.add_salesinvoice') && (
        <div className="sticky bottom-0 z-10 mt-4 rounded-2xl bg-bg-white-0/90 p-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 backdrop-blur">
          <Button tone="primary" icon={RiMagicLine} className="w-full" disabled={!seriesId || locations.size > 1 || make.isPending} onClick={() => make.mutate()}>
            {make.isPending ? 'Making invoice…' : `Make invoice from ${picked.size} line${picked.size === 1 ? '' : 's'}`}
          </Button>
        </div>
      )}
    </div>
  )
}

function EmptyState({ children }: { children: React.ReactNode }) {
  const isPhone = useIsPhone()
  if (isPhone) return <p className="px-4 py-10 text-center text-paragraph-sm text-text-sub-600">{children}</p>
  return <Table><tbody><EmptyRow colSpan={1} icon={RiCheckboxMultipleLine}>{children}</EmptyRow></tbody></Table>
}

/** Legacy S5054 Packing List Expire: unbilled lines that will not be despatched release the order and stock. */
export function PackingExpire() {
  const queryClient = useQueryClient()
  const { can } = useSession()
  const f = useFilters({ party: '' })
  const partyId = Number(f.applied.party) || null
  const [done, setDone] = useState('')
  const billable = useBillable(partyId)
  const rows = useMemo(() => billable.data ?? [], [billable.data])
  const { picked, toggle, toggleAll, clear } = usePicked(rows)
  const isPhone = useIsPhone()
  const history = useQuery({
    queryKey: ['/despatch/expired', partyId],
    queryFn: () => api<{ id: number; packing_number: string; packing_date: string; party_name: string; item_code: string; item_name: string; qty: string; expired_at: string; expired_by: string }[]>(`/despatch/expired/${qs({ party: partyId })}`, { allUnits: true }),
  })
  const expire = useMutation({
    mutationFn: () => api<{ expired: number }>('/despatch/expire/', { method: 'POST', json: { lines: [...picked] } }),
    onSuccess: (res) => {
      clear()
      setDone(`${res.expired} line(s) expired. Their quantity is free on the order and in stock again.`)
      for (const k of ['/despatch/billable', '/despatch/expired', '/despatch/packing-lists']) void queryClient.invalidateQueries({ queryKey: [k] })
    },
  })
  return (
    <div>
      <PageHeader title="Packing list expire" code="S5054" icon={RiCalendarCloseLine}
        description="Packed goods that will not be invoiced (customer postponed, plan changed). Expired lines leave Autopack and free the order balance and stock. This cannot be undone.">
        {can('despatch.expire_packingline') && (
          <Button tone="danger" icon={RiCalendarCloseLine} disabled={!picked.size || expire.isPending} onClick={() => expire.mutate()}>
            Expire {picked.size ? `${picked.size} line(s)` : ''}
          </Button>
        )}
      </PageHeader>
      <ErrorBanner error={expire.error ?? billable.error} />
      {done && <Notice tone="success">{done}</Notice>}
      <div className="flex flex-col gap-6">
        <Card flush>
          <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
            <div className="w-80 max-md:w-full"><Lookup<Party> endpoint="/masters/parties/" value={Number(f.draft.party) || null} display={(x) => `${x.code} - ${x.name}`} onChange={(pid) => f.set('party')(pid ? String(pid) : '')} aria-label="Customer" placeholder="All customers" /></div>
          </FilterBar>
          <div className="p-2">
            <LineTable rows={rows} picked={picked} toggle={toggle} toggleAll={toggleAll} showParty />
            {!billable.isLoading && rows.length === 0 && <EmptyState>No unbilled packing lines.</EmptyState>}
          </div>
        </Card>
        <Card title="Expired earlier" icon={RiHistoryLine} bodyClassName="p-3">
          {isPhone ? (
            <Cards items={history.data ?? []} getKey={(h) => h.id} empty="Nothing expired yet."
              render={(h) => (
                <span className="flex min-w-0 flex-col gap-0.5 text-left">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{h.item_code}</span>
                    <span className="shrink-0 text-label-md tabular-nums">{qty(h.qty)}</span>
                  </span>
                  <span className="truncate text-paragraph-sm text-text-sub-600">{h.party_name} · {h.packing_number}</span>
                  <span className="text-paragraph-sm text-text-sub-600">{dateTime(h.expired_at)} · {h.expired_by}</span>
                </span>
              )} />
          ) : (
          <Table dense>
            <thead><tr><Th>Packing list</Th><Th>Customer</Th><Th>Item</Th><Th align="right">Qty</Th><Th>Expired</Th></tr></thead>
            <tbody>
              {(history.data ?? []).map((h) => (
                <Tr key={h.id}>
                  <Td>{h.packing_number}<UnitTag row={h} className="ml-1.5" /> <span className="text-paragraph-xs text-text-sub-600">{date(h.packing_date)}</span></Td>
                  <Td>{h.party_name}</Td>
                  <Td><span className="font-medium">{h.item_code}</span> <span className="text-text-sub-600">{h.item_name}</span></Td>
                  <Td align="right" className="tabular-nums">{qty(h.qty)}</Td>
                  <Td muted>{dateTime(h.expired_at)} · {h.expired_by}</Td>
                </Tr>
              ))}
              {!history.isLoading && !history.data?.length && <EmptyRow colSpan={5} icon={RiHistoryLine}>Nothing expired yet.</EmptyRow>}
            </tbody>
          </Table>
          )}
        </Card>
      </div>
      {isPhone && picked.size > 0 && can('despatch.expire_packingline') && (
        <div className="sticky bottom-0 z-10 mt-4 rounded-2xl bg-bg-white-0/90 p-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 backdrop-blur">
          <Button tone="danger" icon={RiCalendarCloseLine} className="w-full" disabled={expire.isPending} onClick={() => expire.mutate()}>
            Expire {picked.size} line{picked.size === 1 ? '' : 's'}
          </Button>
        </div>
      )}
    </div>
  )
}
