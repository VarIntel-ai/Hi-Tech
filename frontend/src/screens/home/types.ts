/**
 * Shape of GET /api/home/. A section is present only when the signed-in user may see that module.
 * The server sends numbers and names; every sentence on the screen is built in story.ts.
 */

export type Tone = 'error' | 'warning' | 'information'

export type AttentionKey =
  | 'jw_over_limit' | 'jw_near_limit' | 'einvoice_failed' | 'einvoice_late' | 'despatch_due' | 'ewb_expiring'
  | 'qc_hold' | 'qc_pending' | 'payments_late' | 'stock_low' | 'packed_unbilled' | 'gate_open' | 'jw_receipt_auth' | 'mrn_auth'
  | 'incoming_qc' | 'draft_invoices' | 'wo_approval' | 'po_approval' | 'mrn_unbilled' | 'pdc_due'
  | 'item_auth' | 'party_auth' | 'order_auth'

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
    /** Items that have run out (stock_low). */
    out?: number
    /** Items below 40% of their minimum, or out (stock_low). */
    critical?: number
    /** The same customer already has the red row above (jw_near_limit). */
    again?: boolean
  }
}

export interface SalesDay {
  date: string
  value: string
  count: number
}

/** This month's sales target, worked out so nobody has to enter one: the average of the last 3 months, grown by the
 *  year-on-year growth of those months. */
export interface SalesTarget {
  value: string
  /** The plain average of the months below. */
  average: string
  /** How much those months grew on the same months a year earlier, in %; null without a year of history. */
  growth_pct: string | null
  /** The months it was worked out from, latest first, with the same month a year earlier (null without one). */
  months: { month: string; value: string; last_year: string | null }[]
  day: number
  days_in_month: number
}

export interface SalesSection {
  /** Null when there is no earlier month of sales to work a target out from. */
  target: SalesTarget | null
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

/** One customer's parts still in the plant. */
export interface CustomerStock {
  party: number
  name: string
  challans: number
  qty: string
  /** Value of the parts as written on the customer's challans. */
  value: string
  /** Age of the oldest open challan. */
  days: number
  days_left: number
  /** Challans past the limit, and between the warning day and the limit. */
  over: number
  near: number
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
  /** What all open challans add up to. `unit` is set only when every part is counted in the same unit. */
  stock: { qty: string; value: string; items: number; unit: string | null }
  /** Customers with parts here, biggest value first (a few at most). */
  by_customer: CustomerStock[]
  by_customer_more: number
  limit_days: number
  warn_days: number
  /** GST unit code ("NOS", "KGS") when every recent quantity shares it; null when units are mixed. */
  unit: string | null
  today: PartsMovement
  last_day: (PartsMovement & { date: string }) | null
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
  /** The month so far, in pieces and in rupees (each part at the rate it is billed at). */
  /** The rupee figures are null when some part made has no price anywhere (it would count as 0 and hide its rejection). */
  month: MadeDay & { rej_pct: string | null; made_value: string | null; rejected_value: string | null; rej_value_pct: string | null }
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
  /** Who it was last bought from (with their email) and how much was ordered then. */
  supplier: { id: number; name: string; email: string; qty: string } | null
  /** The last order sent from the dashboard. */
  ordered: { at: string; qty: string; to: string } | null
}

export interface StockSection {
  /** Items that have a minimum level set. */
  configured: number
  low: LowStockRow[]
  low_count: number
  /** How many of the low ones have nothing left. */
  out_count: number
  /** How many are below `critical_pct` % of their minimum (out included): their bars glow red. */
  critical_count: number
  critical_pct: number
}

/** Customers who ordered in the last year but not in the last `quiet_days`. */
export interface CustomersSection {
  active: number
  quiet: number
  quiet_pct: string | null
  quiet_days: number
  rows: { party: number; name: string; last: string; days: number; billed: string }[]
  more: number
}

export interface HomeData {
  generated_at: string
  today: string
  fy: { start: string; name: string }
  attention: AttentionItem[]
  sales?: SalesSection
  money?: MoneySection
  jobwork?: JobWorkSection
  production?: ProductionSection
  stock?: StockSection
  customers?: CustomersSection
  finance?: FinanceSection
  billing?: BillingSection
}

/** The billing desk: bills made, and what is waiting for the person who makes them. Sent to whoever may make bills. */
export interface BillingSection {
  today: { value: string; count: number; mine: number }
  last_day: { date: string; value: string; count: number } | null
  month: { value: string; count: number }
  daily: { date: string; value: string; count: number }[]
  drafts: { count: number; rows: { id: number; date: string; party: string; value: string; updated_at: string }[] }
  packed: { count: number; customers: number; rows: { id: number; number: string; date: string; party: string; lines: number; qty: string }[] }
  recent: { id: number; number: string; date: string; party: string; value: string; job_work: boolean; einvoice: string | null; ewb: boolean }[]
  einvoice?: { failed: number; waiting: number; late: number; done_today: number }
  ewb_missing?: number
}

/** The month in money: who paid (and for which bills), what was paid out, cheques coming up, bills falling due. */
export interface FinanceSection {
  month_start: string
  month_end: string
  received?: {
    total: string
    customers: { party: number; name: string; amount: string; last: string | null; bills: string[]; bills_more: number }[]
    more: number
  }
  paid_out?: string
  cheques?: { rows: { id: number; kind: string; date: string; name: string; amount: string; incoming: boolean; cheque_no: string }[]; count: number; in: string; out: string }
  due?: {
    from_customers: { total: string; bills: number }
    to_suppliers: { total: string; bills: number }
    next: { party: number; name: string; number: string; date: string; amount: string }[]
    late: { total: string; parties: number }
  }
}

export interface SearchHit {
  kind: string
  label: string
  sub: string
  to: string
}
