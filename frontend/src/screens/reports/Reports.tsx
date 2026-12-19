import { useQuery } from '@tanstack/react-query'
import {
  RiBarChartBoxLine, RiDownload2Line, RiFileExcel2Line, RiFileList3Line, RiGovernmentLine, RiMoneyRupeeCircleLine, RiPercentLine,
  RiReceiptLine, RiSearchLine, RiWallet3Line,
} from '@remixicon/react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CardFigures, Cards } from '../../components/CardList'
import { useIsPhone } from '../../platform/screen'
import { api, downloadJson, qs } from '../../api/client'
import { useSession } from '../../auth/session'
import {
  Button, Card, cn, EmptyRow, ErrorBanner, FilterBar, HintText, InlineField, Loading, PageHeader, Select, StatCard, Table, Td, TextInput, Tf, Th, Tr, useFilters,
} from '../../components/ui'
import { date, firstOfMonth, money, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'

function toCsv(rows: Record<string, unknown>[], filename: string) {
  if (!rows.length) return
  const keys = Object.keys(rows[0])
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`
  const text = [keys.join(','), ...rows.map((r) => keys.map((k) => esc(r[k])).join(','))].join('\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

interface RegisterRow {
  id: number
  kind: 'invoice' | 'note'
  type: string
  number: string
  date: string
  party: string
  gstin: string
  invoice_type: string
  taxable_value: string
  cgst_amount: string
  sgst_amount: string
  igst_amount: string
  cess_amount: string
  grand_total: string
}

export function SalesRegister() {
  const f = useFilters({ from: firstOfMonth(), to: today() })
  const { from, to } = f.applied
  const report = useQuery({
    queryKey: ['sales-register', from, to],
    queryFn: () => api<{ rows: RegisterRow[]; totals: Record<string, string> }>(`/sales/sales-register/${qs({ from, to })}`, { allUnits: true }),
  })
  const rows = report.data?.rows ?? []
  const isPhone = useIsPhone()
  const navigate = useNavigate()
  return (
    <div>
      <PageHeader title="Sales register" code="S7065" icon={RiFileList3Line} description="Posted invoices and credit/debit notes for the period.">
        {!isPhone && <Button icon={RiFileExcel2Line} onClick={() => toCsv(rows as unknown as Record<string, unknown>[], `sales-register-${from}-${to}.csv`)} disabled={!rows.length}>Export CSV</Button>}
      </PageHeader>
      <ErrorBanner error={report.error} />
      {isPhone ? (
        <>
          <div className="mb-3 grid grid-cols-2 gap-2">
            <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={(v) => f.apply({ from: v })} /></InlineField>
            <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={(v) => f.apply({ to: v })} /></InlineField>
          </div>
          {report.isLoading ? <Loading /> : (
            <Cards items={rows} getKey={(r) => `${r.kind}${r.id}`} empty="No posted documents in this period."
              onOpen={(r) => navigate(`/sales/${r.kind === 'invoice' ? 'invoices' : 'notes'}/${r.id}`)}
              render={(r) => (
                <span className="flex min-w-0 flex-col gap-1 text-left">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-label-md text-text-strong-950">{r.number}</span>
                    <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(r.grand_total)}</span>
                  </span>
                  <span className="truncate text-paragraph-sm text-text-sub-600">{r.party} · {date(r.date)}{r.kind === 'note' ? ` · ${r.type}` : ''}</span>
                  <CardFigures items={[['Taxable', money(r.taxable_value)], Number(r.igst_amount) ? ['IGST', money(r.igst_amount)] : ['CGST + SGST', money(Number(r.cgst_amount) + Number(r.sgst_amount))], ['GSTIN', <span key="g" className="font-mono text-paragraph-xs">{r.gstin || 'URP'}</span>]]} />
                </span>
              )} />
          )}
          {report.data && rows.length > 0 && (
            <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950"><span className="text-text-sub-600">Total (credit notes deducted)</span><span className="tabular-nums">₹{money(report.data.totals.grand_total)}</span></p>
          )}
        </>
      ) : (
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <InlineField label="From"><TextInput type="date" className="w-40" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-40" value={f.draft.to} onChange={f.set('to')} /></InlineField>
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead>
              <tr>
                <Th>Date</Th><Th>Type</Th><Th>Number</Th><Th>Party</Th><Th>GSTIN</Th>
                <Th align="right">Taxable</Th><Th align="right">CGST</Th><Th align="right">SGST</Th><Th align="right">IGST</Th><Th align="right">Total</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={`${r.kind}${r.id}`}>
                  <Td className="whitespace-nowrap" muted>{date(r.date)}</Td>
                  <Td>{r.type}</Td>
                  <Td strong className="whitespace-nowrap">
                    <Link className="text-primary-base no-underline hover:underline" to={`/sales/${r.kind === 'invoice' ? 'invoices' : 'notes'}/${r.id}`}>{r.number}</Link><UnitTag row={r} className="ml-1.5" />
                  </Td>
                  <Td>{r.party}</Td>
                  <Td muted className="font-mono text-paragraph-xs">{r.gstin}</Td>
                  <Td align="right" className="tabular-nums">{money(r.taxable_value)}</Td>
                  <Td align="right" className="tabular-nums">{money(r.cgst_amount)}</Td>
                  <Td align="right" className="tabular-nums">{money(r.sgst_amount)}</Td>
                  <Td align="right" className="tabular-nums">{money(r.igst_amount)}</Td>
                  <Td align="right" strong className="tabular-nums">{money(r.grand_total)}</Td>
                </Tr>
              ))}
              {!report.isLoading && !rows.length && <EmptyRow colSpan={10} icon={RiFileList3Line}>No posted documents in this period.</EmptyRow>}
            </tbody>
            {report.data && rows.length > 0 && (
              <tfoot>
                <tr>
                  <Tf colSpan={5} align="right">Total (credit notes deducted)</Tf>
                  {['taxable_value', 'cgst_amount', 'sgst_amount', 'igst_amount', 'grand_total'].map((k) => (
                    <Tf key={k} align="right" className="tabular-nums">{money(report.data.totals[k])}</Tf>
                  ))}
                </tr>
              </tfoot>
            )}
          </Table>
        </div>
      </Card>
      )}
    </div>
  )
}

interface AgeingRow {
  party: number
  party_name: string
  not_due: string
  '0_30': string
  '31_60': string
  '61_90': string
  over_90: string
  total: string
}

export function Outstanding() {
  const f = useFilters({ as_on: today(), side: 'R' })
  const asOn = f.applied.as_on
  const side: 'R' | 'P' = f.applied.side === 'P' ? 'P' : 'R'
  const ageing = useQuery({ queryKey: ['ageing', asOn, side], queryFn: () => api<AgeingRow[]>(`/accounts/outstanding/ageing/${qs({ as_on: asOn, side })}`, { allUnits: true }) })
  const rows = ageing.data ?? []
  const isPhone = useIsPhone()
  const sum = (k: keyof AgeingRow) => rows.reduce((s, r) => s + Number(r[k]), 0)
  const cols: [keyof AgeingRow, string][] = [['not_due', 'Not due'], ['0_30', '1–30 days'], ['31_60', '31–60'], ['61_90', '61–90'], ['over_90', 'Over 90'], ['total', 'Total']]
  return (
    <div>
      <PageHeader
        title={side === 'R' ? 'Outstanding receivables & ageing' : 'Outstanding payables & ageing'}
        code="S7046"
        icon={RiWallet3Line}
        description={side === 'R'
          ? "Money customers owe us. Days overdue are counted from each bill's due date (invoice date + party credit days). Credit notes reduce the balance."
          : "Money we owe suppliers from posted purchase bills. Days overdue are counted from each bill's due date (bill date + supplier credit days)."}
      >
        {!isPhone && <Button icon={RiFileExcel2Line} onClick={() => toCsv(rows as unknown as Record<string, unknown>[], `${side === 'R' ? 'receivables' : 'payables'}-${asOn}.csv`)} disabled={!rows.length}>Export CSV</Button>}
      </PageHeader>
      <ErrorBanner error={ageing.error} />
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <InlineField label="As on"><TextInput type="date" className="w-full" value={asOn} onChange={(v) => f.apply({ as_on: v })} /></InlineField>
            <Select aria-label="Show" className="w-full" value={side} onChange={(v) => f.apply({ side: v })}
              options={[{ value: 'R', label: 'Receivables (customers owe us)' }, { value: 'P', label: 'Payables (we owe suppliers)' }]} />
          </div>
          {ageing.isLoading ? <Loading /> : (
            <Cards items={rows} getKey={(r) => r.party} empty="Nothing outstanding." render={(r) => (
              <span className="flex min-w-0 flex-col gap-1 text-left">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-label-md text-text-strong-950">{r.party_name}</span>
                  <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(r.total)}</span>
                </span>
                <CardFigures items={cols.filter(([k]) => k !== 'total').map(([k, l]) => [l, <span key={k} className={k === 'over_90' && Number(r[k]) > 0 ? 'text-error-base' : ''}>{money(r[k] as string)}</span>])} />
              </span>
            )} />
          )}
          {rows.length > 0 && (
            <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950"><span className="text-text-sub-600">Total</span><span className="tabular-nums">₹{money(sum('total'))}</span></p>
          )}
        </>
      ) : (
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <InlineField label="As on"><TextInput type="date" className="w-40" value={f.draft.as_on} onChange={f.set('as_on')} /></InlineField>
          <Select aria-label="Show" className="w-64" value={f.draft.side} onChange={f.set('side')}
            options={[{ value: 'R', label: 'Receivables (customers owe us)' }, { value: 'P', label: 'Payables (we owe suppliers)' }]} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>{side === 'R' ? 'Customer' : 'Supplier'}</Th>{cols.map(([, l]) => <Th key={l} align="right">{l}</Th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.party}>
                  <Td strong>{r.party_name}<UnitTag row={r} className="ml-1.5" /></Td>
                  {cols.map(([k]) => (
                    <Td key={k} align="right" strong={k === 'total'} className={cn('tabular-nums', k === 'over_90' && Number(r[k]) > 0 && 'text-error-base')}>
                      {money(r[k] as string)}
                    </Td>
                  ))}
                </Tr>
              ))}
              {!ageing.isLoading && !rows.length && <EmptyRow colSpan={7} icon={RiWallet3Line}>Nothing outstanding.</EmptyRow>}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr>
                  <Tf>Total</Tf>
                  {cols.map(([k]) => (
                    <Tf key={k} align="right" className={cn('tabular-nums', k === 'over_90' && sum(k) > 0 && 'text-error-base')}>{money(sum(k))}</Tf>
                  ))}
                </tr>
              </tfoot>
            )}
          </Table>
        </div>
      </Card>
      )}
    </div>
  )
}

interface StockRow {
  item: number
  item_code: string
  item_name: string
  uom: string
  location_code: string
  owner: number | null
  owner_name: string
  qty_in: string
  qty_out: string
  balance: string
}

export function StockSummary() {
  const f = useFilters({ as_on: today() })
  const asOn = f.applied.as_on
  const stock = useQuery({ queryKey: ['stock', asOn], queryFn: () => api<StockRow[]>(`/inventory/stock-summary/${qs({ as_on: asOn })}`, { allUnits: true }) })
  const rows = stock.data ?? []
  const isPhone = useIsPhone()
  const [find, setFind] = useState('')
  const needle = find.trim().toLowerCase()
  const shown = needle ? rows.filter((r) => r.item_code.toLowerCase().includes(needle) || r.item_name.toLowerCase().includes(needle)) : rows
  return (
    <div>
      <PageHeader title="Stock summary" code="S3028" icon={RiBarChartBoxLine} description="Received, issued and balance quantity per item, location and owner: a customer's parts are kept apart from own stock.">
        {!isPhone && <Button icon={RiFileExcel2Line} onClick={() => toCsv(rows as unknown as Record<string, unknown>[], `stock-${asOn}.csv`)} disabled={!rows.length}>Export CSV</Button>}
      </PageHeader>
      <ErrorBanner error={stock.error} />
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" aria-label="Find item" placeholder="Item code or name" value={find} onChange={setFind} />
            <InlineField label="As on"><TextInput type="date" className="w-full" value={asOn} onChange={(v) => f.apply({ as_on: v })} /></InlineField>
          </div>
          {stock.isLoading ? <Loading /> : (
            <Cards items={shown} getKey={(r) => `${r.item}-${r.location_code}`} empty={find ? 'No item matches.' : 'No stock movements yet.'} render={(r) => (
              <span className="flex min-w-0 flex-col gap-1 text-left">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-label-md text-text-strong-950">{r.item_code}</span>
                  <span className={cn('shrink-0 text-label-md tabular-nums', Number(r.balance) < 0 ? 'text-error-base' : 'text-text-strong-950')}>{qty(r.balance)} <span className="text-paragraph-xs font-normal text-text-sub-600">{r.uom}</span></span>
                </span>
                <span className="truncate text-paragraph-sm text-text-sub-600">{r.item_name} · {r.location_code}</span>
                <CardFigures items={[['Received', qty(r.qty_in)], ['Issued', qty(r.qty_out)], ['Balance', qty(r.balance)]]} />
              </span>
            )} />
          )}
        </>
      ) : (
      <Card flush>
        <FilterBar onSearch={() => f.apply()} dirty={f.dirty}>
          <InlineField label="As on"><TextInput type="date" className="w-40" value={f.draft.as_on} onChange={f.set('as_on')} /></InlineField>
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead>
              <tr>
                <Th>Item</Th><Th>Name</Th><Th>Location</Th><Th>Owner</Th><Th>Unit</Th><Th align="right">Received</Th><Th align="right">Issued</Th><Th align="right">Balance</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={`${r.item}-${r.location_code}-${r.owner ?? 'own'}`}>
                  <Td strong>{r.item_code}<UnitTag row={r} className="ml-1.5" /></Td>
                  <Td>{r.item_name}</Td>
                  <Td muted>{r.location_code}</Td>
                  <Td muted={r.owner === null}>{r.owner_name}</Td>
                  <Td muted>{r.uom}</Td>
                  <Td align="right" className="tabular-nums">{qty(r.qty_in)}</Td>
                  <Td align="right" className="tabular-nums">{qty(r.qty_out)}</Td>
                  <Td align="right" strong className={cn('tabular-nums', Number(r.balance) < 0 && 'text-error-base')}>{qty(r.balance)}</Td>
                </Tr>
              ))}
              {!stock.isLoading && !rows.length && <EmptyRow colSpan={8} icon={RiBarChartBoxLine}>No stock movements yet.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      )}
    </div>
  )
}

interface Gstr1 {
  gstin: string
  fp: string
  b2b: { ctin: string; inv: { inum: string; idt: string; val: number; pos: string }[] }[]
  b2cl: { pos: string; inv: unknown[] }[]
  b2cs: { sply_ty: string; pos: string; rt: number; txval: number; iamt: number; camt: number; samt: number }[]
  exp: { exp_typ: string; inv: unknown[] }[]
  cdnr: { ctin: string; nt: { nt_num: string; ntty: string; val: number }[] }[]
  hsn: { data: { hsn_sc: string; uqc: string; rt: number; qty: number; txval: number; iamt: number; camt: number; samt: number }[] }
  summary: { invoices: number; notes: number; taxable_value: number; tax: number }
  /** Every GSTIN the company files under: its own and any plant registered separately. Not part of the return. */
  gstins?: string[]
}

export function Gstr1Report() {
  const { company } = useSession()
  const now = new Date()
  const f = useFilters({ year: String(now.getFullYear()), month: String(now.getMonth() + 1), gstin: '' })
  const { year, month, gstin } = f.applied
  const report = useQuery({ queryKey: ['gstr1', year, month, gstin], queryFn: () => api<Gstr1>(`/gst/gstr1/${qs({ year: Number(year), month: Number(month), gstin: gstin || undefined })}`) })
  const g = report.data
  const isPhone = useIsPhone()
  const months = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: new Date(2000, i, 1).toLocaleString('en-IN', { month: 'long' }) }))
  return (
    <div>
      <PageHeader
        title="GSTR-1"
        code="S6039"
        icon={RiGovernmentLine}
        description="Built from posted invoices and notes for the month. Check the totals against your books before uploading to the GST portal."
      >
        <Button tone="primary" icon={RiDownload2Line} disabled={!g} onClick={() => { if (!g) return; const { gstins: _g, ...ret } = g; downloadJson(`GSTR1_${g.gstin || company?.gstin}_${g.fp}.json`, ret) }}>Download JSON</Button>
      </PageHeader>
      <ErrorBanner error={report.error} />
      <div className="flex flex-col gap-6">
        <Card flush>
          <FilterBar className="border-b-0" onSearch={() => f.apply()} dirty={f.dirty}
            extra={g && <span className="font-mono text-paragraph-xs text-text-sub-600">GSTIN {g.gstin} · period {g.fp}</span>}>
            <InlineField label="Month">
              <Select aria-label="Month" className="w-44" value={f.draft.month} options={months} onChange={f.set('month')} />
            </InlineField>
            <InlineField label="Year">
              <TextInput aria-label="Year" type="number" className="w-28" value={f.draft.year} onChange={f.set('year')} />
            </InlineField>
            {/* A plant with its own GST registration files its own GSTR-1. */}
            {(g?.gstins?.length ?? 0) > 1 && (
              <InlineField label="GSTIN">
                <Select aria-label="GSTIN" className="w-56" value={f.draft.gstin || g!.gstin} options={g!.gstins!.map((x) => ({ value: x, label: x }))} onChange={f.set('gstin')} />
              </InlineField>
            )}
          </FilterBar>
        </Card>
        {report.isLoading && <Loading />}
        {g && (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="Invoices" value={g.summary.invoices} icon={RiReceiptLine} />
              <StatCard label="Notes" value={g.summary.notes} icon={RiFileList3Line} tone="warning" />
              <StatCard label="Taxable value" value={`₹${money(g.summary.taxable_value)}`} icon={RiMoneyRupeeCircleLine} tone="success" />
              <StatCard label="Tax" value={`₹${money(g.summary.tax)}`} icon={RiPercentLine} tone="information" />
            </div>
            <Card flush title="B2B — registered buyers" description={`${g.b2b.reduce((s, b) => s + b.inv.length, 0)} invoices`}>
              {isPhone ? (
              <div className="p-2">
                <Cards items={g.b2b.flatMap((b) => b.inv.map((i) => ({ b, i })))} getKey={({ i }) => i.inum} empty="No B2B invoices." render={({ b, i }) => (
                  <span className="flex min-w-0 flex-col gap-1 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">{i.inum}</span>
                      <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(i.val)}</span>
                    </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600"><span className="font-mono">{b.ctin}</span> · {i.idt} · POS {i.pos}</span>
                  </span>
                )} />
              </div>
              ) : (
              <div className="p-2">
                <Table dense>
                  <thead><tr><Th>Buyer GSTIN</Th><Th>Invoice</Th><Th>Date</Th><Th>POS</Th><Th align="right">Value</Th></tr></thead>
                  <tbody>
                    {g.b2b.flatMap((b) => b.inv.map((i) => (
                      <Tr key={i.inum}>
                        <Td className="font-mono text-paragraph-xs">{b.ctin}</Td>
                        <Td strong>{i.inum}</Td>
                        <Td muted className="whitespace-nowrap">{i.idt}</Td>
                        <Td muted>{i.pos}</Td>
                        <Td align="right" className="tabular-nums">{money(i.val)}</Td>
                      </Tr>
                    )))}
                    {g.b2b.length === 0 && <EmptyRow colSpan={5}>No B2B invoices.</EmptyRow>}
                  </tbody>
                </Table>
              </div>
              )}
            </Card>
            <Card title="B2C small, exports, large B2C, credit/debit notes">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {([
                  ['B2CS rows', g.b2cs.length],
                  ['B2CL invoices', g.b2cl.reduce((s, b) => s + b.inv.length, 0)],
                  ['Export invoices', g.exp.reduce((s, e) => s + e.inv.length, 0)],
                  ['CDNR notes', g.cdnr.reduce((s, c) => s + c.nt.length, 0)],
                ] as const).map(([label, n]) => (
                  <div key={label} className="rounded-xl bg-bg-weak-50 px-4 py-3 ring-1 ring-inset ring-stroke-soft-200">
                    <HintText>{label}</HintText>
                    <div className="mt-1 text-label-lg tabular-nums text-text-strong-950">{n}</div>
                  </div>
                ))}
              </div>
            </Card>
            <Card flush title="HSN summary">
              {isPhone ? (
              <div className="p-2">
                <Cards items={g.hsn.data} getKey={(h) => `${h.hsn_sc}${h.rt}${h.uqc}`} empty="No HSN rows." render={(h) => (
                  <span className="flex min-w-0 flex-col gap-1 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">HSN {h.hsn_sc} · {h.rt}%</span>
                      <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(h.txval)}</span>
                    </span>
                    <CardFigures items={[['Qty', `${qty(h.qty)} ${h.uqc}`], h.iamt ? ['IGST', money(h.iamt)] : ['CGST', money(h.camt)], h.iamt ? ['', ''] : ['SGST', money(h.samt)]]} />
                  </span>
                )} />
              </div>
              ) : (
              <div className="p-2">
                <Table dense>
                  <thead>
                    <tr>
                      <Th>HSN</Th><Th>UQC</Th><Th align="right">Rate</Th><Th align="right">Qty</Th><Th align="right">Taxable</Th>
                      <Th align="right">IGST</Th><Th align="right">CGST</Th><Th align="right">SGST</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.hsn.data.map((h) => (
                      <Tr key={`${h.hsn_sc}${h.rt}${h.uqc}`}>
                        <Td strong>{h.hsn_sc}</Td>
                        <Td muted>{h.uqc}</Td>
                        <Td align="right" className="tabular-nums">{h.rt}%</Td>
                        <Td align="right" className="tabular-nums">{qty(h.qty)}</Td>
                        <Td align="right" className="tabular-nums">{money(h.txval)}</Td>
                        <Td align="right" className="tabular-nums">{money(h.iamt)}</Td>
                        <Td align="right" className="tabular-nums">{money(h.camt)}</Td>
                        <Td align="right" className="tabular-nums">{money(h.samt)}</Td>
                      </Tr>
                    ))}
                    {g.hsn.data.length === 0 && <EmptyRow colSpan={8}>No HSN rows.</EmptyRow>}
                  </tbody>
                </Table>
              </div>
              )}
            </Card>
          </>
        )}
      </div>
    </div>
  )
}
