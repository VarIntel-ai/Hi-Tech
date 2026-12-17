import { useQuery } from '@tanstack/react-query'
import { api, qs } from '../api/client'
import { Notice } from './ui'

interface PincodeInfo { code: string; known: boolean; states: { id: number; code: string; name: string }[]; warning: string }

/** Warns, while the address is typed, when its PIN code belongs to another state than the one picked. Saving is still
 *  allowed (the e-invoice and e-way bill are stopped instead, as the portals refuse such a document). */
export function PincodeWarning({ pincode, state, label }: { pincode?: string | null; state?: number | string | null; label?: string }) {
  const code = String(pincode ?? '').trim()
  const ready = /^[1-9]\d{5}$/.test(code) && Boolean(state)
  const check = useQuery({
    queryKey: ['/pincodes/', code, state],
    queryFn: () => api<PincodeInfo>(`/pincodes/${qs({ code, state: String(state) })}`),
    enabled: ready,
    staleTime: Infinity,
  })
  if (!ready || !check.data?.warning) return null
  return (
    <Notice tone="warning" className="col-span-full mb-0">
      {label ? `${label}: ` : ''}{check.data.warning} The e-invoice and e-way bill portals refuse this; check the PIN code or the state.
    </Notice>
  )
}
