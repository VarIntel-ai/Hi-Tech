/**
 * Shape of GET /api/home/. A section is present only when the signed-in user may see that module.
 * The server sends numbers and names; every sentence on the screen is built in story.ts.
 */

export type Tone = 'error' | 'warning' | 'information'

export type AttentionKey =
  | 'jw_over_limit' | 'jw_near_limit' | 'einvoice_failed' | 'einvoice_pending' | 'despatch_due' | 'ewb_missing' | 'ewb_expiring'
  | 'qc_hold' | 'qc_pending' | 'payments_late' | 'stock_low' | 'packed_unbilled' | 'gate_open' | 'jw_receipt_auth' | 'mrn_auth'
  | 'incoming_qc' | 'draft_invoices' | 'wo_approval' | 'po_approval' | 'mrn_unbilled' | 'pdc_due'

/** One row of "Needs attention". Rows arrive most pressing first; `info` holds what the sentence needs. */
export interface AttentionItem {
  key: AttentionKey | (string & {})
  /** Plain name of the row, used when no sentence is known for the key. */
  label: string
  count: number
  tone: Tone
  to: string
  info: {
    name?: string
    days?: number
    days_left?: number
    limit?: number
    customers?: number
    late?: number
    old?: number
    /** Chemicals that have run out (stock_low). */
    out?: number
    /** The same customer already has the red row above (jw_near_limit). */
    again?: boolean
  }
}

export interface SalesDay {
  date: string
  value: string
  count: number
}

export interface SalesSection {
  today: { value: string; count: number }
  /** The last day before today with a bill, for the morning before today's first bill. */
  last_day: SalesDay | null
  month: { value: string; count: number }
  /** Last month up to the same day of the month. */
  prev_month_to_date: { value: string }
  /** The last 30 days, oldest first, ending today. */
  daily: SalesDay[]
}

export interface LatePayments {
  parties: number
  worst: { party: number; name: string; amount: string } | null
}

export interface OpenSide {
  total: string
  /** The part of `total` that is past its due date. */
  overdue: string
  due_this_week: string
  late: LatePayments
}

export interface MoneySection {
  /** Bank and cash together; absent when the user may not see the books. */
  total?: string
  bank?: string
  cash?: string
  accounts?: number
  /** Closing balance of bank and cash on each of the last 30 days, ending today. */
  daily?: { date: string; balance: string }[]
  receivable?: OpenSide
  payable?: OpenSide
}

export interface FlaggedCustomer {
  party: number
  name: string
  /** Age of this customer's oldest open challan. */
  days: number
  /** Days until that challan reaches the limit; negative once it is past it. */
  days_left: number
  /** Challans at or past the warning age. */
  challans: number
  /** Of those, how many are past the limit. */
  over: number
}

export interface PartsMovement {
  received_qty: string
  returned_qty: string
}

export interface JobWorkSection {
  /** Open challans (one per receipt, however many part lines it has). */
  challans: number
  customers: number
  over_limit: number
  near_limit: number
  customers_over: number
  worst_over: { name: string; days: number } | null
  nearest: { name: string; days_left: number } | null
  /** Challans younger than the warning age: only counted, never named. */
  calm: { challans: number; newest_days: number; oldest_days: number } | null
  /** Customers with a challan at or past the warning age, oldest first (a few at most). */
  flagged: FlaggedCustomer[]
  flagged_more: number
  limit_days: number
  warn_days: number
  /** GST unit code ("NOS", "KGS") when every recent quantity shares it; null when units are mixed. */
  unit: string | null
  today: PartsMovement
  last_day: (PartsMovement & { date: string }) | null
}

export interface DespatchSection {
  /** As in JobWorkSection: the one unit of the month's schedule, or null. */
  unit: string | null
  month: number
  day: number
  days_in_month: number
  scheduled: string
  despatched: string
  achieved_pct: string | null
  /** Share of the month's quantity that was due by today. */
  due_pct: string | null
  /** True when `due_pct` comes from day-wise quantities, false when it is only the days of the month gone by. */
  daywise: boolean
  customers: number
  /** The customer with the biggest gap between what was due by today and what has been sent. */
  behind: { party: number; name: string } | null
}

export interface MadeDay {
  made: string
  rejected: string
}

export interface ProductionSection {
  /** As in JobWorkSection: the one unit of everything processed lately, or null. */
  unit: string | null
  today: MadeDay
  last_day: (MadeDay & { date: string }) | null
  month: MadeDay & { rej_pct: string | null }
  top_reason: string | null
  /** The last 14 days, oldest first, ending today. */
  series: (MadeDay & { date: string })[]
}

export interface LowStockRow {
  item: number
  code: string
  name: string
  uom: string
  uom_name: string
  balance: string
  reorder_level: string
  pct: string
}

export interface StockSection {
  /** Items that have a minimum level set. */
  configured: number
  low: LowStockRow[]
  low_count: number
  /** How many of the low ones have nothing left. */
  out_count: number
}

export interface HomeData {
  generated_at: string
  today: string
  fy: { start: string; name: string }
  attention: AttentionItem[]
  sales?: SalesSection
  money?: MoneySection
  jobwork?: JobWorkSection
  despatch?: DespatchSection
  production?: ProductionSection
  stock?: StockSection
}

export interface SearchHit {
  kind: string
  label: string
  sub: string
  to: string
}
