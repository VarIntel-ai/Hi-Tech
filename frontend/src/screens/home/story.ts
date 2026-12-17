/**
 * Every sentence on the home screen is built here, by plain rules, from the numbers and names the server sends.
 * Nothing in this file touches React or the browser, so the wording can be tested on its own (story.test.ts).
 *
 * House style: the shortest line that anyone in the office can read in one go. A label and its figure
 * ("Overdue: ₹3,16,259.", "Stock: 77 kg. Minimum: 108 kg.") or one short sentence in ordinary business words
 * (overdue, pending, received, despatched, returned, stock). Full Indian rupee figures, units spelt out, no codes.
 */
import type { AttentionItem, CustomersSection, CustomerStock, JobWorkSection, LowStockRow, MoneySection, OpenSide, ProductionSection, SalesSection } from './types'

/* ------------------------------------------------------------------ numbers */

export const num = (v: string | number | null | undefined) => Number(v ?? 0) || 0

/** ₹32,74,918: whole rupees with Indian grouping. */
export const rupees = (n: number) => `${n < 0 ? '-' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`

/** 1,50,162: a whole quantity with Indian grouping. */
export const whole = (n: number) => Math.round(n).toLocaleString('en-IN')

const trim = (n: number, digits: number) => String(Number(n.toFixed(digits)))

/** ₹2.2 lakh, ₹1.4 crore, ₹45,000: a round amount for use inside a sentence. */
export function roundRupees(n: number) {
  const abs = Math.abs(n)
  if (abs >= 1e7) return `₹${trim(abs / 1e7, abs >= 1e8 ? 0 : 1)} crore`
  if (abs >= 99.5e5) return '₹1 crore'
  if (abs >= 1e5) return `₹${trim(abs / 1e5, abs >= 1e6 ? 0 : 1)} lakh`
  if (abs >= 1e3) return `₹${(Math.round(abs / 1000) * 1000).toLocaleString('en-IN')}`
  return `₹${Math.round(abs)}`
}

/** ₹2.82 lakh, ₹46.1 lakh, ₹1.25 crore, ₹68,707: an amount short enough to take in at a glance (the full one is in its tooltip). */
export function shortRupees(n: number) {
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 1e7) return `${sign}₹${trim(abs / 1e7, 2)} crore`
  if (abs >= 1e5) return `${sign}₹${trim(abs / 1e5, abs >= 1e6 ? 1 : 2)} lakh`
  return `${sign}₹${Math.round(abs).toLocaleString('en-IN')}`
}

const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']

/** "Two" for small counts at the start of a sentence, digits from ten. */
export const countWord = (n: number) => (n >= 0 && n < 10 && Number.isInteger(n) ? WORDS[n]! : whole(n))

/** Singular or plural: plural(1, 'bill has', 'bills have') → "1 bill has". */
export const plural = (n: number, one: string, many: string) => `${whole(n)} ${n === 1 ? one : many}`

const UNITS: Record<string, [string, string]> = {
  KGS: ['kg', 'kg'], KG: ['kg', 'kg'], LTR: ['litre', 'litres'], LTRS: ['litre', 'litres'], L: ['litre', 'litres'],
  NOS: ['piece', 'pieces'], PCS: ['piece', 'pieces'], MTR: ['metre', 'metres'], GMS: ['gram', 'grams'], BAG: ['bag', 'bags'],
  BOX: ['box', 'boxes'], DRM: ['drum', 'drums'], CAN: ['can', 'cans'], SET: ['set', 'sets'], PKT: ['packet', 'packets'],
}

/**
 * "pieces" or "kg" for a quantity whose unit the server is sure of; an empty string when the lines mix units, so a
 * total of pieces and kilograms is never called "pieces".
 */
export function unitWord(unit: string | null | undefined, n: number) {
  const words = unit ? UNITS[unit.toUpperCase()] : undefined
  return words ? words[n === 1 ? 0 : 1] : ''
}

/** "77 kg", "128 litres": a stock quantity in whole units (or with one decimal when asked) with the unit in words. */
export function amountOf(qty: number, uomCode: string, uomName = '', decimal = false) {
  const n = Math.max(decimal ? Math.round(qty * 10) / 10 : Math.round(qty), 0)
  const unit = UNITS[uomCode.toUpperCase()]
  return `${n.toLocaleString('en-IN')} ${unit ? unit[n === 1 ? 0 : 1] : (uomName || uomCode).toLowerCase()}`
}

/** Ends a line with a full stop unless the name already ends in one ("Bluestone Fasteners Pvt. Ltd."). */
export const stop = (s: string) => (/[.…]$/.test(s) ? s : `${s}.`)

/** Long customer names are cut so a row never runs past two lines; the full name stays in the title. */
export function shortName(name: string, max = 30) {
  if (name.length <= max) return name
  const cut = name.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.&-]+$/, '')}…`
}

/* -------------------------------------------------------------------- dates */

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** A calendar date (yyyy-mm-dd) as a UTC day, so no time zone can move it. */
const utc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
export const daysBetween = (fromIso: string, toIso: string) => Math.round((utc(toIso) - utc(fromIso)) / 86_400_000)
const weekday = (iso: string) => DAYS[new Date(utc(iso)).getUTCDay()]!

export const monthName = (month: number) => MONTHS[month - 1] ?? ''
/** "Tuesday, 8 December" */
export const longDate = (iso: string) => `${weekday(iso)}, ${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`
/** "8 Dec" */
export const shortDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]!.slice(0, 3)}`
/** "Sat 5 Dec" */
export const tipDate = (iso: string) => `${weekday(iso).slice(0, 3)} ${shortDate(iso)}`

/** "Yesterday", "On Monday" or "On 28 Nov": how an earlier day is named at the start of a sentence. */
export function onDay(iso: string, todayIso: string) {
  const gap = daysBetween(iso, todayIso)
  if (gap === 1) return 'Yesterday'
  if (gap > 1 && gap < 7) return `On ${weekday(iso)}`
  return `On ${shortDate(iso)}`
}

export function greeting(hour: number) {
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
}

/* ----------------------------------------------------------------- headline */

/** The one line that says how the day stands. Red rows are "urgent", amber rows "need attention soon", the rest are only pending. */
export function headline(rows: AttentionItem[]) {
  const live = rows.filter((r) => r.count > 0)
  const urgent = live.filter((r) => r.tone === 'error').length
  if (urgent === 1) return 'One thing is urgent today.'
  if (urgent > 1) return `${countWord(urgent)} things are urgent today.`
  const soon = live.filter((r) => r.tone === 'warning').length
  if (soon === 1) return 'One thing needs attention soon.'
  if (soon > 1) return `${countWord(soon)} things need attention soon.`
  if (live.length === 1) return 'Nothing is urgent. One item is pending.'
  if (live.length > 1) return `Nothing is urgent. ${countWord(live.length)} items are pending.`
  return 'Nothing is pending right now.'
}

/* ---------------------------------------------------------- needs attention */

type Writer = (n: number, info: AttentionItem['info']) => string

const one = (n: number, single: string, many: string) => (n === 1 ? single : many.replace('{n}', whole(n)))

const SENTENCES: Record<string, Writer> = {
  jw_over_limit: (n, i) =>
    i.name && (i.customers ?? 1) <= 1
      ? `${shortName(i.name)}: stock is ${whole(i.days ?? 0)} days old. The limit is ${i.limit ?? 365} days.`
      : `Stock of ${whole(i.customers ?? n)} customers has crossed the ${i.limit ?? 365}-day limit.`,
  jw_near_limit: (n, i) => {
    const left = i.days_left ?? 0
    const when = left <= 0 ? 'today' : left === 1 ? 'within 1 day' : `within ${whole(left)} days`
    return n === 1 && i.name
      ? `${shortName(i.name)}: ${i.again ? '1 more challan' : '1 challan'} must be returned ${when}.`
      : `${whole(n)} challans are near the ${i.limit ?? 365}-day limit. The first must be returned ${when}.`
  },
  einvoice_failed: (n) => one(n, '1 e-invoice failed. Correct it and send again.', '{n} e-invoices failed. Correct them and send again.'),
  einvoice_late: (n) => one(n, '1 bill has no e-invoice after 1 hour. Check now.', '{n} bills have no e-invoice after 1 hour. Check now.'),
  despatch_due: (n, i) => {
    const late = i.late ?? 0
    if (late <= 0) return one(n, '1 delivery is due today.', '{n} deliveries are due today.')
    if (n === 1) return '1 delivery is late.'
    return late >= n ? `${whole(n)} deliveries are late.` : `${whole(n)} deliveries are pending. ${whole(late)} ${late === 1 ? 'is' : 'are'} late.`
  },
  ewb_expiring: (n) => one(n, '1 e-way bill expires today. Deliver or extend it before midnight.', '{n} e-way bills expire today. Deliver or extend them before midnight.'),
  qc_hold: (n) => one(n, '1 lot is on hold in quality check. Decision pending.', '{n} lots are on hold in quality check. Decision pending.'),
  payments_late: (n, i) => (n === 1 && i.name ? `Payment overdue from ${stop(shortName(i.name))}` : one(n, 'Payment overdue from 1 customer.', 'Payment overdue from {n} customers.')),
  stock_low: (n, i) => {
    const out = i.out ?? 0
    const critical = i.critical ?? 0
    if (out > 0) return out === 1 && i.name ? `Out of stock: ${stop(shortName(i.name))}` : one(out, '1 item is out of stock.', '{n} items are out of stock.')
    if (critical > 0) return critical === 1 && i.name ? `Very low stock: ${stop(shortName(i.name))}` : one(critical, '1 item is very low on stock.', '{n} items are very low on stock.')
    return n === 1 && i.name ? `Low stock: ${stop(shortName(i.name))}` : one(n, '1 item is low in stock.', '{n} items are low in stock.')
  },
  packed_unbilled: (n) => one(n, 'Bill pending for 1 packing list.', 'Bill pending for {n} packing lists.'),
  qc_pending: (n) => one(n, 'Quality check pending for 1 lot.', 'Quality check pending for {n} lots.'),
  gate_open: (n) => one(n, '1 load is waiting at the gate.', '{n} loads are waiting at the gate.'),
  jw_receipt_auth: (n) => one(n, 'Approval pending for 1 job work receipt.', 'Approval pending for {n} job work receipts.'),
  mrn_auth: (n) => one(n, 'Approval pending for 1 purchase receipt.', 'Approval pending for {n} purchase receipts.'),
  incoming_qc: (n) => one(n, 'Quality check pending for 1 purchase.', 'Quality check pending for {n} purchases.'),
  draft_invoices: (n) => one(n, '1 bill is saved as draft.', '{n} bills are saved as draft.'),
  wo_approval: (n) => one(n, 'Approval pending for 1 work order.', 'Approval pending for {n} work orders.'),
  po_approval: (n) => one(n, 'Approval pending for 1 purchase order.', 'Approval pending for {n} purchase orders.'),
  order_auth: (n) => one(n, 'Authorisation pending for 1 customer order.', 'Authorisation pending for {n} customer orders.'),
  item_auth: (n) => one(n, 'Authorisation pending for 1 new item.', 'Authorisation pending for {n} new items.'),
  party_auth: (n) => one(n, 'Approval pending for 1 account.', 'Approval pending for {n} accounts.'),
  mrn_unbilled: (n) => one(n, "Supplier's bill pending for 1 purchase.", "Supplier's bill pending for {n} purchases."),
  pdc_due: (n) => one(n, '1 cheque is due this week.', '{n} cheques are due this week.'),
}

/** One row of "Needs attention" as a sentence. An unknown kind of row falls back to its plain name and count. */
export function attentionSentence(item: AttentionItem) {
  const write = SENTENCES[item.key]
  return write ? write(item.count, item.info ?? {}) : `${item.label}: ${whole(item.count)}.`
}

/** What a screen reader says before the sentence, since the colour of the icon cannot be heard. */
export const toneWord = (tone: AttentionItem['tone']) => (tone === 'error' ? 'Urgent' : tone === 'warning' ? 'Soon' : 'To do')

/* -------------------------------------------------------------------- money */

/** "Increased by ₹2.2 lakh since 9 Nov." from the first and last closing balance. */
export function balanceTrend(daily: MoneySection['daily']) {
  if (!daily || daily.length < 2) return null
  const change = num(daily[daily.length - 1]!.balance) - num(daily[0]!.balance)
  const since = shortDate(daily[0]!.date)
  if (Math.abs(change) < 1000) return `No change since ${since}.`
  return `${change > 0 ? 'Increased' : 'Decreased'} by ${roundRupees(change)} since ${since}.`
}

/** What is said under "Customers have to pay us" / "We have to pay suppliers". */
export function lateLine(side: OpenSide, who: 'customers' | 'suppliers') {
  const late = num(side.overdue)
  if (late <= 0) {
    if (num(side.total) <= 0) return who === 'customers' ? 'No payment pending from customers.' : 'No payment pending to suppliers.'
    return 'No overdue payment.'
  }
  const worst = side.late.worst
  if (!worst) return `Overdue: ${rupees(late)}.`
  const name = stop(shortName(worst.name))
  const to = who === 'customers' ? 'from' : 'to'
  if (side.late.parties === 1) return `Overdue: ${rupees(late)}, all ${to} ${name}`
  return `Overdue: ${rupees(late)}. Highest ${to} ${name}`
}

/* -------------------------------------------------------------------- sales */

/** "₹10,746 more than the same days last month (3% higher)." */
export function salesCompare(sales: SalesSection) {
  const now = num(sales.month.value)
  const before = num(sales.prev_month_to_date.value)
  if (now <= 0) return 'No sales yet this month.'
  if (before <= 0) return null
  const diff = now - before
  const pct = Math.round((diff / before) * 100)
  if (Math.abs(diff) < 1000) return 'Same as the same days last month.'
  const amount = `${roundRupees(diff)} ${diff > 0 ? 'more' : 'less'} than the same days last month`
  if (pct === 0) return `${amount}.`
  if (pct > 300) return `${amount} (much higher).`
  return `${amount} (${Math.abs(pct)}% ${pct > 0 ? 'higher' : 'lower'}).`
}

/** "3% above last month" (against the same days of last month), for the small chip under the month's sales. */
export function salesChange(sales: SalesSection): { text: string; up: boolean | null } | null {
  const now = num(sales.month.value)
  const before = num(sales.prev_month_to_date.value)
  if (now <= 0 || before <= 0) return null
  const pct = Math.round(((now - before) / before) * 100)
  if (pct === 0) return { text: 'Same as last month', up: null }
  if (pct > 300) return { text: 'Much above last month', up: true }
  return { text: `${Math.abs(pct)}% ${pct > 0 ? 'above' : 'below'} last month`, up: pct > 0 }
}

/** Today's billing, or the last working day's before today's first bill. */
export function salesToday(sales: SalesSection, todayIso: string) {
  const today = num(sales.today.value)
  if (today > 0) {
    const best = sales.daily.every((d) => num(d.value) <= today) && sales.daily.filter((d) => num(d.value) > 0).length > 1
    return best ? `Today's sales: ${rupees(today)} (highest in ${sales.daily.length} days).` : `Today's sales: ${rupees(today)}.`
  }
  if (sales.last_day) return `No sales yet today. ${onDay(sales.last_day.date, todayIso)}: ${rupees(num(sales.last_day.value))}.`
  return 'No sales yet today.'
}

/* ----------------------------------------------------------- customer stock */

/** "16 challans from 6 customers" */
export function partsCount(jw: JobWorkSection) {
  if (jw.challans === 0) return 'No customer stock with us right now.'
  return `${plural(jw.challans, 'challan', 'challans')} from ${plural(jw.customers, 'customer', 'customers')}`
}

/** One line on how the open challans stand against the day limit. */
export function partsStatus(jw: JobWorkSection) {
  if (jw.challans === 0) return null
  const limit = jw.limit_days
  if (jw.over_limit > 0) {
    const over = `${plural(jw.over_limit, 'challan has', 'challans have')} crossed the ${limit}-day limit.`
    return jw.near_limit > 0 ? `${over} ${whole(jw.near_limit)} more ${jw.near_limit === 1 ? 'is' : 'are'} near the limit.` : over
  }
  if (jw.near_limit > 0) return `${plural(jw.near_limit, 'challan is', 'challans are')} near the ${limit}-day limit.`
  return `All stock is within the ${limit}-day limit.`
}

/** "14 challans received in the last 8 days": the label of the calm bar on the day line. */
export function calmLabel(calm: NonNullable<JobWorkSection['calm']>) {
  const n = plural(calm.challans, 'challan', 'challans')
  if (calm.oldest_days <= 0) return `${n} received today`
  if (calm.challans === 1) return `1 challan received ${plural(calm.oldest_days, 'day', 'days')} ago`
  return `${n} received in the last ${plural(calm.oldest_days, 'day', 'days')}`
}

/** "381 days old, 16 days over the limit" / "349 days old, return within 16 days" */
export function flaggedLine(days: number, daysLeft: number) {
  const old = `${plural(days, 'day', 'days')} old`
  if (daysLeft < 0) return `${old}, ${plural(-daysLeft, 'day', 'days')} over the limit`
  if (daysLeft === 0) return `${old}, return today`
  return `${old}, return within ${plural(daysLeft, 'day', 'days')}`
}

/** "Today: 52,220 pieces received, 38,904 processed, 7,754 returned." with a last-working-day form for the morning. */
export function movement(jw: JobWorkSection, production: ProductionSection | undefined, todayIso: string) {
  // Only what really moved is said: "0 received" is noise. The unit is named once, and again only if it changes.
  // When any figure adds up mixed units, no unit is named at all, so a bare number is never read as "pieces".
  const say = (lead: string, came: number, made: number, went: number) => {
    const parts: [number, string | null | undefined, string][] = [[came, jw.unit, 'received'], [made, production?.unit, 'processed'], [went, jw.unit, 'returned']]
    const shown = parts.filter(([n]) => n > 0)
    if (!shown.length) return ''
    const mixed = shown.some(([, unit]) => !unitWord(unit, 2))
    let named: string | null | undefined
    const moved = shown.map(([n, unit, verb]) => {
      const word = !mixed && unit !== named ? unitWord(unit, n) : ''
      named = unit
      return `${whole(n)} ${word ? `${word} ` : ''}${verb}`
    })
    return `${lead}: ${moved.join(', ')}.`
  }
  const qty = (v: string | number | null | undefined) => Math.round(num(v))
  const came = qty(jw.today.received_qty)
  const went = qty(jw.today.returned_qty)
  const made = production ? qty(production.today.made) : 0
  if (came > 0 || went > 0 || made > 0) return say('Today', came, made, went)
  if (!jw.last_day) return 'No movement yet today.'
  const day = jw.last_day.date
  const madeThen = production ? (production.last_day?.date === day ? qty(production.last_day.made) : qty(production.series.find((d) => d.date === day)?.made)) : 0
  return `No movement yet today. ${say(onDay(day, todayIso), qty(jw.last_day.received_qty), madeThen, qty(jw.last_day.returned_qty))}`.trim()
}

/* ------------------------------------------------------------------- target */

export type TargetState = 'met' | 'behind' | 'on_track'

export interface TargetView {
  target: number
  done: number
  /** Share of the target billed so far, and the share that was due by now (the days of the month gone by). */
  donePct: number
  duePct: number
  /** What the month comes to if billing goes on at the pace so far; null before the month has a day behind it. */
  pace: number | null
  state: TargetState
}

/**
 * Where this month's sales stand against the target. Behind only when clearly short (three points of grace).
 * Today counts as a day gone by only once it has a bill: first thing in the morning the month so far is the days
 * before today, or a plant billing exactly at the target's pace would read "Behind target" every morning.
 */
export function salesTarget(sales: SalesSection): TargetView | null {
  const t = sales.target
  if (!t || num(t.value) <= 0) return null
  const target = num(t.value)
  const done = num(sales.month.value)
  const gone = num(sales.today.value) > 0 ? t.day : t.day - 1
  const donePct = (done * 100) / target
  const duePct = (gone * 100) / t.days_in_month
  const pace = gone > 0 ? (done / gone) * t.days_in_month : null
  const state: TargetState = donePct >= 100 ? 'met' : donePct < duePct - 3 ? 'behind' : 'on_track'
  return { target, done, donePct, duePct, pace, state }
}

/** "28%", never rounded up to a target not yet met ("100%" at 99.6%), and "Under 1%" rather than "0%" once there are sales. */
export function targetPct(v: TargetView) {
  if (v.donePct > 0 && v.donePct < 1) return 'Under 1%'
  return `${Math.floor(v.donePct)}%`
}

export const TARGET_WORDS: Record<TargetState, string> = { met: 'Target achieved', behind: 'Behind target', on_track: 'On track' }

/** "Target: ₹8,40,000 (average of the last 3 months, ₹7,50,000, plus 12% growth on last year)." */
export function targetBasis(sales: SalesSection) {
  const t = sales.target
  if (!t) return ''
  const months = t.months.length
  const span = months === 1 ? 'last month' : `average of the last ${months} months`
  const g = t.growth_pct == null ? null : num(t.growth_pct)
  const growth = g == null ? '' : g >= 0 ? `, plus ${Math.abs(g)}% growth on last year` : `, less ${Math.abs(g)}% drop on last year`
  const basis = g == null ? span : `${span}, ${rupees(num(t.average))}${growth}`
  return `Target: ${rupees(num(t.value))} (${basis}).`
}

/** "At this pace: ₹7.9 lakh by 31 Dec." or, once the target is reached, what came on top of it. Empty on the 1st before any bill. */
export function targetPace(v: TargetView, monthEndIso: string) {
  if (v.state === 'met') return v.done > v.target ? `${roundRupees(v.done - v.target)} above target so far.` : 'Target reached.'
  return v.pace === null ? '' : `At this pace: ${roundRupees(v.pace)} by ${shortDate(monthEndIso)}.`
}

/* ----------------------------------------------------------------- rejected */

/** "3,440 pieces rejected, worth ₹12,450." */
export function rejectedWorth(qty: number, value: number, unit?: string | null) {
  const word = unitWord(unit, qty)
  const amount = `${whole(qty)}${word ? ` ${word}` : ''} rejected`
  return value > 0 ? `${amount}, worth ${rupees(value)}.` : `${amount}.`
}

/** "About 2 out of every 100 pieces." (or "kg"; no unit word when the plant mixes units) */
export function rejectedLine(pct: number, unit?: string | null) {
  if (pct <= 0) return 'No rejection this month.'
  const of = (per: number) => `out of every ${per}${unitWord(unit, per) ? ` ${unitWord(unit, per)}` : ''}.`
  if (pct < 0.5) return `Less than 1 ${of(200)}`
  const n = Math.round(pct)
  return n < 1 ? `Less than 1 ${of(100)}` : `About ${n} ${of(100)}`
}

/* ---------------------------------------------------------- customer stock */

/** "Value ₹12,34,567", "18 items", "52,220 pieces": what all open challans add up to. */
export function stockQty(jw: JobWorkSection) {
  const n = num(jw.stock.qty)
  const word = unitWord(jw.stock.unit, n)
  return `${whole(n)}${word ? ` ${word}` : ''}`
}

/** One customer's row: "2 challans", "660 pieces" (unit only when the plant's parts share one), "381 days". */
export function customerStockQty(c: CustomerStock, unit: string | null) {
  const n = num(c.qty)
  const word = unitWord(unit, n)
  return `${whole(n)}${word ? ` ${word}` : ''}`
}

/** What is said about the oldest challan of a customer: "381 days (over limit)", "349 days (return in 16 days)". */
export function customerStockAge(c: CustomerStock, warn: number) {
  const days = plural(c.days, 'day', 'days')
  if (c.days_left < 0) return `${days} (over limit)`
  if (c.days >= warn) return c.days_left === 0 ? `${days} (return today)` : `${days} (return in ${plural(c.days_left, 'day', 'days')})`
  return days
}

/* -------------------------------------------------------------- customers */

/** "No order in the last 3 months." (under the "3 of 20 customers" figure), or the all-clear sentence. */
export function quietLine(c: CustomersSection) {
  const months = Math.round(c.quiet_days / 30)
  if (c.active === 0) return 'No customer has ordered in the last year.'
  if (c.quiet === 0) return c.active === 1 ? `The 1 customer ordered in the last ${months} months.` : `All ${whole(c.active)} customers ordered in the last ${months} months.`
  // Shown under the big "1 of 6 customers" figure, so it does not repeat the count.
  return `No order in the last ${months} months.`
}

/** "Last order: 12 Aug (118 days ago)" */
export const lastOrder = (iso: string, days: number) => `Last order: ${shortDate(iso)} (${plural(days, 'day', 'days')} ago)`

/* -------------------------------------------------------------------- stock */

/** "Stock: 77 kg. Minimum: 108 kg." */
export function stockLine(row: LowStockRow) {
  const left = Math.max(num(row.balance), 0)
  const min = num(row.reorder_level)
  // Whole units, unless rounding would hide that the item is low ("108 kg" against a minimum of 108 kg) or make a little look like none.
  const fine = left > 0 && (Math.round(left) === 0 || Math.round(left) >= Math.round(min))
  const minimum = `Minimum: ${amountOf(min, row.uom, row.uom_name)}.`
  return left > 0 ? `Stock: ${amountOf(left, row.uom, row.uom_name, fine)}. ${minimum}` : `Out of stock. ${minimum}`
}

/* -------------------------------------------------------------- summary */

/** The chips under the greeting: how many rows of "Needs attention" are urgent, due soon, or routine. */
export function attentionTally(items: AttentionItem[]) {
  const live = items.filter((i) => i.count > 0)
  const n = (tone: AttentionItem['tone']) => live.filter((i) => i.tone === tone).length
  return [
    { tone: 'error' as const, count: n('error'), text: `${n('error')} urgent` },
    { tone: 'warning' as const, count: n('warning'), text: `${n('warning')} due soon` },
    { tone: 'information' as const, count: n('information'), text: `${n('information')} to do` },
  ].filter((c) => c.count > 0)
}
