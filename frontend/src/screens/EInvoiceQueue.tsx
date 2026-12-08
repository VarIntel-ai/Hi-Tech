import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RiQrCodeLine, RiRefreshLine, RiSendPlaneLine } from '@remixicon/react'
import { Link } from 'react-router-dom'
import { api, downloadJson, qs, type Page } from '../api/client'
import type { EInvoiceRow } from '../api/types'
import { useSession } from '../auth/session'
import {
  Button, Card, EmptyRow, ErrorBanner, FilterBar, HintText, Notice, PageHeader, Select, StatusBadge, Table, Td, TextButton, Th, Tr, useParamState,
} from '../components/ui'
import { date, dateTime, money } from '../format'

/** E-invoice and e-way bill queue (replaces the per-invoice IRN screen). */
export function EInvoiceQueue() {
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [status, setStatus] = useParamState('status')
  // From the dashboard's "e-way bills end today" row: the bills whose e-way bill (made with the e-invoice) ends today.
  const [endsToday, setEndsToday] = useParamState('ends_today')
  const list = useQuery({
    queryKey: ['/gst/einvoices', status, endsToday],
    queryFn: () => api<Page<EInvoiceRow>>(`/gst/einvoices/${qs({ status, ends_today: endsToday })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  })
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['/gst/einvoices'] })
  const retry = useMutation({ mutationFn: (id: number) => api(`/gst/einvoices/${id}/retry/`, { method: 'POST' }), onSettled: refresh })
  const processNow = useMutation({ mutationFn: () => api<{ processed: number }>('/gst/einvoices/process-now/', { method: 'POST' }), onSettled: refresh })

  return (
    <div>
      <PageHeader title="E-invoice & e-way bill queue" code="S5052E" icon={RiQrCodeLine} description="IRN and e-way bill requests for posted invoices and notes.">
        {can('gst.retry_einvoice') && (
          <Button tone="primary" icon={RiSendPlaneLine} onClick={() => processNow.mutate()} disabled={processNow.isPending}>Process pending now</Button>
        )}
      </PageHeader>
      <HintText className="-mt-2 mb-4">
        Posted invoices are queued automatically and the background worker requests the IRN and e-way bill, retrying failures with increasing delays. Nobody has to click per invoice.
      </HintText>
      <ErrorBanner error={list.error ?? retry.error ?? processNow.error} />
      {processNow.data && <Notice tone="success">{processNow.data.processed} processed.</Notice>}
      {endsToday && (
        <Notice tone="warning">
          E-way bills that end today. Deliver the goods or extend them before midnight.{' '}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => setEndsToday('')}>Show all</button>
        </Notice>
      )}
      <Card flush>
        <FilterBar>
          <Select aria-label="Status" className="w-44" value={status} placeholder="All statuses" onChange={setStatus}
            options={['PENDING', 'GENERATED', 'FAILED', 'CANCELLED'].map((s) => ({ value: s, label: s[0] + s.slice(1).toLowerCase() }))} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead>
              <tr>
                <Th>Document</Th><Th>Date</Th><Th>Party</Th><Th align="right">Amount</Th><Th>Status</Th><Th>IRN / ack</Th><Th>E-way bill</Th>
                <Th align="right">Attempts</Th><Th />
              </tr>
            </thead>
            <tbody>
              {(list.data?.results ?? []).map((r) => (
                <Tr key={r.id}>
                  <Td strong>
                    <Link className="text-primary-base no-underline hover:underline" to={`/sales/${r.document_type === 'invoice' ? 'invoices' : 'notes'}/${r.document_id}`}>{r.document_number}</Link>
                  </Td>
                  <Td className="whitespace-nowrap" muted>{date(r.document_date)}</Td>
                  <Td>{r.party_name}</Td>
                  <Td align="right" className="tabular-nums">{money(r.amount)}</Td>
                  <Td><StatusBadge status={r.status} label={r.status.toLowerCase()} /></Td>
                  <Td className="max-w-[320px] text-paragraph-xs">
                    {r.irn ? (
                      <>
                        <span className="font-mono text-paragraph-xs" title={r.irn}>{r.irn.slice(0, 16)}…</span>
                        <br />
                        <span className="text-text-sub-600">Ack {r.ack_no} · {dateTime(r.ack_date)}</span>
                      </>
                    ) : r.error ? (
                      <span className="text-error-base">{r.error}</span>
                    ) : (
                      <span className="text-text-sub-600">next try {dateTime(r.next_attempt_at)}</span>
                    )}
                  </Td>
                  <Td className="text-paragraph-xs">
                    {r.ewb_no ? <>{r.ewb_no}<br />{r.ewb_cancelled_at ? <span className="text-error-base">cancelled</span> : <span className="text-text-sub-600">till {dateTime(r.ewb_valid_until)}</span>}</> : <span className="text-text-soft-400">—</span>}
                  </Td>
                  <Td align="right" className="tabular-nums">{r.attempts}</Td>
                  <Td className="whitespace-nowrap">
                    <div className="flex items-center justify-end gap-3">
                      {(r.status === 'FAILED' || r.status === 'PENDING') && can('gst.retry_einvoice') && (
                        <Button size="xxsmall" icon={RiRefreshLine} onClick={() => retry.mutate(r.id)} disabled={retry.isPending}>Retry</Button>
                      )}
                      <TextButton onClick={() => downloadJson(`einvoice-${r.document_number.replaceAll('/', '-')}.json`, r.request_payload)}>JSON</TextButton>
                    </div>
                  </Td>
                </Tr>
              ))}
              {list.data?.results.length === 0 && <EmptyRow colSpan={9} icon={RiQrCodeLine}>Nothing here.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
    </div>
  )
}
