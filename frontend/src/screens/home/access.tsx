/**
 * Who the home screen is drawn for. Normally that is the signed-in user; while an administrator previews a role
 * ("Preview as: Billing clerk") every link, button and first step on the page follows that role's permissions instead,
 * so the preview shows exactly what someone with only that role would see. The server picks the sections the same way.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useSession } from '../../auth/session'

export interface PreviewRole {
  id: number
  name: string
}

interface Access {
  can: (perm: string) => boolean
  preview: PreviewRole | null
}

const AccessContext = createContext<Access | null>(null)

export function HomeAccess({ role, permissions, children }: { role: PreviewRole | null; permissions: string[] | null; children: ReactNode }) {
  const { can } = useSession()
  const value = useMemo<Access>(() => {
    if (!role || !permissions) return { can, preview: null }
    const set = new Set(permissions)
    return { can: (perm: string) => set.has(perm), preview: role }
  }, [can, role, permissions])
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>
}

/** The permission check for the home screen: the previewed role's while previewing, else the user's own. */
export function useHomeCan() {
  const { can } = useSession()
  return useContext(AccessContext)?.can ?? can
}

/** The role being previewed, or null on the user's own home screen. */
export function usePreview() {
  return useContext(AccessContext)?.preview ?? null
}

/**
 * The order of the lower sections for each role, most useful first (Sales and "Needs attention" always lead).
 * Roles not named here keep the default order.
 */
export type SectionKey = 'money' | 'plant' | 'watch' | 'billing'
const DEFAULT_ORDER: SectionKey[] = ['money', 'plant', 'billing', 'watch']
const ROLE_ORDER: Record<string, SectionKey[]> = {
  // The seven plant roles
  Administrator: ['money', 'plant', 'watch'],
  Gate: ['plant', 'watch', 'money'],
  'Receiving supervisor': ['plant', 'watch', 'money'],
  'Production supervisor': ['plant', 'watch', 'money'],
  'Quality supervisor': ['plant', 'watch', 'money'],
  Accountant: ['money', 'billing', 'watch', 'plant'],
  'Plant head': ['money', 'plant', 'watch', 'billing'],
  // Older roles
  'Accounts manager': ['money', 'billing', 'watch', 'plant'],
  'Billing clerk': ['money', 'plant', 'watch'],
  Production: ['plant', 'watch', 'money'],
  'Production head': ['plant', 'watch', 'money'],
  Quality: ['plant', 'watch', 'money'],
  'Gate & stores': ['plant', 'watch', 'money'],
  'Stores in-charge': ['watch', 'plant', 'money'],
  Purchase: ['watch', 'plant', 'money'],
  'Purchase head': ['watch', 'money', 'plant'],
}

export function sectionOrder(roleName: string | null | undefined): SectionKey[] {
  const order = (roleName && ROLE_ORDER[roleName]) || DEFAULT_ORDER
  return order.includes('billing') ? order : [...order, 'billing']
}

/**
 * Whether the home screen is the billing desk: someone who makes bills and does not keep the books (the Billing clerk).
 * Their page opens on the desk instead of the month's sales; everyone else who may bill finds the desk further down.
 */
export function useBillingFirst() {
  const can = useHomeCan()
  return can('sales.add_salesinvoice') && !can('accounts.view_voucher')
}
