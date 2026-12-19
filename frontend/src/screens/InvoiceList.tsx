import { RiAddLine, RiArrowRightSLine, RiCheckLine, RiCheckboxCircleLine, RiCloseCircleLine, RiCloseLine, RiDraftLine, RiExchangeDollarLine, RiQrCodeLine, RiReceiptLine, RiSearchLine, RiTruckLine, type RemixiconComponentType } from '@remixicon/react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Fragment, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { SalesInvoice, SalesNote } from '../api/types'
import { useSession } from '../auth/session'
import { CardList, ListCard, useLoadMore } from '../components/CardList'
import { ColumnsMenu, useColumns } from '../components/ColumnsMenu'
import { ButtonLink, Card, EmptyRow, ErrorBanner, FilterBar, InlineField, PageHeader, Pager, Select, StatusBadge, Table, Td, Tf, TextInput, Th, Tr, useDebounced, useParamState } from '../components/ui'
import { date, firstOfMonth, money, today } from '../format'
import * as Tooltip from '../alignui/tooltip'
import { cn } from '../alignui/utils/cn'
import { useIsPhone } from '../platform/screen'

interface Props {
  kind: 'invoices' | 'notes'
}

/** Register of invoices or debit/credit notes with filters (legacy "List" view). */
export function DocumentList({ kind }: Props) {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  const [stage, setStage] = useParamState('stage')
  const [ewb, setEwb] = useParamState('ewb')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status || stage || ewb ? '' : firstOfMonth())
  const [to, setTo] = useState(status || stage || ewb ? '' : today())
  const [page, setPage] = useState(1)
  const debounced = useDebounced(search, 300)
  const isInvoice = kind === 'invoices'
  // The user picks the columns; Taxable and Tax are off until asked for, Total is enough at a glance.
  const columns = useColumns(`sales-${kind}`, [
    { key: 'number', label: 'Number', fixed: true },
    { key: 'date', label: 'Date' },
    ...(isInvoice ? [] : [{ key: 'type', label: 'Type' }]),
    { key: 'party', label: 'Party' },
    { key: 'gstin', label: 'GSTIN' },
    { key: 'taxable', label: 'Taxable', on: false },
    { key: 'tax', label: 'Tax', on: false },
    { key: 'total', label: 'Total' },
    { key: 'status', label: 'Status' },
    { key: 'irn', label: isInvoice ? 'IRN / ack no.' : 'E-invoice' },
    ...(isInvoice ? [{ key: 'ewb', label: 'E-way bill' }] : []),
  ])
  const shownKeys = columns.visible
  // Each column's heading and cell, drawn in the order the user chose.
  const head: Record<string, ReactNode> = {
    number: <Th>Number</Th>,
    date: <Th>Date</Th>,
    type: <Th>Type</Th>,
    party: <Th>Party</Th>,
    gstin: <Th>GSTIN</Th>,
    taxable: <Th align="right">Taxable (₹)</Th>,
    tax: <Th align="right">Tax (₹)</Th>,
    total: <Th align="right">Total (₹)</Th>,
    status: <Th>Status</Th>,
    irn: <Th>{isInvoice ? 'IRN / ack no.' : 'E-invoice'}</Th>,
    ewb: <Th>E-way bill</Th>,
  }
  const cell = (k: string, r: SalesInvoice | SalesNote): ReactNode => {
    switch (k) {
      case 'number': return <Td strong className="whitespace-nowrap">{r.number || <span className="font-normal text-text-sub-600">draft #{r.id}</span>}</Td>
      case 'date': return <Td className="whitespace-nowrap">{date(r.date)}</Td>
      case 'type': return <Td>{(r as SalesNote).note_type_display}</Td>
      case 'party': return <Td><span className="block max-w-56 truncate" title={r.party_name}>{r.party_name}</span></Td>
      case 'gstin': return <Td muted className="whitespace-nowrap font-mono">{r.bill_gstin}</Td>
      case 'taxable': return <Td align="right" className="tabular-nums">{money(r.taxable_value)}</Td>
      case 'tax': return <Td align="right" className="tabular-nums">{money(Number(r.cgst_amount) + Number(r.sgst_amount) + Number(r.igst_amount) + Number(r.cess_amount))}</Td>
      case 'total': return <Td align="right" strong className="tabular-nums">{money(r.grand_total)}</Td>
      case 'status': return <Td>{r.status === 'P' && r.stage ? <StageBadge stage={r.stage} invoice={isInvoice} /> : <StatusBadge status={r.status} label={r.status_display} />}</Td>
      // Each of these cells is a door to its own page, not to the bill.
      case 'irn': return (
        <LinkCell to={r.status === 'P' ? `/sales/${kind}/${r.id}/irn` : undefined} title="Open the IRN" empty={r.status === 'P' ? 'Open IRN' : undefined}>
          {r.einvoice?.status === 'GENERATED' && r.einvoice.ack_no
            ? <span className="font-mono text-paragraph-xs text-primary-base">{r.einvoice.ack_no}</span>
            : r.einvoice ? <StatusBadge status={r.einvoice.status} label={r.einvoice.status.toLowerCase()} /> : null}
        </LinkCell>
      )
      case 'ewb': {
        const ewbs = (r as SalesInvoice).ewb_numbers ?? []
        const at = (e: (typeof ewbs)[number]) => e.id ? `/gst/eway-bills/${e.id}` : `/sales/invoices/${r.id}/irn`
        return (
          <LinkCell to={ewbs.length ? at(ewbs[0]) : r.status === 'P' ? `/sales/invoices/${r.id}/transport` : undefined}
            title={ewbs.length ? 'Open the e-way bill' : 'Make the e-way bill'} empty={r.status === 'P' ? 'Make e-way bill' : undefined}>
            {ewbs.length ? (
              <span className="flex flex-col gap-0.5 font-mono text-paragraph-xs">
                {ewbs.map((e) => (
                  <Link key={e.no} to={at(e)} onClick={(ev) => ev.stopPropagation()} className="text-primary-base">{e.no}</Link>
                ))}
              </span>
            ) : null}
          </LinkCell>
        )
      }
      default: return null
    }
  }
  const beforeTotal = shownKeys.indexOf('total')

  // Phones get cards, 30 at a time as you scroll; tablets and computers keep the table with pages.
  const isPhone = useIsPhone()
  const filters = { search: debounced, status, stage, ewb, date_from: ewb ? undefined : from, date_to: ewb ? undefined : to, ordering: '-date' }
  const cards = useLoadMore<SalesInvoice | SalesNote>(`/sales/${kind}/`, filters, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/sales/' + kind, debounced, status, stage, ewb, from, to, page],
    queryFn: () =>
      api<Page<SalesInvoice | SalesNote>>(
        `/sales/${kind}/${qs({ ...filters, page })}`,
      ),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []
  const total = rows.filter((r) => r.status === 'P').reduce((s, r) => s + Number(r.grand_total), 0)

  const statusSelect = (className: string) => (
    <Select
      aria-label="Status"
      className={className}
      value={stage || status}
      placeholder="All statuses"
      options={[
        { value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' },
        ...(isInvoice ? [{ value: 'waiting_ewb', label: 'Waiting for e-way bill' }] : []),
        { value: 'waiting_irn', label: 'Waiting for IRN' },
        { value: 'done', label: 'All steps done' },
      ]}
      // A stage looks at every date: a bill still waiting from last month must show up.
      onChange={(v) => {
        const isStage = v.startsWith('waiting_') || v === 'done'
        setStatus(isStage ? '' : v); setStage(isStage ? v : '')
        if (isStage) { setFrom(''); setTo('') }
        setPage(1)
      }}
    />
  )
  const ewbChip = ewb === 'missing' && (
    <button type="button" onClick={() => { setEwb(''); setPage(1) }} className="flex items-center gap-1.5 rounded-lg bg-error-lighter px-2.5 py-1.5 text-label-xs text-error-base ring-1 ring-inset ring-error-light" title="Remove this filter">
      Posted invoices without an e-way bill <RiCloseLine className="size-3.5" />
    </button>
  )

  return (
    <div>
      <PageHeader
        title={isInvoice ? 'Sales invoices' : 'Debit / credit notes'}
        code={isInvoice ? 'S5052' : 'S7055'}
        icon={isInvoice ? RiReceiptLine : RiExchangeDollarLine}
        description={isInvoice ? 'GST tax invoices, newest first.' : 'Debit and credit notes against sales, newest first.'}
      >
        {can(isInvoice ? 'sales.add_salesinvoice' : 'sales.add_salesnote') && (
          <ButtonLink tone="primary" icon={RiAddLine} to={`/sales/${kind}/new`}>
            New {isInvoice ? 'invoice' : 'note'}
          </ButtonLink>
        )}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {/* Four cards, as on the e-way bill and e-invoice pages: each is a count and a filter. Posted counts the
          dates chosen below; drafts and the waiting ones count every date, since none of them should be forgotten. */}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {([
          { key: 'P', label: 'Posted in these dates', icon: RiCheckboxCircleLine, tone: 'bg-success-lighter text-success-base', on: status === 'P' && !stage,
            params: { status: 'P', date_from: from, date_to: to }, pick: () => { setStatus('P'); setStage('') } },
          { key: 'D', label: 'Drafts', icon: RiDraftLine, tone: 'bg-information-lighter text-information-base', on: status === 'D' && !stage,
            params: { status: 'D' }, pick: () => { setStatus('D'); setStage(''); setFrom(''); setTo('') } },
          ...(isInvoice ? [{ key: 'waiting_ewb', label: 'Waiting for e-way bill', icon: RiTruckLine, tone: 'bg-warning-lighter text-warning-base', on: stage === 'waiting_ewb',
            params: { stage: 'waiting_ewb' }, pick: () => { setStage('waiting_ewb'); setStatus(''); setFrom(''); setTo('') } }] : []),
          { key: 'waiting_irn', label: 'Waiting for IRN', icon: RiQrCodeLine, tone: 'bg-warning-lighter text-warning-base', on: stage === 'waiting_irn',
            params: { stage: 'waiting_irn' }, pick: () => { setStage('waiting_irn'); setStatus(''); setFrom(''); setTo('') } },
          ...(isInvoice ? [] : [{ key: 'X', label: 'Cancelled', icon: RiCloseCircleLine, tone: 'bg-error-lighter text-error-base', on: status === 'X' && !stage,
            params: { status: 'X' }, pick: () => { setStatus('X'); setStage(''); setFrom(''); setTo('') } }]),
        ] as TileDef[]).map((t) => (
          <CountTile key={t.key} kind={kind} tile={t} onClick={() => { if (t.on) { setStatus(''); setStage('') } else t.pick(); setPage(1) }} />
        ))}
      </div>
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" aria-label="Search" placeholder="Number, party, GSTIN, PO, vehicle" value={search} onChange={setSearch} />
            <div className="grid grid-cols-2 gap-2">
              <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={setFrom} /></InlineField>
              <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={setTo} /></InlineField>
            </div>
            {statusSelect('w-full')}
            {ewbChip}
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
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" aria-label="Search" placeholder="Number, party, GSTIN, PO, vehicle" value={search} onChange={(v) => { setSearch(v); setPage(1) }} />
          <InlineField label="From">
            <TextInput type="date" className="w-40" value={from} onChange={(v) => { setFrom(v); setPage(1) }} />
          </InlineField>
          <InlineField label="To">
            <TextInput type="date" className="w-40" value={to} onChange={(v) => { setTo(v); setPage(1) }} />
          </InlineField>
          {statusSelect('w-44')}
          {ewbChip}
          <span className="flex-1" />
          <ColumnsMenu columns={columns} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead>
              <tr>
                {shownKeys.map((k) => <Fragment key={k}>{head[k]}</Fragment>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/sales/${kind}/${r.id}`)}>
                  {shownKeys.map((k) => <Fragment key={k}>{cell(k, r)}</Fragment>)}
                </Tr>
              ))}
              {!list.isLoading && rows.length === 0 && (
                <EmptyRow colSpan={shownKeys.length} icon={isInvoice ? RiReceiptLine : RiExchangeDollarLine}>No documents in this period.</EmptyRow>
              )}
            </tbody>
            {rows.length > 0 && beforeTotal > 0 && (
              <tfoot>
                <tr>
                  <Tf colSpan={beforeTotal} align="right" className="font-normal text-text-sub-600">Posted total on this page</Tf>
                  <Tf align="right" className="tabular-nums">{money(total)}</Tf>
                  {shownKeys.length - beforeTotal - 1 > 0 && <Tf colSpan={shownKeys.length - beforeTotal - 1} />}
                </tr>
              </tfoot>
            )}
          </Table>
        </div>
        {list.data && (
          <Pager page={page} count={list.data.count} hasPrev={Boolean(list.data.previous)} hasNext={Boolean(list.data.next)} onPage={setPage} noun="documents" />
        )}
      </Card>
      )}
    </div>
  )
}

/** A bill's status in words for a phone card (no hover there): what is still to be done, in amber; otherwise where it stands. */
function PhoneStatus({ doc, invoice }: { doc: SalesInvoice | SalesNote; invoice: boolean }) {
  const st = doc.status === 'P' ? (doc.stage as Stage | null | undefined) : undefined
  const left = st ? [invoice && st.ewb === 'waiting' && 'e-way bill', st.irn === 'waiting' && 'IRN'].filter(Boolean) : []
  if (left.length) {
    return <span className="shrink-0 text-label-sm text-warning-base">{`${left.join(' and ')} pending`.replace(/^./, (c) => c.toUpperCase())}</span>
  }
  return <StatusBadge status={doc.status} label={doc.status_display} />
}

/** A table cell that opens its own page wherever it is clicked, instead of the row's. Empty: a dash, and on hover what a click does. */
function LinkCell({ to, title, empty, children }: { to?: string; title: string; empty?: string; children: ReactNode }) {
  const navigate = useNavigate()
  if (!to) return <Td>{children ?? <span className="text-text-soft-400">—</span>}</Td>
  return (
    <Td title={title} role="link" tabIndex={0}
      className="group/cell cursor-pointer whitespace-nowrap hover:!bg-primary-alpha-10 focus-visible:!bg-primary-alpha-10 focus-visible:outline-none"
      onClick={(e) => { e.stopPropagation(); navigate(to) }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); navigate(to) } }}>
      <span className="flex items-center justify-between gap-2">
        {children ?? (
          <span className="text-text-soft-400">
            <span className="group-hover/cell:hidden">—</span>
            <span className="hidden text-paragraph-xs text-primary-base group-hover/cell:inline">{empty}</span>
          </span>
        )}
        <RiArrowRightSLine className="size-4 shrink-0 text-primary-base opacity-0 transition-opacity group-hover/cell:opacity-100" aria-hidden />
      </span>
    </Td>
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
    queryFn: () => api<Page<unknown>>(`/sales/${kind}/${qs({ ...t.params, page_size: 1 })}`).then((d) => d.count),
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
