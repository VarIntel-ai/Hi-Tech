import { useQuery } from '@tanstack/react-query'
import { api } from './api/client'

/** The group's name and logo (Administration → Group Branding), and the organisation the address belongs to
 *  (each client organisation has its own address). Readable before signing in, for the sign-in page. */
export interface Branding { name: string; logo: string | null; organisation?: string | null }

export function useBranding() {
  return useQuery({ queryKey: ['/branding'], queryFn: () => api<Branding>('/branding/'), staleTime: 5 * 60_000 })
}

/** The name the sign-in page and the app screen carry: the group name if one is set, else the organisation's. */
export function brandName(b: Branding | undefined) {
  return b?.name || b?.organisation || 'Hi-Tech'
}
