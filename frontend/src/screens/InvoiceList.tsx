import { RiAddLine, RiCloseLine, RiExchangeDollarLine, RiReceiptLine, RiSearchLine } from '@remixicon/react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { SalesInvoice, SalesNote } from '../api/types'
import { useSession } from '../auth/session'
import { ButtonLink, Card, EmptyRow, ErrorBanner, FilterBar, InlineField, PageHeader, Pager, Select, StatusBadge, Table, Td, Tf, TextInput, Th, Tr, useDebounced, useParamState } from '../components/ui'
import { date, firstOfMonth, money, today } from '../format'

interface Props {
  kind: 'invoices' | 'notes'
}

/** Register of invoices or debit/credit notes with filters (legacy "List" view). */
export function DocumentList({ kind }: Props) {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  const [ewb, setEwb] = useParamState('ewb')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status || ewb ? '' : firstOfMonth())
  const [to, setTo] = useState(status || ewb ? '' : today())
  const [page, setPage] = useState(1)
  const debounced = useDebounced(search, 300)
  const isInvoice = kind === 'invoices'

  const list = useQuery({
    queryKey: ['/sales/' + kind, debounced, status, ewb, from, to, page],
    queryFn: () =>
      api<Page<SalesInvoice | SalesNote>>(
        `/sales/${kind}/${qs({ search: debounced, status, ewb, date_from: ewb ? undefined : from, date_to: ewb ? undefined : to, page, ordering: '-date' })}`,
      ),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []
  const total = rows.filter((r) => r.status === 'P').reduce((s, r) => s + Number(r.grand_total), 0)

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
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" aria-label="Search" placeholder="Number, party, GSTIN, PO, vehicle" value={search} onChange={(v) => { setSearch(v); setPage(1) }} />
          <InlineField label="From">
            <TextInput type="date" className="w-40" value={from} onChange={(v) => { setFrom(v); setPage(1) }} />
          </InlineField>
          <InlineField label="To">
            <TextInput type="date" className="w-40" value={to} onChange={(v) => { setTo(v); setPage(1) }} />
          </InlineField>
          <Select
            aria-label="Status"
            className="w-44"
            value={status}
            placeholder="All statuses"
            options={[{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]}
            onChange={(v) => { setStatus(v); setPage(1) }}
          />
          {ewb === 'missing' && (
            <button type="button" onClick={() => { setEwb(''); setPage(1) }} className="flex items-center gap-1.5 rounded-lg bg-error-lighter px-2.5 py-1.5 text-label-xs text-error-base ring-1 ring-inset ring-error-light" title="Remove this filter">
              Posted invoices without an e-way bill <RiCloseLine className="size-3.5" />
            </button>
          )}
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead>
              <tr>
                <Th>Number</Th>
                <Th>Date</Th>
                {!isInvoice && <Th>Type</Th>}
                <Th>Party</Th>
                <Th>GSTIN</Th>
                <Th align="right">Taxable</Th>
                <Th align="right">Tax</Th>
                <Th align="right">Total</Th>
                <Th>Status</Th>
                <Th>{isInvoice ? 'IRN / ack no.' : 'E-invoice'}</Th>
                {isInvoice && <Th>E-way bill</Th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/sales/${kind}/${r.id}`)}>
                  <Td strong className="whitespace-nowrap">{r.number || <span className="font-normal text-text-sub-600">draft #{r.id}</span>}</Td>
                  <Td className="whitespace-nowrap">{date(r.date)}</Td>
                  {!isInvoice && <Td>{(r as SalesNote).note_type_display}</Td>}
                  <Td>{r.party_name}</Td>
                  <Td muted className="font-mono text-paragraph-xs">{r.bill_gstin}</Td>
                  <Td align="right" className="tabular-nums">{money(r.taxable_value)}</Td>
                  <Td align="right" className="tabular-nums">{money(Number(r.cgst_amount) + Number(r.sgst_amount) + Number(r.igst_amount) + Number(r.cess_amount))}</Td>
                  <Td align="right" strong className="tabular-nums">{money(r.grand_total)}</Td>
                  <Td><StatusBadge status={r.status} label={r.status_display} /></Td>
                  <Td>{r.einvoice?.status === 'GENERATED' && r.einvoice.ack_no
                    ? <Link to={`/sales/${kind}/${r.id}/irn`} onClick={(e) => e.stopPropagation()} title={`Open the IRN · ${r.einvoice.irn}`}
                        className="whitespace-nowrap font-mono text-paragraph-xs text-primary-base hover:underline">{r.einvoice.ack_no}</Link>
                    : r.einvoice ? <StatusBadge status={r.einvoice.status} label={r.einvoice.status.toLowerCase()} /> : <span className="text-text-soft-400">—</span>}</Td>
                  {isInvoice && (
                    <Td className="whitespace-nowrap font-mono text-paragraph-xs">
                      {(r as SalesInvoice).ewb_numbers?.length ? (
                        <span className="flex flex-col gap-0.5">
                          {(r as SalesInvoice).ewb_numbers!.map((e) => (
                            <Link key={e.no} to={e.id ? `/gst/eway-bills/${e.id}` : `/sales/invoices/${r.id}/irn`} onClick={(ev) => ev.stopPropagation()}
                              title="Open the e-way bill" className="text-primary-base hover:underline">{e.no}</Link>
                          ))}
                        </span>
                      ) : <span className="font-sans text-text-soft-400">—</span>}
                    </Td>
                  )}
                </Tr>
              ))}
              {!list.isLoading && rows.length === 0 && (
                <EmptyRow colSpan={11} icon={isInvoice ? RiReceiptLine : RiExchangeDollarLine}>No documents in this period.</EmptyRow>
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr>
                  <Tf colSpan={isInvoice ? 6 : 7} align="right" className="font-normal text-text-sub-600">Posted total on this page</Tf>
                  <Tf align="right" className="tabular-nums">{money(total)}</Tf>
                  <Tf colSpan={isInvoice ? 3 : 2} />
                </tr>
              </tfoot>
            )}
          </Table>
        </div>
        {list.data && (
          <Pager page={page} count={list.data.count} hasPrev={Boolean(list.data.previous)} hasNext={Boolean(list.data.next)} onPage={setPage} noun="documents" />
        )}
      </Card>
    </div>
  )
}
