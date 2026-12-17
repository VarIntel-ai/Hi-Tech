/**
 * Which screens the home page shows, in which sections, in what order.
 *
 * Three levels, first one set wins: the user's own layout, the organisation's default (set by an administrator), then
 * the built-in DEFAULT_LAYOUT below. A layout is only menu codes; the card for a code is built from the menu, with the
 * richer wording and "new" buttons of CARDS for the screens used most. A code the menu does not know, or a screen the
 * user may not open, is left out, so a layout made by an administrator never shows a clerk a screen they cannot use.
 */
import {
  RiAddBoxLine, RiArchive2Line, RiArrowGoBackLine, RiDoorOpenLine, RiInboxArchiveLine, RiQrCodeLine, RiReceiptLine, RiShoppingBag3Line,
  RiShoppingCart2Line, RiTruckLine, type RemixiconComponentType,
} from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import { MODULES, type MenuItem } from '../../menu'

export interface LayoutSection { label: string; items: string[] }
export interface LayoutFeed { company: LayoutSection[]; mine: LayoutSection[] | null; can_edit_company: boolean }

export interface Action {
  label: string
  to: string
  perm?: string
  /** The word on a slim button when there is more than one ("CN", "DN"); one button just says "New". */
  short?: string
}
export interface Card {
  code: string
  /** The old menu code shown on the card: the screen it opens (S7055 for the debit note card too). */
  menuCode: string
  title: string
  what: string
  icon: RemixiconComponentType
  list: { to: string; perm?: string }
  /** Buttons that start a new document; the first is the main one. */
  news: Action[]
  /** The "Needs attention" rows of the home feed that belong to this card: shown on it as a small mark, only when there are any. */
  watch?: string[]
}

/** Card wording by code. `of` makes a card that is not a menu screen of its own but another way into one. */
type CardExtra = Partial<Card> & { of?: string }

/** Plain words and "new" buttons for the screens used most, by menu code. Every other screen gets a plain card. */
const CARDS: Record<string, CardExtra> = {
  S3002: { title: 'Gate inward entry', what: 'Material coming in at the gate', icon: RiDoorOpenLine,
    news: [{ label: 'New entry', to: '/gate/entries/new', perm: 'gate.add_gateentry' }], watch: ['gate_open'] },
  S3052: { title: 'Material receipt (job work)', what: 'Customer’s material dropped at the plant', icon: RiInboxArchiveLine,
    news: [{ label: 'New receipt', to: '/gate/receipts/new', perm: 'gate.add_jobworkreceipt' }], watch: ['jw_over_limit', 'jw_near_limit', 'jw_receipt_auth'] },
  S5001: { title: 'Customer order', what: 'Order (PO) received from a customer', icon: RiShoppingCart2Line,
    news: [{ label: 'New order', to: '/sales/orders/new', perm: 'sales.add_customerorder' }], watch: ['order_auth'] },
  S5016: { title: 'Packing list', what: 'Material packed and ready to go', icon: RiArchive2Line,
    news: [{ label: 'New packing list', to: '/despatch/packing-lists/new', perm: 'despatch.add_packinglist' }], watch: ['despatch_due', 'packed_unbilled'] },
  S5052: { title: 'Sale bill', what: 'Make the invoice for the customer', icon: RiReceiptLine,
    news: [{ label: 'New bill', to: '/sales/invoices/new', perm: 'sales.add_salesinvoice' }], watch: ['draft_invoices'] },
  EWB: { title: 'E-way bill', what: 'Needed for the truck to leave', icon: RiTruckLine,
    news: [{ label: 'New e-way bill', to: '/gst/eway-bills/new', perm: 'gst.manage_ewaybill' }], watch: ['ewb_expiring'] },
  S5052E: { title: 'E-invoice', what: 'IRN and QR code from the GST portal', icon: RiQrCodeLine, watch: ['einvoice_failed', 'einvoice_late'] },
  S7055: { title: 'Credit note', what: 'Less on a bill: rate difference, rejection', icon: RiArrowGoBackLine,
    news: [{ label: 'New credit note', to: '/sales/notes/new', perm: 'sales.add_salesnote' }] },
  // Not a menu screen of its own: the same notes screen, opened for a debit note.
  S7055DN: { of: 'S7055', title: 'Debit note', what: 'More on a bill: rate increase, extra charge', icon: RiAddBoxLine,
    news: [{ label: 'New debit note', to: '/sales/notes/new?type=DN', perm: 'sales.add_salesnote' }] },
  S7048: { title: 'Purchase bill', what: 'Enter the supplier’s bill', icon: RiShoppingBag3Line,
    news: [{ label: 'New purchase bill', to: '/purchase/bills/new', perm: 'purchase.add_purchasebill' }], watch: ['mrn_unbilled', 'mrn_auth'] },
  S3003: { what: 'Material from a supplier, against the PO' },
  S2029: { what: 'Order material or job work from a supplier', watch: ['po_approval'] },
  S7003: { what: 'Cash paid or received' },
  S7004: { what: 'Bank payments and receipts' },
}

/** Every menu screen by its code, with the module and section it sits in. */
export const MENU_BY_CODE = new Map<string, { item: MenuItem; module: string; section: string }>(
  MODULES.flatMap((m) => m.sections.flatMap((s) => s.items.map((item) => [item.code, { item, module: m.label, section: s.label }] as const))),
)

/** The card for a menu code, or null when the menu has no such screen. */
export function cardFor(code: string): Card | null {
  const extra = CARDS[code] ?? {}
  const hit = MENU_BY_CODE.get(extra.of ?? code)
  if (!hit) return null
  return {
    code,
    menuCode: hit.item.code,
    title: extra.title ?? hit.item.label,
    what: extra.what ?? `${hit.module} · ${hit.section}`,
    icon: extra.icon ?? hit.item.icon,
    list: { to: hit.item.path, perm: hit.item.perm },
    news: extra.news ?? [],
    watch: extra.watch,
  }
}

/**
 * The menu module a card belongs to ("Master", "Material Management"…). Sections on the home page are these modules:
 * nobody makes or names a section, it comes from where the screen sits in the menu.
 */
export function moduleOf(code: string): string | null {
  return MENU_BY_CODE.get(CARDS[code]?.of ?? code)?.module ?? null
}

/**
 * A layout regrouped by menu module: each screen goes under its module, modules keep the order in which they first
 * come, screens keep their order inside a module. Codes the menu no longer knows are dropped.
 */
export function groupByModule(layout: LayoutSection[]): LayoutSection[] {
  const order: string[] = []
  const items = new Map<string, string[]>()
  for (const section of layout)
    for (const code of section.items) {
      const module = moduleOf(code)
      if (!module) continue
      if (!items.has(module)) { items.set(module, []); order.push(module) }
      const list = items.get(module)!
      if (!list.includes(code)) list.push(code)
    }
  return order.map((label) => ({ label, items: items.get(label)! }))
}

/** The home page as shipped, before anyone sets favourites. */
export const DEFAULT_LAYOUT: LayoutSection[] = groupByModule([
  { label: '', items: ['S3002', 'S3052', 'S5001', 'S5016', 'S5052', 'EWB', 'S5052E', 'S7055', 'S7055DN', 'S7048'] },
])

/**
 * A module's colour, the same wherever the module shows. Written out as whole class names: the stylesheet keeps only
 * classes it finds in the code, so a name put together at run time would lose its colour.
 */
export const SECTION_TONES = ['is-teal', 'is-blue', 'is-violet', 'is-orange', 'is-rose', 'is-sky'] as const
export const toneOf = (module: string) => SECTION_TONES[Math.max(0, MODULES.findIndex((m) => m.label === module)) % SECTION_TONES.length]

export const LAYOUT_KEY = ['/home/layout'] as const

export function useLayoutFeed() {
  return useQuery({ queryKey: LAYOUT_KEY, queryFn: () => api<LayoutFeed>('/home/layout/'), staleTime: 60_000 })
}

/** The layout in force for this user: their own, else the organisation's, else the built-in one. */
export function effectiveLayout(feed: LayoutFeed | undefined): { layout: LayoutSection[]; source: 'mine' | 'company' | 'default' } {
  if (feed?.mine) return { layout: groupByModule(feed.mine), source: 'mine' }
  if (feed?.company.length) return { layout: groupByModule(feed.company), source: 'company' }
  return { layout: DEFAULT_LAYOUT, source: 'default' }
}

/** Cards that are another way into a menu screen (the debit note, say), by the screen they open: offered next to it. */
export const EXTRA_CARDS: Record<string, string[]> = Object.entries(CARDS).reduce<Record<string, string[]>>((acc, [code, c]) => {
  if (c.of) (acc[c.of] ??= []).push(code)
  return acc
}, {})
