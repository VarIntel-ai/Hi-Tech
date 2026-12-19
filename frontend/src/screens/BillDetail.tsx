/**
 * A posted (or cancelled) bill, read at a glance: the top card says what it is and how far it has got,
 * then the parties, the items and the totals. "Edit bill" opens it again for correction while that is allowed
 * (no IRN yet); "Full form" shows the entry form as it was posted.
 */
import {
  RiCheckLine, RiEditLine, RiLockLine, RiErrorWarningFill, RiFileCopyLine, RiFileTextLine, RiLayoutLine, RiQrCodeLine, RiShoppingCart2Line,
  RiStickyNoteLine, RiTruckLine, RiUser3Line,
} from '@remixicon/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError } from '../api/client'
import type { SalesInvoice } from '../api/types'
import { useSession } from '../auth/session'
import { ShareMenu } from '../components/ShareMenu'
import * as Tooltip from '../alignui/tooltip'
import { Button, Card, cn, Facts, Modal, Notice, Table, Td, Th, Tr } from '../components/ui'
import { date, dateTime, fromNow, money, qty } from '../format'
import { Totals } from './InvoiceEditor'
import { CardFigures, Cards } from '../components/CardList'
import { useIsPhone } from '../platform/screen'

type StepState = 'done' | 'waiting' | 'none'

export function BillDetail({ invoice, onShowForm, onOpened }: { invoice: SalesInvoice; onShowForm: () => void; onOpened: () => void }) {
  const { can } = useSession()
  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)
  const isPhone = useIsPhone()
  const posted = invoice.status === 'P'
  const ewbs = invoice.ewb_numbers ?? []
  const einv = invoice.einvoice
  const stage = invoice.stage
  const ei = invoice.edit_info
  const steps: { label: string; icon: typeof RiTruckLine; state: StepState; value: ReactNode; to?: string }[] = [
    { label: 'E-way bill', icon: RiTruckLine, state: stage?.ewb ?? (ewbs.length ? 'done' : 'none'),
      value: ewbs.length ? <span className="font-mono">{ewbs.map((e) => e.no).join(', ')}</span> : stage?.ewb === 'waiting' ? 'Not made yet' : 'Not needed',
      to: `/sales/invoices/${invoice.id}/transport` },
    { label: 'IRN', icon: RiQrCodeLine, state: stage?.irn ?? (einv?.status === 'GENERATED' ? 'done' : 'none'),
      value: einv?.status === 'GENERATED' && einv.ack_no ? <span className="font-mono">Ack {einv.ack_no}</span> : stage?.irn === 'waiting' ? (einv ? 'Queued' : 'Not made yet') : 'Not needed',
      to: `/sales/invoices/${invoice.id}/irn` },
  ]
  const dispatch = [invoice.vehicle_no, invoice.transporter_name, invoice.lr_no && `LR ${invoice.lr_no}`].filter(Boolean).join(' · ')

  return (
    <div className="flex flex-col gap-6">
      {/* Top card: the bill in one look, as the IRN and e-way bill pages open. */}
      <section className="overflow-hidden rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
        <div className="flex flex-col gap-5 p-5 sm:flex-row">
          <div className={cn('flex shrink-0 flex-col justify-center rounded-xl px-5 py-4 ring-1 ring-inset sm:w-56',
            posted ? 'bg-bg-weak-50 ring-stroke-soft-200' : 'bg-error-lighter ring-transparent')}>
            <span className="text-paragraph-xs text-text-sub-600">{posted ? 'Grand total' : 'Cancelled bill'}</span>
            <span className={cn('text-title-h4 tabular-nums', posted ? 'text-text-strong-950' : 'text-error-base line-through')}>₹ {money(invoice.grand_total)}</span>
            {posted && invoice.due_date && <span className="mt-1 text-paragraph-xs text-text-sub-600">Due {date(invoice.due_date)}</span>}
            {!posted && invoice.cancel_reason && <span className="mt-1 text-paragraph-xs text-error-base">{invoice.cancel_reason}</span>}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div>
              <div className="text-paragraph-xs text-text-sub-600">Invoice no.</div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-title-h5 text-text-strong-950">{invoice.number}</span>
                <button type="button" aria-label="Copy invoice number" title={copied ? 'Copied' : 'Copy'}
                  onClick={() => { void navigator.clipboard.writeText(invoice.number); setCopied(true); setTimeout(() => setCopied(false), 1500) }}
                  className="rounded p-1 text-primary-base hover:bg-primary-alpha-10">
                  {copied ? <RiCheckLine className="size-4" /> : <RiFileCopyLine className="size-4" />}
                </button>
              </div>
            </div>
            <dl className="m-0 grid gap-x-6 gap-y-3 text-paragraph-sm sm:grid-cols-2 xl:grid-cols-4">
              <Fact label="Date">{date(invoice.date)}</Fact>
              <Fact label="Customer"><span className="block truncate" title={invoice.bill_name || invoice.party_name}>{invoice.bill_name || invoice.party_name}</span></Fact>
              <Fact label="GSTIN"><span className="font-mono">{invoice.bill_gstin || 'Unregistered'}</span></Fact>
              <Fact label="Type">{invoice.invoice_type_display}{invoice.job_work ? ' · job work' : ''}</Fact>
            </dl>
            {/* How far it has got: the same steps as the tabs above. */}
            {posted && (
              <div className="grid gap-2 sm:grid-cols-2">
                {steps.map((s) => (
                  <Link key={s.label} to={s.to!}
                    className={cn('flex items-center gap-3 rounded-xl px-3 py-2.5 ring-1 ring-inset transition hover:ring-stroke-sub-300',
                      s.state === 'waiting' ? 'bg-warning-lighter ring-transparent' : 'bg-bg-weak-50 ring-stroke-soft-200')}>
                    <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full',
                      s.state === 'done' ? 'bg-success-base text-static-white' : s.state === 'waiting' ? 'bg-warning-base text-static-white' : 'bg-bg-white-0 text-text-soft-400 ring-1 ring-inset ring-stroke-soft-200')}>
                      {s.state === 'done' ? <RiCheckLine className="size-4" /> : <s.icon className="size-4" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-paragraph-xs text-text-sub-600">{s.label}</span>
                      <span className="block truncate text-paragraph-sm text-text-strong-950">{s.value}</span>
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-stroke-soft-200 bg-bg-weak-50 px-5 py-3">
          <ShareMenu pdf={`/sales/invoices/${invoice.id}/pdf/`} fileName={`Invoice ${invoice.number}`} />
          <Button icon={RiLayoutLine} onClick={onShowForm}>Full form</Button>
          <span className="flex-1" />
          {posted && can('sales.change_salesinvoice') && ei && (
            ei.allowed
              ? <Button icon={RiEditLine} onClick={() => setEditing(true)}>Edit bill</Button>
              : (
                // Greyed out, with the reason on hover (the wrapper takes the hover: a disabled button gets none).
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    {/* Readable, not faded: white like the other buttons, grey text and a lock, so it reads as "locked". */}
                    <span role="button" tabIndex={0} aria-disabled="true" aria-label={`Editing is not allowed for this bill. ${ei.why}`}
                      className="inline-flex h-9 cursor-not-allowed items-center gap-2 rounded-lg bg-bg-white-0 px-3 text-label-sm text-text-sub-600 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 outline-none focus-visible:ring-2 focus-visible:ring-primary-base">
                      <RiLockLine className="size-4 text-text-soft-400" />Edit bill
                    </span>
                  </Tooltip.Trigger>
                  <Tooltip.Content size="medium" variant="light" side="top" className="max-w-72">
                    <div className="flex flex-col gap-1 py-0.5 text-paragraph-xs">
                      <b className="text-label-xs text-text-strong-950">Editing is not allowed for this bill</b>
                      <span className="text-text-sub-600">{ei.why}</span>
                    </div>
                  </Tooltip.Content>
                </Tooltip.Root>
              )
          )}
        </div>
      </section>

      <div className="grid items-stretch gap-6 lg:grid-cols-2">
        <Card title="Bill" icon={RiFileTextLine} className="h-full">
          <Facts items={[
            ['Series', invoice.series_code],
            ['Place of supply', invoice.place_of_supply_name || '—'],
            ['Dispatch from', invoice.location_code],
            ['Customer PO', invoice.customer_po_no ? `${invoice.customer_po_no}${invoice.customer_po_date ? ` · ${date(invoice.customer_po_date)}` : ''}` : '—'],
            ...(invoice.order_number ? [['Order', invoice.order_number] as [ReactNode, ReactNode]] : []),
            ['Reverse charge', invoice.reverse_charge ? 'Yes' : 'No'],
            ['Transport', dispatch || '—'],
            ['Posted', invoice.posted_at ? dateTime(invoice.posted_at) : '—'],
          ]} />
        </Card>
        <Card title="Customer" icon={RiUser3Line} className="h-full">
          <div className="flex flex-col gap-1 text-paragraph-sm">
            <span className="text-label-md text-text-strong-950">{invoice.bill_name || invoice.party_name}</span>
            <span className="font-mono text-paragraph-xs text-text-sub-600">{invoice.bill_gstin || 'Unregistered'}</span>
            <span className="whitespace-pre-line text-text-sub-600">{invoice.bill_address}</span>
          </div>
        </Card>
      </div>

      <Card title={`Items · ${invoice.lines.length}`} icon={RiShoppingCart2Line} bodyClassName="p-2">
        {isPhone ? (
          <Cards items={invoice.lines} getKey={(l) => l.id ?? `${l.line_no}`} render={(l) => (
            <span className="flex min-w-0 flex-col gap-1 text-left">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-label-md text-text-strong-950">{l.description || l.item_code}</span>
                <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹ {money(l.line_total ?? 0)}</span>
              </span>
              <span className="truncate text-paragraph-sm text-text-sub-600">
                {l.item_code}{l.customer_item_code ? ` · Part ${l.customer_item_code}` : ''}{l.hsn_code ? ` · HSN ${l.hsn_code}` : ''}
              </span>
              <CardFigures items={[
                ['Qty', `${qty(l.qty)} ${l.uqc ?? ''}`],
                ['Rate', money(l.rate)],
                [`GST ${Number(l.gst_rate ?? 0)}%`, money(Number(l.cgst_amount ?? 0) + Number(l.sgst_amount ?? 0) + Number(l.igst_amount ?? 0))],
              ]} />
            </span>
          )} />
        ) : (
        <Table>
          <thead><tr><Th>#</Th><Th>Item</Th><Th>HSN</Th><Th align="right">Qty</Th><Th align="right">Boxes</Th><Th align="right">Rate (₹)</Th><Th align="right">Taxable (₹)</Th><Th align="right">GST (₹)</Th><Th align="right">Total (₹)</Th></tr></thead>
          <tbody>
            {invoice.lines.map((l, i) => (
              <Tr key={l.id ?? i}>
                <Td muted>{l.line_no ?? i + 1}</Td>
                <Td><span className="block max-w-80 truncate" title={l.description}>{l.description || l.item_code}</span>
                  {l.customer_item_code && <span className="block text-paragraph-xs text-text-sub-600">Part {l.customer_item_code}</span>}</Td>
                <Td muted className="font-mono">{l.hsn_code}</Td>
                <Td align="right" className="whitespace-nowrap tabular-nums">{qty(l.qty)} <span className="text-paragraph-xs text-text-soft-400">{l.uqc}</span></Td>
                <Td align="right" className="whitespace-nowrap tabular-nums">{l.packets || ''}
                  {l.breakdown && <span className="block text-paragraph-xs text-text-sub-600">{l.breakdown}</span>}</Td>
                <Td align="right" className="tabular-nums">{money(l.rate)}</Td>
                <Td align="right" className="tabular-nums">{money(l.taxable_value ?? 0)}</Td>
                <Td align="right" className="whitespace-nowrap tabular-nums">{money(Number(l.cgst_amount ?? 0) + Number(l.sgst_amount ?? 0) + Number(l.igst_amount ?? 0))} <span className="text-paragraph-xs text-text-soft-400">{Number(l.gst_rate ?? 0)}%</span></Td>
                <Td align="right" strong className="tabular-nums">{money(l.line_total ?? 0)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
        )}
      </Card>

      <div className="grid items-stretch gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Card title="Remarks" icon={RiStickyNoteLine} description="Printed on the bill" className="h-full">
          <p className="m-0 whitespace-pre-line text-paragraph-sm text-text-strong-950">{invoice.remarks || <span className="text-text-soft-400">None</span>}</p>
        </Card>
        <Card title="Totals" icon={RiFileTextLine} className="h-full" description="As posted"><Totals t={invoice} /></Card>
      </div>

      {editing && ei && <EditBillDialog invoice={invoice} onClose={(opened) => { setEditing(false); if (opened) onOpened() }} />}
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-paragraph-xs text-text-sub-600">{label}</dt><dd className="m-0 text-text-strong-950">{children}</dd></div>
}

/** Says what opening a posted bill for correction does, then does it. */
function EditBillDialog({ invoice, onClose }: { invoice: SalesInvoice; onClose: (opened: boolean) => void }) {
  const queryClient = useQueryClient()
  const ei = invoice.edit_info!
  const reopen = useMutation({
    mutationFn: () => api<SalesInvoice>(`/sales/invoices/${invoice.id}/reopen/`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['/sales/invoices'] })
      void queryClient.invalidateQueries({ queryKey: ['/gst/eway-bills'] })
      onClose(true)
    },
  })
  return (
    <Modal title={`Edit bill ${invoice.number}?`} icon={RiEditLine} description="The bill keeps its number." onClose={() => { if (!reopen.isPending) onClose(false) }}
      footer={<>
        <Button onClick={() => onClose(false)} disabled={reopen.isPending}>Back</Button>
        <Button tone="primary" icon={RiEditLine} onClick={() => reopen.mutate()} disabled={reopen.isPending}>
          {reopen.isPending ? 'Opening…' : ei.ewbs.length ? 'Cancel e-way bill and edit' : 'Edit bill'}</Button>
      </>}>
      <div className="flex flex-col gap-3 text-paragraph-sm text-text-strong-950">
        <p className="m-0">The bill opens again as a draft. Until you post it again, its stock, accounts and job work challans are put back as before the bill.</p>
        {ei.ewbs.length > 0 && (
          <div role="alert" className="flex gap-3 rounded-xl bg-warning-lighter px-4 py-3 ring-1 ring-inset ring-warning-light">
            <RiErrorWarningFill className="mt-0.5 size-5 shrink-0 text-warning-base" />
            <div className="flex flex-col gap-1">
              <b className="text-label-sm">E-way bill {ei.ewbs.map((e) => e.no).join(', ')} is cancelled on the portal now</b>
              <span>It would not match the corrected bill. Make a new one on the E-way bill step after posting.</span>
              {ei.ewbs[0]?.until && <span className="text-text-sub-600">It can be cancelled until {dateTime(ei.ewbs[0].until)} ({fromNow(ei.ewbs[0].until)}).</span>}
            </div>
          </div>
        )}
        {ei.irn_queued && <Notice tone="information">The IRN queued for this bill is withdrawn; it is queued again when you post.</Notice>}
        {!ei.ewbs.length && !ei.irn_queued && <p className="m-0 text-text-sub-600">No e-way bill or IRN is made for it yet, so nothing on the portals changes.</p>}
        {reopen.error && <Notice tone="error">{reopen.error instanceof ApiError ? reopen.error.message : 'The bill was not opened. Try again.'}</Notice>}
      </div>
    </Modal>
  )
}
