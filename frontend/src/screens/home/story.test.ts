/** Wording tests: run with `npm test` (node --test, no extra packages). */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  amountOf, attentionSentence, balanceTrend, calmLabel, countWord, flaggedLine, headline, lateLine, longDate, movement, onDay, partsCount, partsStatus,
  flaggedMore, rejectedLine, roundRupees, rupees, salesCompare, salesToday, shortName, stockLine, targetBehind, targetLine, targetState,
} from './story.ts'
import type { AttentionItem, DespatchSection, JobWorkSection, OpenSide, ProductionSection, SalesSection } from './types.ts'

const row = (key: string, count: number, tone: AttentionItem['tone'] = 'warning', info: AttentionItem['info'] = {}): AttentionItem => ({ key, label: key, count, tone, to: '/', info })

test('numbers and units', () => {
  assert.equal(rupees(3274917.94), '₹32,74,918')
  assert.equal(roundRupees(216891), '₹2.2 lakh')
  assert.equal(roundRupees(200000), '₹2 lakh')
  assert.equal(roundRupees(14_300_000), '₹1.4 crore')
  assert.equal(roundRupees(45_400), '₹45,000')
  assert.equal(roundRupees(9_960_000), '₹1 crore')
  assert.equal(roundRupees(9_940_000), '₹99 lakh')
  assert.equal(countWord(4), 'Four')
  assert.equal(countWord(12), '12')
  assert.equal(amountOf(76.553, 'KGS', 'Kilograms'), '77 kg')
  assert.equal(amountOf(127.89, 'LTR', 'Litres'), '128 litres')
  assert.equal(amountOf(1, 'LTR'), '1 litre')
  assert.equal(amountOf(3, 'ROL', 'Rolls'), '3 rolls')
  assert.equal(shortName('Orion Two-Wheeler Components'), 'Orion Two-Wheeler Components')
  assert.equal(shortName('Shree Balaji Precision Auto Components Private Limited'), 'Shree Balaji Precision Auto…')
})

test('dates', () => {
  assert.equal(longDate('2026-12-08'), 'Tuesday, 8 December')
  assert.equal(onDay('2026-12-07', '2026-12-08'), 'Yesterday')
  assert.equal(onDay('2026-12-05', '2026-12-08'), 'On Saturday')
  assert.equal(onDay('2026-11-28', '2026-12-08'), 'On 28 Nov')
})

test('headline counts only the red rows as urgent', () => {
  assert.equal(headline([row('a', 1, 'error'), row('b', 2, 'error'), row('c', 3)]), 'Two things are urgent today.')
  assert.equal(headline([row('a', 1, 'error'), row('c', 3)]), 'One thing is urgent today.')
  assert.equal(headline([row('a', 0, 'error'), row('c', 3), row('d', 1, 'information')]), 'One thing needs attention soon.')
  assert.equal(headline([row('c', 3), row('e', 1), row('d', 1, 'information')]), 'Two things need attention soon.')
  assert.equal(headline([row('c', 3, 'information')]), 'Nothing is urgent. One item is pending.')
  assert.equal(headline([row('c', 3, 'information'), row('d', 1, 'information')]), 'Nothing is urgent. Two items are pending.')
  assert.equal(headline([row('a', 0, 'error')]), 'Nothing is pending right now.')
})

test('attention rows read as sentences, singular and plural', () => {
  assert.equal(attentionSentence(row('jw_over_limit', 1, 'error', { name: 'Pinewood Tractor Parts', days: 196, limit: 180, customers: 1 })),
    'Pinewood Tractor Parts: stock is 196 days old. The limit is 180 days.')
  assert.equal(attentionSentence(row('jw_over_limit', 5, 'error', { name: 'Pinewood Tractor Parts', days: 196, limit: 180, customers: 3 })),
    'Stock of 3 customers has crossed the 180-day limit.')
  assert.equal(attentionSentence(row('jw_near_limit', 1, 'warning', { name: 'Pinewood Tractor Parts', days_left: 17, limit: 180 })), 'Pinewood Tractor Parts: 1 challan must be returned within 17 days.')
  assert.equal(attentionSentence(row('jw_near_limit', 1, 'warning', { name: 'Pinewood Tractor Parts', days_left: 16, limit: 365, again: true })), 'Pinewood Tractor Parts: 1 more challan must be returned within 16 days.')
  assert.equal(attentionSentence(row('payments_late', 2, 'warning', { name: 'Orion Two-Wheeler Components' })), 'Payment overdue from 2 customers.')
  assert.equal(attentionSentence(row('payments_late', 1, 'warning', { name: 'Orion Two-Wheeler Components' })), 'Payment overdue from Orion Two-Wheeler Components.')
  assert.equal(attentionSentence(row('stock_low', 2, 'warning', { name: 'Zinc brightener ZB-200', out: 0 })), '2 items are low in stock.')
  assert.equal(attentionSentence(row('stock_low', 3, 'error', { name: 'Zinc brightener ZB-200', out: 1 })), 'Out of stock: Zinc brightener ZB-200.')
  assert.equal(attentionSentence(row('stock_low', 3, 'error', { name: 'Zinc brightener ZB-200', out: 2 })), '2 items are out of stock.')
  assert.equal(attentionSentence(row('jw_near_limit', 3, 'warning', { name: 'X', days_left: 0, limit: 180 })), '3 challans are near the 180-day limit. The first must be returned today.')
  assert.equal(attentionSentence(row('despatch_due', 2, 'error', { late: 1 })), '2 deliveries are pending. 1 is late.')
  assert.equal(attentionSentence(row('despatch_due', 2, 'error', { late: 2 })), '2 deliveries are late.')
  assert.equal(attentionSentence(row('despatch_due', 1, 'error', { late: 1 })), '1 delivery is late.')
  assert.equal(attentionSentence(row('despatch_due', 3, 'warning', { late: 0 })), '3 deliveries are due today.')
  assert.equal(attentionSentence(row('ewb_missing', 1)), '1 bill has no e-way bill.')
  assert.equal(attentionSentence(row('ewb_expiring', 2)), '2 e-way bills expire today. Deliver or extend them before midnight.')
  assert.equal(attentionSentence(row('qc_hold', 1)), '1 lot is on hold in quality check. Decision pending.')
  assert.equal(attentionSentence(row('gate_open', 1200)), '1,200 loads are waiting at the gate.')
  assert.equal(attentionSentence(row('something_new', 4)), 'something_new: 4.')
  assert.equal(attentionSentence(row('stock_low', 1, 'warning', { name: 'Brass anodes', out: 0 })), 'Low stock: Brass anodes.')
  assert.equal(attentionSentence(row('payments_late', 1, 'warning', { name: 'Crestline Chemicals Pvt. Ltd.' })), 'Payment overdue from Crestline Chemicals Pvt. Ltd.')
  assert.equal(attentionSentence(row('jw_receipt_auth', 1, 'information')), 'Approval pending for 1 job work receipt.')
  assert.equal(attentionSentence(row('packed_unbilled', 3, 'information')), 'Bill pending for 3 packing lists.')
  assert.equal(attentionSentence(row('draft_invoices', 1, 'information')), '1 bill is saved as draft.')
})

const side = (over: Partial<OpenSide>): OpenSide => ({ total: '1863479.10', overdue: '0', due_this_week: '0', late: { parties: 0, worst: null }, ...over })

test('money lines', () => {
  assert.equal(balanceTrend([{ date: '2026-11-09', balance: '3058026.87' }, { date: '2026-12-08', balance: '3274917.94' }]), 'Increased by ₹2.2 lakh since 9 Nov.')
  assert.equal(balanceTrend([{ date: '2026-11-09', balance: '500000' }, { date: '2026-12-08', balance: '380000' }]), 'Decreased by ₹1.2 lakh since 9 Nov.')
  assert.equal(balanceTrend([{ date: '2026-11-09', balance: '500000' }, { date: '2026-12-08', balance: '500400' }]), 'No change since 9 Nov.')
  assert.equal(balanceTrend([{ date: 'a', balance: '1' }]), null)
  assert.equal(lateLine(side({}), 'customers'), 'No overdue payment.')
  assert.equal(lateLine(side({ overdue: '316259.10', late: { parties: 2, worst: { party: 1, name: 'Orion Two-Wheeler Components', amount: '285199' } } }), 'customers'),
    'Overdue: ₹3,16,259. Highest from Orion Two-Wheeler Components.')
  assert.equal(lateLine(side({ overdue: '5000', late: { parties: 1, worst: { party: 1, name: 'Crestline Chemicals', amount: '5000' } } }), 'suppliers'),
    'Overdue: ₹5,000, all to Crestline Chemicals.')
  assert.equal(lateLine(side({ total: '0' }), 'suppliers'), 'No payment pending to suppliers.')
  assert.equal(lateLine(side({ total: '0' }), 'customers'), 'No payment pending from customers.')
  // Another customer's advance can make the total small or negative; a late customer is still said.
  assert.equal(lateLine(side({ total: '-20000', overdue: '100000', late: { parties: 1, worst: { party: 1, name: 'Alpha Pvt. Ltd.', amount: '100000' } } }), 'customers'),
    'Overdue: ₹1,00,000, all from Alpha Pvt. Ltd.')
  assert.equal(lateLine(side({ overdue: '9000', late: { parties: 3, worst: { party: 1, name: 'Crestline Chemicals Pvt. Ltd.', amount: '5000' } } }), 'suppliers'),
    'Overdue: ₹9,000. Highest to Crestline Chemicals Pvt. Ltd.')
})

const sales = (over: Partial<SalesSection>): SalesSection => ({
  today: { value: '80325', count: 3 }, last_day: { date: '2026-12-07', value: '23691', count: 2 }, month: { value: '320336', count: 13 },
  prev_month_to_date: { value: '309590' }, daily: [{ date: '2026-12-06', value: '0', count: 0 }, { date: '2026-12-07', value: '23691', count: 2 }, { date: '2026-12-08', value: '80325', count: 3 }], ...over,
})

test('sales lines', () => {
  assert.equal(salesCompare(sales({})), '3% higher than the same days last month.')
  assert.equal(salesCompare(sales({ prev_month_to_date: { value: '400000' } })), '20% lower than the same days last month.')
  assert.equal(salesCompare(sales({ prev_month_to_date: { value: '0' } })), null)
  assert.equal(salesCompare(sales({ month: { value: '0', count: 0 } })), 'No sales yet this month.')
  assert.equal(salesCompare(sales({ prev_month_to_date: { value: '1000' } })), 'Much higher than the same days last month.')
  assert.equal(salesToday(sales({}), '2026-12-08'), "Today's sales: ₹80,325 (highest in 3 days).")
  assert.equal(salesToday(sales({ today: { value: '1000', count: 1 } }), '2026-12-08'), "Today's sales: ₹1,000.")
  assert.equal(salesToday(sales({ today: { value: '0', count: 0 } }), '2026-12-08'), 'No sales yet today. Yesterday: ₹23,691.')
  assert.equal(salesToday(sales({ today: { value: '0', count: 0 }, last_day: null }), '2026-12-08'), 'No sales yet today.')
})

const jw = (over: Partial<JobWorkSection>): JobWorkSection => ({
  challans: 16, customers: 6, over_limit: 1, near_limit: 1, customers_over: 1, worst_over: { name: 'Pinewood Tractor Parts', days: 196 }, nearest: { name: 'Pinewood Tractor Parts', days_left: 17 },
  calm: { challans: 14, newest_days: 0, oldest_days: 8 }, flagged: [], flagged_more: 0, limit_days: 180, warn_days: 150, unit: 'NOS',
  today: { received_qty: '52220.000', returned_qty: '7754.000' }, last_day: { date: '2026-12-07', received_qty: '0', returned_qty: '43970.000' }, ...over,
})
const production = (over: Partial<ProductionSection>): ProductionSection => ({
  unit: 'NOS', today: { made: '38904', rejected: '770' }, last_day: { date: '2026-12-07', made: '2209', rejected: '36' }, month: { made: '185025', rejected: '3440', rej_pct: '1.9' },
  top_reason: 'Blister / peel-off', series: [{ date: '2026-12-05', made: '900', rejected: '0' }], ...over,
})

test('customer parts lines', () => {
  assert.equal(partsCount(jw({})), '16 challans from 6 customers')
  assert.equal(partsCount(jw({ challans: 1, customers: 1 })), '1 challan from 1 customer')
  assert.equal(partsCount(jw({ challans: 0, customers: 0 })), 'No customer stock with us right now.')
  assert.equal(partsStatus(jw({})), '1 challan has crossed the 180-day limit. 1 more is near the limit.')
  assert.equal(partsStatus(jw({ over_limit: 3, near_limit: 0 })), '3 challans have crossed the 180-day limit.')
  assert.equal(partsStatus(jw({ over_limit: 0, near_limit: 2 })), '2 challans are near the 180-day limit.')
  assert.equal(partsStatus(jw({ over_limit: 0, near_limit: 0 })), 'All stock is within the 180-day limit.')
  assert.equal(calmLabel({ challans: 14, newest_days: 0, oldest_days: 8 }), '14 challans received in the last 8 days')
  assert.equal(calmLabel({ challans: 1, newest_days: 0, oldest_days: 0 }), '1 challan received today')
  assert.equal(calmLabel({ challans: 1, newest_days: 3, oldest_days: 3 }), '1 challan received 3 days ago')
  assert.equal(flaggedMore(1, 1), '')
  assert.equal(flaggedMore(2, 1), '1 more challan is near the limit.')
  assert.equal(flaggedMore(3, 3), 'All 3 challans are over the limit.')
  assert.equal(flaggedMore(3, 0), '3 challans are near the limit.')
  assert.equal(flaggedLine(196, -16), '196 days old, 16 days over the limit')
  assert.equal(flaggedLine(163, 17), '163 days old, return within 17 days')
  assert.equal(flaggedLine(180, 0), '180 days old, return today')
  assert.equal(movement(jw({}), production({}), '2026-12-08'), 'Today: 52,220 pieces received, 38,904 processed, 7,754 returned.')
  assert.equal(movement(jw({}), undefined, '2026-12-08'), 'Today: 52,220 pieces received, 7,754 returned.')
  const quiet = jw({ today: { received_qty: '0', returned_qty: '0' } })
  assert.equal(movement(quiet, production({ today: { made: '0', rejected: '0' } }), '2026-12-08'),
    'No movement yet today. Yesterday: 2,209 pieces processed, 43,970 returned.')
  assert.equal(movement(jw({ today: { received_qty: '0', returned_qty: '227' } }), undefined, '2026-12-08'), 'Today: 227 pieces returned.')
  assert.equal(movement(jw({ unit: 'KGS' }), production({ unit: 'KGS' }), '2026-12-08'), 'Today: 52,220 kg received, 38,904 processed, 7,754 returned.')
  assert.equal(movement(jw({ unit: null }), production({ unit: null }), '2026-12-08'), 'Today: 52,220 received, 38,904 processed, 7,754 returned.')
  assert.equal(movement(jw({ unit: 'KGS' }), production({}), '2026-12-08'), 'Today: 52,220 kg received, 38,904 pieces processed, 7,754 kg returned.')
  assert.equal(movement(jw({ today: { received_qty: '0', returned_qty: '0' }, last_day: null }), undefined, '2026-12-08'), 'No movement yet today.')
  // Mixed units in production: no unit word anywhere, so the bare number is not read as pieces.
  assert.equal(movement(jw({}), production({ unit: null }), '2026-12-08'), 'Today: 52,220 received, 38,904 processed, 7,754 returned.')
  assert.equal(movement(jw({ today: { received_qty: '0.4', returned_qty: '0' }, last_day: null }), undefined, '2026-12-08'), 'No movement yet today.')
})

const target = (over: Partial<DespatchSection>): DespatchSection => ({
  unit: 'NOS', month: 12, day: 8, days_in_month: 31, scheduled: '722250', despatched: '150162', achieved_pct: '20.8', due_pct: '33.3', daywise: true, customers: 6,
  behind: { party: 1, name: 'Bluestone Fasteners Ltd' }, ...over,
})

test('target, rejected and chemicals', () => {
  assert.equal(targetState(target({})), 'behind')
  assert.equal(targetState(target({ achieved_pct: '31.0' })), 'on_track')
  assert.equal(targetState(target({ achieved_pct: '104.0' })), 'met')
  assert.equal(targetState(target({ scheduled: '0', achieved_pct: null, due_pct: null })), 'none')
  assert.equal(rejectedLine(1.9), 'About 2 out of every 100.')
  assert.equal(rejectedLine(0.7, 'NOS'), 'About 1 out of every 100 pieces.')
  assert.equal(rejectedLine(0.2, 'NOS'), 'Less than 1 out of every 200 pieces.')
  assert.equal(rejectedLine(0), 'No rejection this month.')
  assert.equal(rejectedLine(1.9, 'NOS'), 'About 2 out of every 100 pieces.')
  assert.equal(rejectedLine(1.9, 'KGS'), 'About 2 out of every 100 kg.')
  assert.equal(rejectedLine(1.9, null), 'About 2 out of every 100.')
  assert.equal(targetLine(target({})), 'Despatched 1,50,162 out of 7,22,250 pieces.')
  assert.equal(targetLine(target({ unit: null })), 'Despatched 1,50,162 out of 7,22,250.')
  assert.equal(targetBehind('Bluestone Fasteners Ltd'), 'Most pending: Bluestone Fasteners Ltd.')
  assert.equal(targetBehind('Bluestone Fasteners Pvt. Ltd.'), 'Most pending: Bluestone Fasteners Pvt. Ltd.')
  assert.equal(stockLine({ item: 1, code: 'CH-SEAL', name: 'Nickel acetate sealing salt', uom: 'KGS', uom_name: 'Kilograms', balance: '76.553', reorder_level: '108.000', pct: '70.9' }),
    'Stock: 77 kg. Minimum: 108 kg.')
  assert.equal(stockLine({ item: 1, code: 'X', name: 'X', uom: 'LTR', uom_name: 'Litres', balance: '-2', reorder_level: '50', pct: '0' }), 'Out of stock. Minimum: 50 litres.')
  const chem = (balance: string, reorder_level: string) => ({ item: 1, code: 'X', name: 'X', uom: 'KGS', uom_name: 'Kilograms', balance, reorder_level, pct: '50' })
  assert.equal(stockLine(chem('107.6', '108')), 'Stock: 107.6 kg. Minimum: 108 kg.')
  assert.equal(stockLine(chem('0.4', '25')), 'Stock: 0.4 kg. Minimum: 25 kg.')
})
