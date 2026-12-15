/**
 * The quieter sections of the home screen, under the day's headline: Money, the plant, and what to keep an eye on.
 * Each is one card. Inside a card, groups are set apart by space and a small heading, never by another box; a list
 * shows its first rows and opens on request; a full figure sits in the tooltip of its short form.
 */
import { RiAlertFill, RiShoppingCart2Line, RiTimeFill } from '@remixicon/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiError } from '../../api/client'
import type { Party } from '../../api/types'
import { Lookup } from '../../components/Lookup'
import { Button, cn, Field, Modal, Notice, TextInput } from '../../components/ui'
import { useHomeCan, usePreview } from './access'
import { Meter } from './pieces'
import { Block, PlainRow, Section, Stat, Status, Sub, useMayOpen, useShowAll } from './shared'
import {
  amountOf, customerStockAge, customerStockQty, lastOrder, monthName, num, onDay, plural, quietLine, rupees, shortDate, shortName, shortRupees, stockLine,
  stockQty, stop, tipDate, unitWord, whole,
} from './story'
import type { CustomersSection, CustomerStock, FinanceSection, JobWorkSection, LowStockRow, ProductionSection, StockSection } from './types'

/** A name on the left and its figure on the right: the plain row every small table on this screen is made of. */
function Pair({ label, children, title }: { label: ReactNode; children: ReactNode; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-paragraph-sm" title={title}>
      <dt className="min-w-0 text-text-sub-600">{label}</dt>
      <dd className="m-0 min-w-0 text-right font-medium tabular-nums text-text-strong-950">{children}</dd>
    </div>
  )
}

/* -------------------------------------------------------------------- money */

interface Upcoming {
  key: string
  date: string
  name: string
  what: string
  amount: number
  to: string
  linked: boolean
  title: string
}

/** The month in money: what came in and went out, who paid for which bills, and the dates money is due. */
export function MoneySection({ f, today }: { f: FinanceSection; today: string }) {
  const may = useMayOpen()
  const by = `by ${shortDate(f.month_end)}`
  const late = f.due ? num(f.due.late.total) : 0
  const paid = f.received?.customers ?? []

  // Cheques and customer bills fall due on the same calendar, so they are read as one list, soonest first.
  const mayCheque = may('/accounts/bank')
  const mayBill = may('/reports/outstanding')
  const upcoming: Upcoming[] = [
    ...(f.cheques?.rows ?? []).map((c) => ({
      key: `cheque-${c.id}`, date: c.date, name: c.name, amount: num(c.amount), linked: mayCheque, to: `/accounts/${c.kind === 'C' ? 'cash' : 'bank'}`,
      what: `Cheque ${c.incoming ? 'to receive' : 'to pay'}${c.cheque_no ? ` · No. ${c.cheque_no}` : ''}`,
      title: `Cheque${c.cheque_no ? ` ${c.cheque_no}` : ''} dated ${tipDate(c.date)}: ${c.incoming ? 'to receive from' : 'to pay to'} ${c.name}, ${rupees(num(c.amount))}`,
    })),
    ...(f.due?.next ?? []).map((b) => ({
      key: `bill-${b.number}-${b.party}`, date: b.date, name: b.name, amount: num(b.amount), linked: mayBill, to: '/reports/outstanding',
      what: `Customer bill ${b.number} due`,
      title: `${b.name}: bill ${b.number}, ${rupees(num(b.amount))} due on ${tipDate(b.date)}`,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date))
  const moreCheques = f.cheques ? f.cheques.count - f.cheques.rows.length : 0

  const paidList = useShowAll(paid, 3)
  const dueList = useShowAll(upcoming, 4)

  return (
    <Section title="Money" note={monthName(Number(today.slice(5, 7)))} to="/reports/outstanding" link="Outstanding">
      <div className="dash-card">
        <dl className="dash-stats">
          {f.received && <Stat label="Received" value={shortRupees(num(f.received.total))} title={`Received: ${rupees(num(f.received.total))}`} />}
          {f.paid_out !== undefined && <Stat label="Paid out" value={shortRupees(num(f.paid_out))} title={`Paid out: ${rupees(num(f.paid_out))}`} />}
          {f.due && (
            <Stat label={`To collect ${by}`} value={shortRupees(num(f.due.from_customers.total))} title={`To collect ${by}: ${rupees(num(f.due.from_customers.total))}`}>
              {plural(f.due.from_customers.bills, 'bill', 'bills')}
            </Stat>
          )}
          {f.due && num(f.due.to_suppliers.total) > 0 && (
            <Stat label={`To pay ${by}`} value={shortRupees(num(f.due.to_suppliers.total))} title={`To pay ${by}: ${rupees(num(f.due.to_suppliers.total))}`}>
              {plural(f.due.to_suppliers.bills, 'bill', 'bills')}
            </Stat>
          )}
          {f.due && late > 0 && (
            <Stat label="Late payments" value={shortRupees(late)} title={`Late payments: ${rupees(late)}`}>
              <Status kind="over">{plural(f.due.late.parties, 'customer', 'customers')}</Status>
            </Stat>
          )}
        </dl>

        {(f.received || f.cheques || f.due) && (
          <div className="dash-blocks dash-blocks-below" data-blocks={f.received && (f.cheques || f.due) ? 2 : 1}>
            {f.received && (
              <Block title="Paid by customers">
                {paid.length === 0 ? <Sub>No payment from customers yet this month.</Sub> : (
                  <ul id={paidList.id} className="dash-list">
                    {paidList.shown.map((c) => (
                      <li key={c.party} className="dash-item" title={`${c.name} paid ${rupees(num(c.amount))} this month${c.bills.length ? ` for ${c.bills.join(', ')}` : ''}.`}>
                        <span className="min-w-0 flex-1">
                          <span className="dash-item-name">{c.name}</span>
                          <span className="dash-item-sub">
                            {c.bills.length > 0
                              ? `${plural(c.bills.length + c.bills_more, 'bill', 'bills')}: ${c.bills.map((b) => b.split('/').pop()).join(', ')}${c.bills_more > 0 ? ` +${whole(c.bills_more)}` : ''}`
                              : 'Paid on account'}
                            {c.last ? ` · ${shortDate(c.last)}` : ''}
                          </span>
                        </span>
                        <span className="dash-item-value">{shortRupees(num(c.amount))}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {paidList.toggle}
                {f.received.more > 0 && <Sub className="mt-2">and {plural(f.received.more, 'more customer', 'more customers')}</Sub>}
              </Block>
            )}

            {(f.cheques || f.due) && (
              <Block title="Coming up">
                {upcoming.length > 0 && (
                  <ul id={dueList.id} className="dash-list">
                    {dueList.shown.map((u) => {
                      const Row = u.linked ? Link : PlainRow
                      const isToday = u.date === today
                      return (
                        <li key={u.key}>
                          <Row to={u.to} title={u.title} className="dash-item dash-rowlink dash-focus">
                            <span className={cn('w-14 shrink-0 text-paragraph-sm tabular-nums', isToday ? 'font-medium text-text-strong-950' : 'text-text-sub-600')}>{isToday ? 'Today' : shortDate(u.date)}</span>
                            <span className="min-w-0 flex-1">
                              <span className="dash-item-name">{u.name}</span>
                              <span className="dash-item-sub">{u.what}</span>
                            </span>
                            <span className="dash-item-value">{shortRupees(u.amount)}</span>
                          </Row>
                        </li>
                      )
                    })}
                  </ul>
                )}
                {dueList.toggle}
                {moreCheques > 0 && <Sub className="mt-2">Plus {plural(moreCheques, 'more cheque', 'more cheques')} in the bank book.</Sub>}
                {f.cheques && f.cheques.rows.length === 0 && <Sub className={cn(upcoming.length > 0 && 'mt-2')}>No cheques due in the next 30 days.</Sub>}
                {f.due && f.due.next.length === 0 && <Sub className={cn((upcoming.length > 0 || f.cheques?.rows.length === 0) && 'mt-1')}>No more customer bills fall due this month.</Sub>}
              </Block>
            )}
          </div>
        )}
      </div>
    </Section>
  )
}

/* -------------------------------------------------------------------- plant */

/** The age of a customer's oldest challan: plain words while calm, an icon and the reason once it nears or passes the limit. */
function Age({ c, warn }: { c: CustomerStock; warn: number }) {
  const kind = c.days_left < 0 ? 'over' : c.days >= warn ? 'warn' : null
  const days = plural(c.days, 'day', 'days')
  return (
    <span className="shrink-0 text-paragraph-sm tabular-nums text-text-sub-600" title={`Oldest challan: ${customerStockAge(c, warn)}`}>
      {kind ? <Status kind={kind} className="text-text-strong-950">{days} · {kind === 'over' ? 'over limit' : 'near limit'}</Status> : `Oldest: ${days}`}
    </span>
  )
}

/** What moved today (or, on a morning before anything has, on the last working day): received, processed, returned. */
function movementOf(jw: JobWorkSection | undefined, production: ProductionSection | undefined, showProcessed: boolean) {
  const now = [
    ...(jw ? [{ name: 'Received', value: num(jw.today.received_qty), unit: jw.unit }] : []),
    ...(production && showProcessed ? [{ name: 'Processed', value: num(production.today.made), unit: production.unit }] : []),
    ...(jw ? [{ name: 'Returned', value: num(jw.today.returned_qty), unit: jw.unit }] : []),
  ]
  const quiet = now.every((r) => r.value <= 0)
  // The day to fall back on: the last day parts moved, or (for someone who sees only production) the last day anything was processed.
  const day = !quiet ? null : jw ? jw.last_day?.date ?? null : production?.last_day?.date ?? null
  if (!day) return { rows: quiet ? [] : now, day: null, quiet }
  const madeThen = production ? num(production.last_day?.date === day ? production.last_day.made : production.series.find((s) => s.date === day)?.made) : 0
  const then = [
    ...(jw?.last_day ? [{ name: 'Received', value: num(jw.last_day.received_qty), unit: jw.unit }] : []),
    ...(production && showProcessed ? [{ name: 'Processed', value: madeThen, unit: production.unit }] : []),
    ...(jw?.last_day ? [{ name: 'Returned', value: num(jw.last_day.returned_qty), unit: jw.unit }] : []),
  ]
  return { rows: then, day, quiet }
}

/**
 * The shop floor in one card: the value of customers' parts in the plant and what moved today on top; under them
 * whose parts they are, how old the open challans are, and the month's rejection.
 * `jw` and `production` are passed only when they have something to show; `showProcessed` is off when the page's
 * headline already is the day's production.
 */
export function PlantSection({ jw, production, today, showProcessed = true }: { jw?: JobWorkSection; production?: ProductionSection; today: string; showProcessed?: boolean }) {
  const may = useMayOpen()
  const Row = may('/gate/pending-challans') ? Link : PlainRow
  const customers = useShowAll(jw?.by_customer ?? [], 4)
  const move = movementOf(jw, production, showProcessed)
  const when = move.day ? onDay(move.day, today) : 'Today'
  const rejectedToday = production ? num(production.today.rejected) : 0
  const calm = jw ? Math.max(jw.challans - jw.near_limit - jw.over_limit, 0) : 0
  const ages = jw ? [
    { name: `Under ${jw.warn_days} days`, value: calm, color: 'var(--dash-calm)' },
    { name: `${jw.warn_days} to ${jw.limit_days} days`, value: jw.near_limit, color: 'var(--dash-warn)' },
    { name: `Over ${jw.limit_days} days`, value: jw.over_limit, color: 'var(--dash-over)' },
  ] : []
  const hasStock = Boolean(jw && jw.challans > 0)
  const blocks = (hasStock ? 2 : 0) + (production ? 1 : 0)
  const tracksMovement = Boolean(jw) || (Boolean(production) && showProcessed)
  const hasStats = Boolean(jw) || move.rows.length > 0

  return (
    <Section title="In the plant" to={jw ? '/gate/pending-challans' : '/production/register'} link={jw ? 'Challans' : 'Register'}>
      <div className="dash-card">
        {hasStats && (
          <dl className="dash-stats">
            {jw && (
              <Stat label="Customer stock with us" value={shortRupees(num(jw.stock.value))}
                title={`Value of parts: ${rupees(num(jw.stock.value))}. ${whole(jw.stock.items)} items, ${stockQty(jw)}.`}>
                {jw.challans === 0 ? 'Nothing with us right now' : (
                  <>
                    <span className="block">{plural(jw.challans, 'challan', 'challans')} · {plural(jw.customers, 'customer', 'customers')}</span>
                    <span className="block">{plural(jw.stock.items, 'item', 'items')} · {stockQty(jw)}</span>
                  </>
                )}
              </Stat>
            )}
            {move.rows.map((r) => {
              const word = unitWord(r.unit, r.value)
              return (
                <Stat key={r.name} label={r.name} value={`${whole(r.value)}${word ? ` ${word}` : ''}`}>
                  {when}
                  {r.name === 'Processed' && !move.day && r.value > 0 ? (rejectedToday > 0 ? ` · ${whole(rejectedToday)} rejected` : ' · no rejection') : ''}
                </Stat>
              )
            })}
          </dl>
        )}
        {move.quiet && tracksMovement && <Sub className={cn(hasStats && 'mt-4')}>{move.day ? `No movement yet today. Showing ${tipDate(move.day)}.` : 'No movement yet today.'}</Sub>}

        {blocks > 0 && (
          <div className={cn('dash-blocks', (hasStats || (move.quiet && tracksMovement)) && 'dash-blocks-below')} data-blocks={blocks}>
            {jw && hasStock && (
              <Block title="By customer">
                <ul id={customers.id} className="dash-list">
                  {customers.shown.map((c) => (
                    <li key={c.party}>
                      <Row to={`/gate/pending-challans?party=${c.party}`} className="dash-item dash-rowlink dash-focus"
                        title={`${c.name}: ${plural(c.challans, 'challan', 'challans')}, ${customerStockQty(c, jw.stock.unit)}, worth ${rupees(num(c.value))}`}>
                        <span className="min-w-0 flex-1">
                          <span className="dash-item-name">{c.name}</span>
                          <span className="dash-item-sub">{plural(c.challans, 'challan', 'challans')} · {customerStockQty(c, jw.stock.unit)}</span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end">
                          <span className="dash-item-value">{shortRupees(num(c.value))}</span>
                          <Age c={c} warn={jw.warn_days} />
                        </span>
                      </Row>
                    </li>
                  ))}
                </ul>
                {customers.toggle}
                {jw.by_customer_more > 0 && <Sub className="mt-2">and {plural(jw.by_customer_more, 'more customer', 'more customers')}</Sub>}
              </Block>
            )}

            {jw && hasStock && (
              <Block title="Open challans by age" to={`/gate/pending-challans?min_age=${jw.warn_days}`} link="Old challans">
                <Meter parts={ages} total={jw.challans} className="mt-1" />
                <dl className="m-0 mt-3">
                  {ages.map((p) => (
                    <Pair key={p.name} label={<span className="inline-flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: p.color }} aria-hidden="true" />{p.name}</span>}>
                      {whole(p.value)}
                    </Pair>
                  ))}
                </dl>
              </Block>
            )}

            {production && <Rejection production={production} />}
          </div>
        )}
      </div>
    </Section>
  )
}

/** The month's rejection two ways, by count of parts and by their value, with the main reason. */
function Rejection({ production }: { production: ProductionSection }) {
  const made = num(production.month.made)
  const rejected = num(production.month.rejected)
  const pct = num(production.month.rej_pct)
  const valuePct = production.month.rej_value_pct === null ? null : num(production.month.rej_value_pct)
  const worth = production.month.rejected_value === null ? 0 : num(production.month.rejected_value)
  // A few rejected pieces in a big month round to 0.0%: that is still not "no rejection".
  const some = rejected > 0
  const shown = (p: number) => (some && p === 0 ? '<0.1%' : `${p.toFixed(1)}%`)
  const word = unitWord(production.unit, rejected)
  return (
    <Block title="Rejection this month" to="/quality/rejection-analysis" link="Reasons">
      {made <= 0 ? <Sub>No production yet this month.</Sub> : !some ? <Sub><Status kind="good">No rejection this month.</Status></Sub> : (
        <dl className="m-0">
          <Pair label="By quantity">{shown(pct)}</Pair>
          {valuePct !== null && <Pair label="By value">{shown(valuePct)}</Pair>}
          <Pair label="Rejected" title={worth > 0 ? `Worth ${rupees(worth)}` : undefined}>{whole(rejected)}{word ? ` ${word}` : ''}{worth > 0 ? ` · ${shortRupees(worth)}` : ''}</Pair>
          {production.top_reason && <Pair label="Main reason" title={production.top_reason}><span className="block truncate">{production.top_reason}</span></Pair>}
        </dl>
      )}
    </Block>
  )
}

/* -------------------------------------------------------------------- watch */

/** What to keep an eye on: items running out, and customers who have stopped ordering. */
export function WatchSection({ stock, customers }: { stock?: StockSection; customers?: CustomersSection }) {
  return (
    <Section title="Keep an eye on">
      <div className="dash-card">
        <div className="dash-blocks" data-blocks={stock && customers ? 2 : 1}>
          {stock && <LowStock stock={stock} />}
          {customers && <QuietCustomers customers={customers} />}
        </div>
      </div>
    </Section>
  )
}

/** "8 Dec" from a server time stamp, in the user's own time zone. */
const sentOn = (at: string) => {
  const d = new Date(at)
  return `${d.getDate()} ${monthName(d.getMonth() + 1).slice(0, 3)}`
}

function LowStock({ stock }: { stock: StockSection }) {
  const may = useMayOpen()
  const can = useHomeCan()
  const preview = usePreview()
  const [ordering, setOrdering] = useState<LowStockRow | null>(null)
  const Wrap = may('/masters/items') ? Link : PlainRow
  const more = stock.low_count - stock.low.length
  // The email is a firm order, so only someone who may approve purchase orders may send it (the server checks the same).
  const mayOrder = can('purchase.authorise_purchaseorder')
  const list = useShowAll(stock.low, 3)
  return (
    <Block title={`Low stock · ${plural(stock.low_count, 'item', 'items')}`} to="/reports/stock" link="All stock">
      <ul id={list.id} className="dash-list">
        {list.shown.map((row) => {
          const pct = num(row.pct)
          const out = pct <= 0
          const alarm = out || pct < stock.critical_pct
          return (
            <li key={row.item} className="dash-item">
              <div className="min-w-0 flex-1">
                <Wrap to={`/masters/items?q=${encodeURIComponent(row.code)}`} className="dash-item-name dash-focus rounded" title={`${row.name}. ${stockLine(row)}`}>{row.name}</Wrap>
                <Meter className="mt-2" total={100} parts={[{ value: pct, color: alarm ? 'var(--dash-over)' : 'var(--dash-warn)' }]} />
                <p className="mt-2 flex flex-wrap items-start gap-x-2 text-paragraph-sm text-text-sub-600">
                  <span className="inline-flex items-center gap-1.5 font-medium text-text-strong-950">
                    {alarm ? <RiAlertFill className="size-4 shrink-0" style={{ color: 'var(--dash-over)' }} aria-hidden="true" /> : <RiTimeFill className="size-4 shrink-0" style={{ color: 'var(--dash-warn)' }} aria-hidden="true" />}
                    {out ? 'Out of stock' : alarm ? 'Very low' : 'Low'}
                  </span>
                  <span>{stockLine(row)}</span>
                </p>
                {row.ordered && (
                  <Sub className="mt-1">
                    <Status kind="good">Ordered on {sentOn(row.ordered.at)}: {amountOf(num(row.ordered.qty), row.uom, row.uom_name, true)} from {stop(shortName(row.ordered.to))}</Status>
                  </Sub>
                )}
              </div>
              {mayOrder && (
                <Button size="xsmall" className="shrink-0" icon={RiShoppingCart2Line} onClick={() => setOrdering(row)} aria-label={`Order ${row.name}`}
                  disabled={Boolean(preview)} title={preview ? 'A preview only shows the screen; nothing can be sent from it.' : undefined}>Order</Button>
              )}
            </li>
          )
        })}
      </ul>
      {list.toggle}
      {more > 0 && <Sub className="mt-2">and {whole(more)} more</Sub>}
      {ordering && <OrderDialog row={ordering} onClose={() => setOrdering(null)} />}
    </Block>
  )
}

/** How much to suggest: what was ordered last time, or else enough to bring the stock back up to its minimum. */
function suggestedQty(row: LowStockRow) {
  const last = num(row.supplier?.qty)
  if (last > 0) return String(last)
  return String(Math.max(Math.ceil(num(row.reorder_level) - Math.max(num(row.balance), 0)), 1))
}

/** Order a low item from a supplier by email. The supplier and quantity of the last purchase are filled in. */
function OrderDialog({ row, onClose }: { row: LowStockRow; onClose: () => void }) {
  const qc = useQueryClient()
  const [supplier, setSupplier] = useState<number | null>(row.supplier?.id ?? null)
  const [email, setEmail] = useState(row.supplier?.email ?? '')
  const [qty, setQty] = useState(suggestedQty(row))
  const [note, setNote] = useState('')
  const send = useMutation({
    mutationFn: () => api<{ sent_to: string; supplier_name: string }>('/home/order-stock/', { method: 'POST', json: { item: row.item, supplier, qty, note }, unit: (row as { company?: number }).company }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['/home'] }),
  })
  const fields = send.error instanceof ApiError ? send.error.fields : {}
  const done = send.data
  // An error belongs to what was sent: once the user changes a field it no longer applies.
  const edit = <T,>(set: (v: T) => void) => (v: T) => { if (send.error) send.reset(); set(v) }
  // While the email is going out the window stays open, so the result (or the error) is seen and the order is not
  // sent a second time from a dialog opened again.
  const close = () => { if (!send.isPending) onClose() }
  return (
    <Modal
      title={`Order ${row.name}`}
      icon={RiShoppingCart2Line}
      description={done ? undefined : 'An email with this order goes to the supplier.'}
      onClose={close}
      footer={done ? <Button tone="primary" onClick={onClose}>Done</Button> : (
        <>
          <Button onClick={close} disabled={send.isPending}>Cancel</Button>
          <Button tone="primary" disabled={send.isPending || supplier === null} onClick={() => send.mutate()}>{send.isPending ? 'Sending…' : 'Send order'}</Button>
        </>
      )}
    >
      {done ? (
        <Notice tone="success">Order sent to {done.supplier_name} ({done.sent_to}).</Notice>
      ) : (
        <div className="space-y-4">
          <p className="text-paragraph-sm text-text-sub-600">{stockLine(row)}</p>
          <Field label="Supplier" error={fields.supplier?.join(' ')} hint={email ? `Email: ${email}` : supplier !== null ? 'This supplier has no email address.' : undefined}>
            <Lookup<Party> endpoint="/masters/parties/" params={{ supplier: 'true' }} value={supplier} display={(p) => p.name} unit={(row as { company?: number }).company}
              onChange={(pid, record) => { if (send.error) send.reset(); setSupplier(pid); setEmail(record?.email ?? '') }} aria-label="Supplier" />
          </Field>
          <Field label="Quantity" error={fields.qty?.join(' ')}>
            <TextInput type="number" min="0" step="any" value={qty} onChange={edit(setQty)} suffix={amountOf(2, row.uom, row.uom_name).replace(/^2 /, '')} />
          </Field>
          <Field label="Note for the supplier (optional)">
            <TextInput value={note} onChange={edit(setNote)} maxLength={500} placeholder="Delivery by Friday, please" />
          </Field>
          {send.error && !fields.supplier && !fields.qty && <Notice tone="error">{send.error.message}</Notice>}
        </div>
      )}
    </Modal>
  )
}

/** Customers who used to order and have gone quiet: how many, and the biggest of them by name. */
function QuietCustomers({ customers }: { customers: CustomersSection }) {
  const may = useMayOpen()
  const Row = may('/masters/parties') ? Link : PlainRow
  const list = useShowAll(customers.rows, 3)
  return (
    <Block title={`Customers not ordering · ${whole(customers.quiet)} of ${whole(customers.active)}`} to="/reports/sales-register" link="All sales">
      <Sub>{quietLine(customers)} {plural(customers.active, 'customer', 'customers')} ordered in the last year.</Sub>
      <ul id={list.id} className="dash-list mt-2">
        {list.shown.map((c) => (
          <li key={c.party}>
            <Row to={`/masters/parties?q=${encodeURIComponent(c.name)}`} title={`${c.name}. ${lastOrder(c.last, c.days)}`} className="dash-item dash-rowlink dash-focus">
              <span className="min-w-0 flex-1">
                <span className="dash-item-name">{c.name}</span>
                <span className="dash-item-sub">Last order: {shortDate(c.last)}</span>
              </span>
              <span className="shrink-0 text-paragraph-sm tabular-nums text-text-sub-600">{plural(c.days, 'day', 'days')} ago</span>
            </Row>
          </li>
        ))}
      </ul>
      {list.toggle}
      {customers.more > 0 && <Sub className="mt-2">and {plural(customers.more, 'more customer', 'more customers')}</Sub>}
    </Block>
  )
}
