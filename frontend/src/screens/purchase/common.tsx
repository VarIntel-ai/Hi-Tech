import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import type { NumberSeries, Party } from '../../api/types'
import { cn } from '../../components/ui'
import { money } from '../../format'

export const PO_TYPES = [
  { value: 'P', label: 'Purchase order' },
  { value: 'J', label: 'Job work order' },
  { value: 'S', label: 'Service order' },
]

export const LINE_TYPES = [
  { value: 'G', label: 'Goods' },
  { value: 'F', label: 'Free of cost' },
  { value: 'S', label: 'Service' },
]

export function useSeries(docType: 'PO' | 'MR' | 'PB' | 'PK' | 'SI' | 'CV' | 'BV' | 'JV' | 'WO' | 'PE') {
  return useQuery({
    queryKey: ['/number-series', docType],
    queryFn: () => api<NumberSeries[]>(`/number-series/?doc_type=${docType}&is_active=true`),
  })
}

export function useParty(id: number | null | undefined) {
  return useQuery({
    queryKey: ['/masters/parties/', 'one', id],
    queryFn: () => api<Party>(`/masters/parties/${id}/`),
    enabled: Boolean(id),
  })
}

export function taxLabel(kind: string | undefined) {
  return kind === 'INTRA' ? 'CGST + SGST (same state)' : kind === 'INTER' ? 'IGST (other state)' : kind === 'NIL' ? 'No GST (unregistered / overseas)' : ''
}

/** One-line summary of the supplier under the picker. */
export function SupplierStrip({ party, kind }: { party?: Party; kind?: string }) {
  if (!party) return null
  return (
    <div className="-mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-bg-weak-50 px-3 py-2 text-paragraph-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200 sm:col-span-2">
      <span className="font-mono text-text-strong-950">{party.gstin || party.registration_display}</span>
      <span aria-hidden>·</span>
      <span>{party.city}, {party.state_name}</span>
      <span aria-hidden>·</span>
      <span>credit {party.credit_days} days</span>
      {kind && <><span aria-hidden>·</span><span className="font-medium text-text-strong-950">{taxLabel(kind)}</span></>}
    </div>
  )
}

export type TotalRow = [label: string, value: string | number | undefined, strong?: boolean]

export function TotalsList({ rows, empty = 'Totals appear as you add items.' }: { rows?: TotalRow[]; empty?: string }) {
  if (!rows) return <p className="py-4 text-center text-paragraph-sm text-text-sub-600">{empty}</p>
  return (
    <dl className="m-0">
      {rows.filter(([, v, strong]) => strong || Number(v ?? 0) !== 0).map(([label, value, strong]) => (
        <div key={label} className={cn('flex items-baseline justify-between gap-4 py-1.5 text-paragraph-sm',
          strong && 'mt-2 border-t border-stroke-soft-200 pt-3 text-label-lg text-text-strong-950')}>
          <dt className={strong ? '' : 'text-text-sub-600'}>{label}</dt>
          <dd className="m-0 tabular-nums text-text-strong-950">{strong ? `₹ ${money(value)}` : money(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

export const sumTax = (l: { cgst_amount?: string; sgst_amount?: string; igst_amount?: string; cess_amount?: string }) =>
  Number(l.cgst_amount ?? 0) + Number(l.sgst_amount ?? 0) + Number(l.igst_amount ?? 0) + Number(l.cess_amount ?? 0)
