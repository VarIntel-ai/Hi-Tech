import { RiAddLine, RiArrowRightSLine, RiCheckLine, RiCheckboxCircleLine, RiCloseCircleLine, RiDraftLine, RiExchangeDollarLine, RiQrCodeLine, RiReceiptLine, RiSearchLine, RiTruckLine, type RemixiconComponentType } from '@remixicon/react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { SalesInvoice, SalesNote } from '../api/types'
import { useSession } from '../auth/session'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../components/DataGrid'
import { UnitTag } from '../components/UnitTag'
import { CardList, ListCard, useLoadMore } from '../components/CardList'
import { InlineField, Notice, PageHeader, Select, StatusBadge, TextInput, useDebounced } from '../components/ui'
import { date, firstOfMonth, money, today } from '../format'
import * as Tooltip from '../alignui/tooltip'
import { cn } from '../alignui/utils/cn'
import { useIsPhone } from '../platform/screen'

interface Props {
  kind: 'invoices' | 'notes'
}

type Doc = SalesInvoice | SalesNote

const DOC_STATUSES = [{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]
const NOTE_TYPES = [{ value: 'CN', label: 'Credit note' }, { value: 'DN', label: 'Debit note' }]
const taxOf = (r: Doc) => Number(r.cgst_amount) + Number(r.sgst_amount) + Number(r.igst_amount) + Number(r.cess_amount)

/** The register's columns; the server knows the same keys (DOCUMENT_GRID in apps/sales/views.py). */
function documentColumns(kind: Props['kind']): GridColumn<Doc>[] {
  const isInvoice = kind === 'invoices'
  return [
    { key: 'number', label: 'Number', width: 150, fixed: true, filter: 'text', text: (r) => r.number || `draft #${r.id}`,
      cell: (r) => <span className="font-medium">{r.number || <span className="font-normal text-text-sub-600">draft #{r.id}</span>}<UnitTag row={r} className="ml-1.5" /></span> },
    { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => date(r.date) },
    ...(isInvoice ? [] : [{ key: 'type', label: 'Type', width: 120, filter: { options: NOTE_TYPES }, cell: (r: Doc) => (r as SalesNote).note_type_display } as GridColumn<Doc>]),
    { key: 'party', label: 'Party', width: 230, filter: 'text', text: (r) => r.party_name, cell: (r) => <span title={r.party_name}>{r.party_name}</span> },
    { key: 'gstin', label: 'GSTIN', width: 150, filter: 'text', cell: (r) => <span className="font-mono text-text-sub-600">{r.bill_gstin}</span>, text: (r) => r.bill_gstin },
    { key: 'taxable', label: 'Taxable (₹)', width: 120, align: 'right', filter: 'number', on: false, text: (r) => r.taxable_value, cell: (r) => money(r.taxable_value) },
    { key: 'tax', label: 'Tax (₹)', width: 110, align: 'right', filter: 'number', on: false, text: (r) => taxOf(r).toFixed(2), cell: (r) => money(taxOf(r)) },
    { key: 'total', label: 'Total (₹)', width: 120, align: 'right', filter: 'number', text: (r) => r.grand_total, cell: (r) => <span className="font-medium">{money(r.grand_total)}</span> },
    { key: 'status', label: 'Status', width: 120, filter: { options: DOC_STATUSES }, text: (r) => r.status_display,
      cell: (r) => (r.status === 'P' && r.stage ? <StageBadge stage={r.stage} invoice={isInvoice} /> : <StatusBadge status={r.status} label={r.status_display} />) },
    // Each of these cells is a door to its own page, not to the bill.
    { key: 'irn', label: isInvoice ? 'IRN / ack no.' : 'E-invoice', width: 150, filter: 'text',
      text: (r) => (r.einvoice?.status === 'GENERATED' ? r.einvoice.ack_no : r.einvoice?.status.toLowerCase() ?? ''),
      cell: (r) => (
        <LinkCell to={r.status === 'P' ? `/sales/${kind}/${r.id}/irn` : undefined} title="Open the IRN" empty={r.status === 'P' ? 'Open IRN' : undefined}>
          {r.einvoice?.status === 'GENERATED' && r.einvoice.ack_no
            ? <span className="font-mono text-primary-base">{r.einvoice.ack_no}</span>
            : r.einvoice ? <StatusBadge status={r.einvoice.status} label={r.einvoice.status.toLowerCase()} /> : null}
        </LinkCell>
      ) },
    ...(isInvoice ? [{ key: 'ewb', label: 'E-way bill', width: 150, filter: 'text', sortable: false,
      text: (r: Doc) => ((r as SalesInvoice).ewb_numbers ?? []).map((e) => e.no).join(', '),
      cell: (r: Doc) => {
        const ewbs = (r as SalesInvoice).ewb_numbers ?? []
        const at = (e: (typeof ewbs)[number]) => (e.id ? `/gst/eway-bills/${e.id}` : `/sales/invoices/${r.id}/irn`)
        return (
          <LinkCell to={ewbs.length ? at(ewbs[0]) : r.status === 'P' ? `/sales/invoices/${r.id}/transport` : undefined}
            title={ewbs.length ? 'Open the e-way bill' : 'Make the e-way bill'} empty={r.status === 'P' ? 'Make e-way bill' : undefined}>
            {ewbs.length ? (
              <span className="flex gap-1.5 truncate font-mono">
                {ewbs.map((e) => <Link key={e.no} to={at(e)} onClick={(ev) => ev.stopPropagation()} className="text-primary-base">{e.no}</Link>)}
              </span>
            ) : null}
          </LinkCell>
        )
      } } as GridColumn<Doc>] : []),
  ]
}
const INVOICE_COLUMNS = documentColumns('invoices')
const NOTE_COLUMNS = documentColumns('notes')

const STATUS_CHOICES = (isInvoice: boolean) => [
  ...DOC_STATUSES,
  ...(isInvoice ? [{ value: 'waiting_ewb', label: 'Waiting for e-way bill' }] : []),
  { value: 'waiting_irn', label: 'Waiting for IRN' },
  { value: 'done', label: 'All steps done' },
]

/** Register of invoices or debit/credit notes with filters (legacy "List" view). */
export function DocumentList({ kind }: Props) {
  const navigate = useNavigate()
  const { can } = useSession()
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [urlParams] = useSearchParams()
  const anyDate = urlParams.has('status') || urlParams.has('stage') || urlParams.has('ewb') || urlParams.has('f_status')
  const isInvoice = kind === 'invoices'
  const grid = useGrid(isInvoice ? INVOICE_COLUMNS : NOTE_COLUMNS,
    { status: '', stage: '', ewb: '', from: anyDate ? '' : firstOfMonth(), to: anyDate ? '' : today() })
  const { f, page, size } = grid
  const { status, stage, ewb, from, to } = f.applied

  const fetchPage = (p: number, n: number) =>
    api<Page<Doc>>(
      `/sales/${kind}/${qs({ ...grid.params, from: undefined, to: undefined, status, stage, ewb,
        date_from: ewb ? undefined : from, date_to: ewb ? undefined : to, page: p, page_size: n, ordering: '-date' })}`,
      { allUnits: true },
    )
  // Phones get cards, 30 at a time as you scroll, with their own search box; tablets and computers keep the grid.
  const isPhone = useIsPhone()
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search)
  const cards = useLoadMore<Doc>(`/sales/${kind}/`, {
    search: debounced, status, stage, ewb, date_from: ewb ? undefined : from, date_to: ewb ? undefined : to, ordering: '-date',
  }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/sales/' + kind, grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []
  const total = rows.filter((r) => r.status === 'P').reduce((s, r) => s + Number(r.grand_total), 0)
  const statusChoices = STATUS_CHOICES(isInvoice)
  const shownStatus = stage || status
  const actions: GridAction[] = can(isInvoice ? 'sales.add_salesinvoice' : 'sales.add_salesnote')
    ? [{ label: `New ${isInvoice ? 'invoice' : 'note'}`, icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate(`/sales/${kind}/new`) }]
    : []

  return (
    <div>
      <PageHeader
        title={isInvoice ? 'Sales invoices' : 'Debit / credit notes'}
        code={isInvoice ? 'S5052' : 'S7055'}
        icon={isInvoice ? RiReceiptLine : RiExchangeDollarLine}
        description={isInvoice ? 'GST tax invoices, newest first.' : 'Debit and credit notes against sales, newest first.'}
      />
      {/* Four cards, as on the e-way bill and e-invoice pages: each is a count and a filter. Posted counts the
          dates chosen below; drafts and the waiting ones count every date, since none of them should be forgotten. */}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {([
          { key: 'P', label: 'Posted in these dates', icon: RiCheckboxCircleLine, tone: 'bg-success-lighter text-success-base', on: status === 'P' && !stage,
            params: { status: 'P', date_from: from, date_to: to }, pick: () => f.apply({ status: 'P', stage: '' }) },
          { key: 'D', label: 'Drafts', icon: RiDraftLine, tone: 'bg-information-lighter text-information-base', on: status === 'D' && !stage,
            params: { status: 'D' }, pick: () => f.apply({ status: 'D', stage: '', from: '', to: '' }) },
          ...(isInvoice ? [{ key: 'waiting_ewb', label: 'Waiting for e-way bill', icon: RiTruckLine, tone: 'bg-warning-lighter text-warning-base', on: stage === 'waiting_ewb',
            params: { stage: 'waiting_ewb' }, pick: () => f.apply({ stage: 'waiting_ewb', status: '', from: '', to: '' }) }] : []),
          { key: 'waiting_irn', label: 'Waiting for IRN', icon: RiQrCodeLine, tone: 'bg-warning-lighter text-warning-base', on: stage === 'waiting_irn',
            params: { stage: 'waiting_irn' }, pick: () => f.apply({ stage: 'waiting_irn', status: '', from: '', to: '' }) },
          ...(isInvoice ? [] : [{ key: 'X', label: 'Cancelled', icon: RiCloseCircleLine, tone: 'bg-error-lighter text-error-base', on: status === 'X' && !stage,
            params: { status: 'X' }, pick: () => f.apply({ status: 'X', stage: '', from: '', to: '' }) }]),
        ] as TileDef[]).map((t) => (
          <CountTile key={t.key} kind={kind} tile={t} onClick={() => { if (t.on) f.apply({ status: '', stage: '' }); else t.pick() }} />
        ))}
      </div>
      {ewb === 'missing' && (
        <Notice tone="warning">
          Posted invoices without an e-way bill.{' '}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => f.apply({ ewb: '' })}>Show all invoices</button>
        </Notice>
      )}
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" aria-label="Search" placeholder="Number, party, GSTIN, PO, vehicle" value={search} onChange={setSearch} />
            <div className="grid grid-cols-2 gap-2">
              <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={(v) => f.apply({ from: v })} /></InlineField>
              <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={(v) => f.apply({ to: v })} /></InlineField>
            </div>
            <Select aria-label="Status" className="w-full" value={stage || status} placeholder="All statuses" options={statusChoices}
              onChange={(v) => {
                const isStage = v.startsWith('waiting_') || v === 'done'
                f.apply({ status: isStage ? '' : v, stage: isStage ? v : '', ...(isStage ? { from: '', to: '' } : {}) })
              }} />
          </div>
          <CardList list={cards} noun={isInvoice ? 'bills' : 'notes'} getKey={(r) => r.id}
            empty={isInvoice ? 'No bills for these dates.' : 'No notes for these dates.'}
            onOpen={(r) => navigate(`/sales/${kind}/${r.id}`)}
            render={(r) => (
              <ListCard
                title={r.number || <span className="font-normal text-text-sub-600">Draft #{r.id}</span>}
                right={`₹${money(r.grand_total)}`}
                subtitle={isInvoice ? r.party_name : `${(r as SalesNote).note_type_display} · ${r.party_name}`}
                meta={date(r.date)}
                status={<PhoneStatus doc={r} invoice={isInvoice} />}
              />
            )} />
        </>
      ) : (<>
      <DataGrid listKey={`sales-${kind}-grid`} title={isInvoice ? 'Sales invoices' : 'Debit and credit notes'} grid={grid} fetchPage={fetchPage}
        data={list.data} loading={list.isFetching} error={list.error} rowKey={(r) => r.id} onOpen={(r) => navigate(`/sales/${kind}/${r.id}`)}
        actions={actions} noun="documents" onRefresh={() => void list.refetch()}
        empty={isInvoice ? 'No invoices match. Widen the period or clear a filter.' : 'No notes match. Widen the period or clear a filter.'}
        summary={<>{ewb ? 'All dates' : from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {shownStatus && <> · <b className="font-medium text-text-strong-950">{statusChoices.find((x) => x.value === shownStatus)?.label}</b></>}</>}
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-44" value={f.draft.stage || f.draft.status} placeholder="All statuses" options={statusChoices}
            // A stage looks at every date: a bill still waiting from last month must show up.
            onChange={(v) => {
              const isStage = v.startsWith('waiting_') || v === 'done'
              f.apply({ status: isStage ? '' : v, stage: isStage ? v : '', ...(isStage ? { from: '', to: '' } : {}) })
            }} />
        </>} />
      {rows.length > 0 && (
        <p className="mt-2 text-right text-paragraph-xs text-text-sub-600">
          Posted total on this page <b className="ml-1 font-medium tabular-nums text-text-strong-950">₹ {money(total)}</b>
        </p>
      )}
      </>)}
    </div>
  )
}

/** A bill's status in words for a phone card (no hover there): what is still to be done, in amber; otherwise where it stands. */
function PhoneStatus({ doc, invoice }: { doc: Doc; invoice: boolean }) {
  const st = doc.status === 'P' ? (doc.stage as Stage | null | undefined) : undefined
  const left = st ? [invoice && st.ewb === 'waiting' && 'e-way bill', st.irn === 'waiting' && 'IRN'].filter(Boolean) : []
  if (left.length) {
    return <span className="shrink-0 text-label-sm text-warning-base">{`${left.join(' and ')} pending`.replace(/^./, (c) => c.toUpperCase())}</span>
  }
  return <StatusBadge status={doc.status} label={doc.status_display} />
}

/** A cell that opens its own page wherever it is clicked, instead of the row's. Empty: a dash, and on hover what a click does. */
function LinkCell({ to, title, empty, children }: { to?: string; title: string; empty?: string; children: ReactNode }) {
  const navigate = useNavigate()
  if (!to) return <>{children ?? <span className="text-text-soft-400">—</span>}</>
  return (
    <span title={title} role="link" tabIndex={0}
      className="group/cell -mx-3 -my-2 flex cursor-pointer items-center justify-between gap-2 px-3 py-2 hover:bg-primary-alpha-10 focus-visible:bg-primary-alpha-10 focus-visible:outline-none"
      onClick={(e) => { e.stopPropagation(); navigate(to) }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); navigate(to) } }}>
      {children ?? (
        <span className="text-text-soft-400">
          <span className="group-hover/cell:hidden">—</span>
          <span className="hidden text-primary-base group-hover/cell:inline">{empty}</span>
        </span>
      )}
      <RiArrowRightSLine className="size-4 shrink-0 text-primary-base opacity-0 transition-opacity group-hover/cell:opacity-100" aria-hidden />
    </span>
  )
}

type Stage = { ewb?: 'done' | 'waiting' | 'none'; irn: 'done' | 'waiting' | 'none' }

/** A posted bill's status as dots only: one per step made (bill, e-way bill, IRN; notes: bill, IRN), as on the
 *  bill's own step bar. Hovering lists each step and where it stands. */
function StageBadge({ stage, invoice }: { stage: Stage; invoice: boolean }) {
  const steps = [
    { label: 'Bill', state: 'done' as const, done: 'Posted' },
    ...(invoice ? [{ label: 'E-way bill', state: stage.ewb ?? 'none', done: 'Made' }] : []),
    { label: 'E-invoice (IRN)', state: stage.irn, done: 'Made' },
  ]
  const left = steps.filter((s) => s.state === 'waiting').length
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <span tabIndex={0} aria-label={steps.map((s) => `${s.label}: ${s.state === 'done' ? s.done : s.state === 'waiting' ? 'pending' : 'not needed'}`).join(', ')}
          className="inline-flex h-6 items-center gap-1 rounded-md bg-success-lighter px-2 text-success-base outline-none focus-visible:ring-2 focus-visible:ring-primary-base">
          {steps.map((s) => (
            <span key={s.label} className={cn('size-2 rounded-full', s.state === 'waiting' ? 'bg-current opacity-25' : 'bg-current')} />
          ))}
        </span>
      </Tooltip.Trigger>
      <Tooltip.Content size="medium" variant="light" side="top" className="w-60">
        <div className="flex flex-col gap-1.5 py-0.5">
          {steps.map((s) => (
            <div key={s.label} className="flex items-center gap-2 text-paragraph-xs">
              <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-full',
                s.state === 'waiting' ? 'ring-1 ring-inset ring-stroke-sub-300' : 'bg-success-base text-static-white')}>
                {s.state !== 'waiting' && <RiCheckLine className="size-3" />}
              </span>
              <span className="flex-1 text-text-strong-950">{s.label}</span>
              <span className={s.state === 'waiting' ? 'text-warning-base' : 'text-text-sub-600'}>
                {s.state === 'done' ? s.done : s.state === 'waiting' ? 'Pending' : 'Not needed'}</span>
            </div>
          ))}
          <div className="mt-0.5 border-t border-stroke-soft-200 pt-1.5 text-paragraph-xs text-text-sub-600">
            {left ? `${left} step${left === 1 ? '' : 's'} left. Open the bill to make ${left === 1 ? 'it' : 'them'}.` : 'Nothing left to do.'}
          </div>
        </div>
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

type TileDef = { key: string; label: string; icon: RemixiconComponentType; tone: string; on: boolean; params: Record<string, string>; pick: () => void }

/** One summary card: how many documents match its filter (one small request), pressed when its filter is on. */
function CountTile({ kind, tile: t, onClick }: { kind: string; tile: TileDef; onClick: () => void }) {
  const count = useQuery({
    queryKey: ['/sales/' + kind, 'count', t.params],
    queryFn: () => api<Page<unknown>>(`/sales/${kind}/${qs({ ...t.params, page_size: 1 })}`, { allUnits: true }).then((d) => d.count),
  })
  return (
    <button type="button" aria-pressed={t.on} onClick={onClick}
      className={`flex items-center gap-3 rounded-2xl bg-bg-white-0 p-4 text-left shadow-regular-xs ring-1 ring-inset transition hover:shadow-regular-md ${t.on ? 'ring-2 ring-primary-base' : 'ring-stroke-soft-200 hover:ring-stroke-sub-300'}`}>
      <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${t.tone}`}><t.icon className="size-5" /></span>
      <span className="min-w-0">
        <span className="block text-title-h5 tabular-nums text-text-strong-950">{count.data ?? '–'}</span>
        <span className="block truncate text-paragraph-xs text-text-sub-600">{t.label}</span>
      </span>
    </button>
  )
}
