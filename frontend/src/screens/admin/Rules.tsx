import { RiSettings3Line } from '@remixicon/react'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import type { Company } from '../../api/types'
import { useSession } from '../../auth/session'
import { Button, Card, Checkbox, ErrorBanner, Notice, PageHeader } from '../../components/ui'

/** The switches that change how this company works (the legacy company settings). Only rules the system
 *  enforces are listed here; each one says what it changes. */
type Rules = Pick<Company, 'einvoice_enabled' | 'round_off_invoice' | 'allow_negative_stock' | 'f57_mandatory' | 'allow_over_order_invoice' | 'purchase_receipt_needs_po'
  | 'gate_entry_required' | 'multi_po_receipt' | 'item_authorisation' | 'order_authorisation' | 'nrgp_default_reason' | 'receipt_store' | 'rejection_note_reopens_challans'>
const KEYS: (keyof Rules)[] = ['einvoice_enabled', 'round_off_invoice', 'allow_negative_stock', 'f57_mandatory', 'allow_over_order_invoice', 'purchase_receipt_needs_po',
  'gate_entry_required', 'multi_po_receipt', 'item_authorisation', 'order_authorisation', 'nrgp_default_reason', 'receipt_store', 'rejection_note_reopens_challans']

function Rule({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-stroke-soft-200 py-3 last:border-0">
      <Checkbox label={<span className="text-label-sm text-text-strong-950">{label}</span>} checked={checked} onChange={onChange} />
      <p className="pl-6 text-paragraph-xs text-text-sub-600">{hint}</p>
    </div>
  )
}

export function CompanyRules() {
  const { company, refresh, can } = useSession()
  const [form, setForm] = useState<Partial<Rules>>({})
  useEffect(() => {
    if (company) setForm(Object.fromEntries(KEYS.map((k) => [k, company[k]])) as Partial<Rules>)
  }, [company])
  const save = useMutation({
    mutationFn: () => api<Company>(`/companies/${company!.id}/`, { method: 'PATCH', json: form }),
    onSuccess: () => void refresh(),
  })
  const editable = can('core.change_company')
  const dirty = company ? KEYS.some((k) => (typeof company[k] === 'string' ? (form[k] ?? '') !== company[k] : Boolean(form[k]) !== Boolean(company[k]))) : false
  const rule = (key: keyof Rules, label: string, hint: string) => (
    <Rule label={label} hint={hint} checked={Boolean(form[key])} onChange={(v) => setForm((f) => ({ ...f, [key]: v }))} />
  )
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <PageHeader title="Settings" code="S9003" icon={RiSettings3Line} description={`How ${company?.name ?? 'this company'} works. Each switch applies to this company only.`}>
        {editable && <Button tone="primary" type="submit" disabled={save.isPending || !dirty}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>}
      </PageHeader>
      <ErrorBanner error={save.error} />
      {save.isSuccess && !dirty && <Notice tone="success">Saved.</Notice>}
      <fieldset disabled={!editable} className="m-0 grid min-w-0 gap-6 border-0 p-0 lg:grid-cols-2">
        <Card title="Gate and job work receipts">
          {rule('f57_mandatory', 'F57 no. is compulsory on job work receipts',
            "Stores must type the F57 no. from the principal's challan, digits only, before a receipt can be saved.")}
          <div className="flex flex-col gap-1 border-b border-stroke-soft-200 py-3">
            <label htmlFor="nrgp-reason" className="text-label-sm text-text-strong-950">Usual NRGP reason</label>
            <select id="nrgp-reason" className="w-64 rounded-md border border-stroke-soft-200 bg-bg-white-0 px-2 py-1.5 text-paragraph-sm text-text-strong-950"
              value={form.nrgp_default_reason ?? 'BIN'} onChange={(e) => setForm((f) => ({ ...f, nrgp_default_reason: e.target.value }))}>
              <option value="BIN">Empty bins return</option>
              <option value="RWK">Re-work return</option>
              <option value="REJ">Rejection return</option>
              <option value="ASIS">As-is return</option>
              <option value="OTH">Other</option>
            </select>
            <p className="text-paragraph-xs text-text-sub-600">A new NRGP challan starts with this reason; it can still be changed on the challan.</p>
          </div>
          <div className="flex flex-col gap-1 border-b border-stroke-soft-200 py-3">
            <label htmlFor="receipt-store" className="text-label-sm text-text-strong-950">Store for job work receipts</label>
            <input id="receipt-store" className="w-64 rounded-md border border-stroke-soft-200 bg-bg-white-0 px-2 py-1.5 text-paragraph-sm text-text-strong-950"
              placeholder="JWS" maxLength={10} value={form.receipt_store ?? ''} onChange={(e) => setForm((f) => ({ ...f, receipt_store: e.target.value.toUpperCase() }))} />
            <p className="text-paragraph-xs text-text-sub-600">Store code a new receipt line starts in; blank means JWS. It can still be changed on the receipt.</p>
          </div>
          <div className="py-3 text-paragraph-xs text-text-sub-600">
            <p className="text-label-sm text-text-strong-950">Always on, for every company</p>
            <ul className="mt-1 list-disc pl-5">
              <li>A receipt line that arrived must have a rate; its value can't be 0.</li>
              <li>A receipt where every item arrived in full is authorised as it is saved.</li>
            </ul>
            <p className="mt-2">No back dates is set for each number series in the <Link className="text-primary-base underline" to="/admin/series">Series Master</Link>.</p>
          </div>
        </Card>
        <Card title="Sales and invoices">
          {rule('einvoice_enabled', 'E-invoicing applies', 'B2B, SEZ and export invoices are queued for an IRN when posted.')}
          {rule('rejection_note_reopens_challans', "Rejection credit notes put parts back on the customer's challans",
            "On a job work bill, parts the customer rejects and returns show as pending again on the challans the bill took them from, so they can be reworked and billed or returned against them. Off: they only come into store, as in CMC. Notes already posted keep the choice they were posted under.")}
          {rule('round_off_invoice', 'Round invoice totals to the nearest rupee', 'The difference is shown as round off on the invoice.')}
          {rule('allow_negative_stock', 'Allow stock to go below zero',
            'When off, anything that takes stock out (invoices, store issues, despatch, production, cancelling a receipt) is refused if the store does not hold the quantity.')}
          {rule('allow_over_order_invoice', 'Allow an invoice above the customer order balance',
            'When off, an invoice line linked to an order line is refused if it takes more than the quantity still open on that order.')}
          {rule('order_authorisation', 'New customer orders wait for authorisation',
            'A new order is listed under "needs attention" for whoever may authorise orders, until they authorise it.')}
        </Card>
        <Card title="Masters">
          {rule('item_authorisation', 'New items wait for authorisation',
            'A new item is listed under "needs attention" for whoever may authorise items, until they authorise it.')}
        </Card>
        <Card title="Purchase">
          {rule('purchase_receipt_needs_po', 'Purchase receipts need a purchase order',
            'Every line of a purchase receipt must be picked from an authorised purchase order; items without an order are refused.')}
          {rule('gate_entry_required', 'Purchase receipts need a gate entry',
            'Goods are entered at the gate first: a purchase receipt without its gate entry is refused.')}
          {rule('multi_po_receipt', 'One receipt may take several purchase orders',
            'When off, all lines of a purchase receipt must come from the same purchase order.')}
          <div className="py-3 text-paragraph-xs text-text-sub-600">
            <p className="text-label-sm text-text-strong-950">Always on, for every company</p>
            <ul className="mt-1 list-disc pl-5">
              <li>A receipt can't accept more than the balance left on the purchase order line.</li>
            </ul>
          </div>
        </Card>
      </fieldset>
    </form>
  )
}
