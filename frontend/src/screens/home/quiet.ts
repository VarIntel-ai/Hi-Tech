/**
 * Which sections of the home screen have nothing to say yet, and the one line each gets instead of a card.
 * A new company, or a month that has only just begun, then reads as a short tidy list and not as rows of zeros.
 * Nothing here touches React or the browser.
 */
import { num, partsCount, quietLine, salesTarget } from './story'
import type { CustomersSection, FinanceSection, HomeData, JobWorkSection, ProductionSection, SalesSection, StockSection } from './types'

/** One line that stands in for a section with nothing to show. `good` marks a line that is good news, not just "nothing yet". */
export interface QuietRow {
  key: string
  name: string
  text: string
  good: boolean
  to: string
  link: string
}

/** No bill in the month or in the days drawn on the chart, and no target to measure against. */
export const salesIdle = (s: SalesSection) => num(s.month.value) <= 0 && !s.daily.some((d) => num(d.value) > 0) && !salesTarget(s)

/** Nothing came in, nothing went out and nothing is due. */
export function financeIdle(f: FinanceSection) {
  const received = !f.received || (num(f.received.total) <= 0 && f.received.customers.length === 0)
  const cheques = !f.cheques || (f.cheques.count <= 0 && f.cheques.rows.length === 0)
  const due = !f.due || (num(f.due.from_customers.total) <= 0 && num(f.due.to_suppliers.total) <= 0 && f.due.next.length === 0 && num(f.due.late.total) <= 0)
  return received && num(f.paid_out) <= 0 && cheques && due
}

/** No customer's parts in the plant and none moved today or on any earlier day. */
export const jobworkIdle = (jw: JobWorkSection) =>
  jw.challans === 0 && num(jw.today.received_qty) <= 0 && num(jw.today.returned_qty) <= 0 && !jw.last_day

/** Nothing processed this month or on any day the server sent. */
export const productionIdle = (p: ProductionSection) =>
  num(p.month.made) <= 0 && num(p.today.made) <= 0 && !p.last_day && !p.series.some((d) => num(d.made) > 0)

export const stockIdle = (s: StockSection) => s.low.length === 0
export const customersIdle = (c: CustomersSection) => c.quiet === 0

/** The quiet lines for every section the user may see that has nothing to show, in the order of the page. */
export function quietRows(d: HomeData): QuietRow[] {
  const rows: QuietRow[] = []
  if (d.sales && salesIdle(d.sales)) {
    rows.push({ key: 'sales', name: 'Sales', text: 'No sales yet this month. The target is set after a full month of sales.', good: false, to: '/reports/sales-register', link: 'All sales' })
  }
  if (d.finance && financeIdle(d.finance)) {
    rows.push({ key: 'money', name: 'Money', text: 'No receipts, payments or dues yet this month.', good: false, to: '/reports/outstanding', link: 'Outstanding' })
  }
  if (d.jobwork && jobworkIdle(d.jobwork)) {
    rows.push({ key: 'jobwork', name: 'Customer stock', text: partsCount(d.jobwork), good: false, to: '/gate/pending-challans', link: 'Challans' })
  }
  if (d.production && productionIdle(d.production)) {
    rows.push({ key: 'production', name: 'Production', text: 'No production yet this month.', good: false, to: '/production/register', link: 'Register' })
  }
  if (d.stock && stockIdle(d.stock)) {
    const set = d.stock.configured > 0
    rows.push({ key: 'stock', name: 'Stock', text: set ? 'All items are above minimum stock.' : 'Minimum stock is not set for any item.', good: set, to: '/reports/stock', link: 'All stock' })
  }
  if (d.customers && customersIdle(d.customers)) {
    rows.push({ key: 'customers', name: 'Customers', text: quietLine(d.customers), good: d.customers.active > 0, to: '/reports/sales-register', link: 'All sales' })
  }
  return rows
}

/** True when the user may see none of the page's sections (only, perhaps, the attention list). */
export const nothingShown = (d: HomeData) => !d.sales && !d.jobwork && !d.production && !d.stock && !d.customers && !d.finance && !d.billing

/** A company that has not started: every section the user may see is quiet, none brings good news, and nothing needs doing. */
export function isFresh(d: HomeData) {
  if (nothingShown(d) || d.attention.some((i) => i.count > 0)) return false
  const b = d.billing
  if (b && (b.recent.length || b.drafts.count || b.packed.count)) return false
  const sections = [d.sales, d.finance, d.jobwork, d.production, d.stock, d.customers].filter(Boolean).length
  const rows = quietRows(d)
  return rows.length === sections && rows.every((r) => !r.good)
}
