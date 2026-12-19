import { api, qs } from '../api/client'
import type { DocLine, Item } from '../api/types'
import { money, qty as fmtQty } from '../format'
import { Lookup } from './Lookup'
import { RiAddLine, RiArrowRightSLine, RiDeleteBinLine, RiListCheck2 } from '@remixicon/react'
import { useRef, useState, type ReactNode } from 'react'
import { useIsPhone } from '../platform/screen'
import { Sheet } from './Sheet'
import { Button, cn, Field, IconButton, Table, Td, TextInput, Th, Tr } from './ui'

type Computed = Partial<Pick<DocLine, 'hsn_code' | 'gst_rate' | 'taxable_value' | 'cgst_amount' | 'sgst_amount' | 'igst_amount' | 'cess_amount' | 'line_total'>>

interface Props {
  lines: DocLine[]
  onChange: (lines: DocLine[]) => void
  readOnly?: boolean
  /** Per-line amounts from the server (preview or saved document). */
  computed?: Computed[]
  /** When set, picking an item fills the customer's rate, discount and part code. */
  party?: number | null
  date?: string
  showCustomerCode?: boolean
}

let seq = 0
export const blankLine = (): DocLine => ({ _k: `n${++seq}`, item: null, description: '', qty: '1', rate: '0', discount_pct: '0', customer_item_code: '' })
/** Stable identity of a row, so a late answer is applied to the right row even if rows were added or removed. */
const rowKey = (l: DocLine, i: number) => l._k ?? (l.id != null ? `id${l.id}` : `i${i}`)

/** A calculated value drawn like an input box, so the row lines up, but not typeable. */
function ReadBox({ children, className, align, strong, label }: { children: ReactNode; className?: string; align?: 'right'; strong?: boolean; label: string }) {
  const empty = children === '' || children == null
  return (
    <div aria-label={label} title="Worked out from the item and the customer"
      className={cn('flex h-8 items-center overflow-hidden whitespace-nowrap rounded-lg bg-bg-weak-50 px-2 text-paragraph-sm tabular-nums ring-1 ring-inset ring-stroke-soft-200',
        align === 'right' ? 'justify-end' : '', strong ? 'text-label-sm text-text-strong-950' : 'text-text-sub-600', className)}>
      {empty ? <span className="text-text-disabled-300">–</span> : children}
    </div>
  )
}

const taxOf = (c: Computed | DocLine) => ['cgst_amount', 'sgst_amount', 'igst_amount', 'cess_amount'].reduce((s, k) => s + Number((c as any)[k] ?? 0), 0)

export function LinesGrid(props: Props) {
  // A phone has no room for ten columns: one card per line, and a tap opens that line on its own.
  return useIsPhone() ? <PhoneLines {...props} /> : <WideLines {...props} />
}

/** Keeps the lines current and fills a line's rate, discount and part no. when its item is picked. */
function useLineEditing({ lines, onChange, party, date }: Props) {
  // Always the newest rows, so an answer that arrives late never rebuilds the grid from an old copy.
  const latest = useRef(lines)
  latest.current = lines
  const emit = (next: DocLine[]) => {
    latest.current = next
    onChange(next)
  }
  const set = (i: number, patch: Partial<DocLine>) => emit(latest.current.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  async function pickItem(i: number, id: number | null, record: Item | null) {
    if (!id || !record) {
      set(i, { item: null })
      return
    }
    const key = rowKey(latest.current[i], i)
    set(i, { item: id, item_code: record.code, description: record.name, rate: record.sale_rate, hsn_code: record.hsn_code, uqc: record.uom_code, order_line: null })
    if (!party) return
    try {
      const r = await api<{ rate: string; discount_pct: string; customer_item_code: string }>(
        `/masters/parties/${party}/item-rate/${qs({ item: id, date })}`,
      )
      // Apply to the same row, and only if it still holds this item.
      const j = latest.current.findIndex((l, n) => rowKey(l, n) === key)
      if (j >= 0 && latest.current[j].item === id) set(j, { rate: r.rate, discount_pct: r.discount_pct, customer_item_code: r.customer_item_code })
    } catch {
      /* keep item defaults */
    }
  }
  return { latest, emit, set, pickItem }
}

function WideLines(props: Props) {
  const { lines, readOnly, computed, showCustomerCode } = props
  const { latest, emit, set, pickItem } = useLineEditing(props)

  return (
    <div>
      <Table dense className={cn('lines-grid', !readOnly && 'lines-grid-edit')}>
        {!readOnly && (
          <colgroup>
            <col style={{ width: 28 }} />
            <col />
            {showCustomerCode && <col style={{ width: '8%' }} />}
            <col style={{ width: '9%' }} />
            <col style={{ width: '8.5%' }} />
            <col style={{ width: '5.5%' }} />
            <col style={{ width: '11.5%' }} />
            <col style={{ width: '8.5%' }} />
            <col style={{ width: '7%' }} />
            <col style={{ width: '8.5%' }} />
            <col style={{ width: 40 }} />
          </colgroup>
        )}
        <thead>
          <tr>
            <Th>#</Th>
            <Th>{readOnly ? 'Item and description' : 'Item'}</Th>
            {showCustomerCode && <Th>Cust. part no.</Th>}
            <Th align="right">Qty</Th>
            <Th align="right">Rate</Th>
            <Th align="right">Disc. %</Th>
            <Th className={cn(!readOnly && 'calc-start')}>HSN · GST</Th>
            <Th align="right">Taxable</Th>
            <Th align="right">Tax</Th>
            <Th align="right">Total</Th>
            {!readOnly && <Th />}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => {
            const c = computed?.[i] ?? line
            const taxAmt = taxOf(c)
            return (
              <Tr key={rowKey(line, i)}>
                <Td muted>
                  {readOnly ? i + 1 : (
                    <span className={cn('inline-flex size-6 items-center justify-center rounded-full text-label-xs tabular-nums',
                      line.item ? 'bg-primary-alpha-10 text-primary-base' : 'bg-bg-weak-50 text-text-soft-400')}>{i + 1}</span>
                  )}
                </Td>
                <Td>
                  {readOnly ? (
                    <span className="font-medium">{line.item_code}</span>
                  ) : (
                    <Lookup<Item>
                      endpoint="/masters/items/"
                      params={{ is_active: 'true' }}
                      value={line.item}
                      size="xsmall"
                      display={(r) => `${r.code} - ${r.name}`}
                      onChange={(id, rec) => void pickItem(i, id, rec)}
                      aria-label={`Item for line ${i + 1}`}
                    />
                  )}
                  {readOnly && line.description && <div className="text-paragraph-xs text-text-sub-600">{line.description}</div>}
                  {line.order_line && <span className="mt-1 inline-flex rounded-full bg-primary-alpha-10 px-2 py-0.5 text-paragraph-xs text-primary-base">From order</span>}
                </Td>
                {showCustomerCode && (
                  <Td>{readOnly ? line.customer_item_code : <TextInput size="xsmall" aria-label="Customer part no." value={line.customer_item_code ?? ''} onChange={(v) => set(i, { customer_item_code: v })} />}</Td>
                )}
                <Td align="right">
                  {readOnly ? <>{fmtQty(line.qty)}{line.uqc && <span className="ml-1 text-paragraph-xs uppercase text-text-soft-400">{line.uqc}</span>}</> : <TextInput size="xsmall" align="right" className="w-full" placeholder="0" aria-label="Quantity" type="number" step="any" value={line.qty} onChange={(v) => set(i, { qty: v })}
                    suffix={line.uqc ? <span className="text-paragraph-xs uppercase text-text-soft-400">{line.uqc}</span> : undefined} />}
                </Td>
                <Td align="right">
                  {readOnly ? money(line.rate) : <TextInput size="xsmall" align="right" className="w-full" aria-label="Rate" type="number" step="any" value={line.rate} onChange={(v) => set(i, { rate: v })}
                    placeholder="0.00" />}
                </Td>
                <Td align="right">
                  {readOnly ? Number(line.discount_pct) : <TextInput size="xsmall" align="right" className="w-full" aria-label="Discount percent" type="number" step="any" value={line.discount_pct} onChange={(v) => set(i, { discount_pct: v })} />}
                </Td>
                {readOnly ? (
                  <>
                    <Td muted>{c.hsn_code}{c.gst_rate != null ? ` · ${Number(c.gst_rate)}%` : ''}</Td>
                    <Td align="right">{c.taxable_value != null ? money(c.taxable_value) : ''}</Td>
                    <Td align="right">{c.taxable_value != null ? money(taxAmt) : ''}</Td>
                    <Td align="right" strong>{c.line_total != null ? money(c.line_total) : ''}</Td>
                  </>
                ) : (
                  <>
                    <Td><ReadBox className="w-full" label="HSN and GST percent">{c.hsn_code ? `${c.hsn_code}${c.gst_rate != null ? ` · ${Number(c.gst_rate)}%` : ''}` : ''}</ReadBox></Td>
                    <Td><ReadBox className="w-full" align="right" label="Taxable value">{c.taxable_value != null ? money(c.taxable_value) : ''}</ReadBox></Td>
                    <Td><ReadBox className="w-full" align="right" label="Tax">{c.taxable_value != null ? money(taxAmt) : ''}</ReadBox></Td>
                    <Td><ReadBox className="w-full" align="right" strong label="Line total">{c.line_total != null ? money(c.line_total) : ''}</ReadBox></Td>
                  </>
                )}
                {!readOnly && (
                  <Td>
                    <IconButton icon={RiDeleteBinLine} tone="danger" className="text-text-soft-400 opacity-60 group-hover/row:opacity-100" label={`Remove line ${i + 1}`} onClick={() => emit(latest.current.filter((_, j) => j !== i))} />
                  </Td>
                )}
              </Tr>
            )
          })}
        </tbody>
        {computed && lines.some((l) => l.item) && (
          <tfoot>
            <tr className="lines-total text-label-sm text-text-strong-950">
              <td colSpan={showCustomerCode ? 3 : 2} className="px-3 py-2 text-text-sub-600">Total</td>
              <td className="px-3 py-2 text-right tabular-nums">{fmtQty(lines.reduce((s, l) => s + (l.item ? Number(l.qty || 0) : 0), 0))}</td>
              <td colSpan={3} />
              <td className="px-3 py-2 text-right tabular-nums">{money(computed.reduce((s, c) => s + Number(c.taxable_value ?? 0), 0))}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {money(computed.reduce((s, c) => s + ['cgst_amount', 'sgst_amount', 'igst_amount', 'cess_amount'].reduce((t, k) => t + Number((c as any)[k] ?? 0), 0), 0))}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{money(computed.reduce((s, c) => s + Number(c.line_total ?? 0), 0))}</td>
              {!readOnly && <td />}
            </tr>
          </tfoot>
        )}
      </Table>
      {!readOnly && (
        <button type="button" onClick={() => emit([...latest.current, blankLine()])}
          className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-stroke-sub-300 py-2 text-label-sm text-text-sub-600 transition-colors hover:border-primary-base hover:bg-primary-alpha-10 hover:text-primary-base">
          <RiAddLine className="size-4" aria-hidden /> Add line
        </button>
      )}
    </div>
  )
}

/**
 * Bill lines on a phone. Each line is a card (item, quantity × rate, line total); tapping it opens the line in a
 * sheet from the bottom with big boxes, the tax and total worked out as you type. "Add line" opens a new one the
 * same way; a new line closed without an item is dropped again.
 */
function PhoneLines(props: Props) {
  const { lines, readOnly, computed, showCustomerCode } = props
  const { latest, emit, set, pickItem } = useLineEditing(props)
  const [open, setOpen] = useState<{ key: string; isNew: boolean } | null>(null)
  const at = open ? lines.findIndex((l, i) => rowKey(l, i) === open.key) : -1
  const line = at >= 0 ? lines[at] : null
  const c = line ? (computed?.[at] ?? line) : null

  function close() {
    // A new line left without an item was never really added.
    if (open?.isNew && line && !line.item) emit(latest.current.filter((_, j) => j !== at))
    setOpen(null)
  }
  function add() {
    const l = blankLine()
    emit([...latest.current, l])
    setOpen({ key: l._k!, isNew: true })
  }
  const total = computed?.reduce((s, x) => s + Number(x.line_total ?? 0), 0) ?? 0

  return (
    <div>
      {lines.length === 0 && <p className="py-6 text-center text-paragraph-sm text-text-sub-600">No lines yet.</p>}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {lines.map((l, i) => {
          const lc = computed?.[i] ?? l
          const inside = (
            <span className="flex items-center gap-3">
              <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full text-label-xs tabular-nums',
                l.item ? 'bg-primary-alpha-10 text-primary-base' : 'bg-bg-weak-50 text-text-soft-400')}>{i + 1}</span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-label-md text-text-strong-950">{l.item_code || (l.item ? '' : 'Pick an item')}</span>
                  {lc.line_total != null && <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(lc.line_total)}</span>}
                </span>
                {l.description && <span className="truncate text-paragraph-sm text-text-sub-600">{l.description}</span>}
                {l.item ? <span className="text-paragraph-sm tabular-nums text-text-sub-600">
                  {fmtQty(l.qty)}{l.uqc ? ` ${l.uqc.toUpperCase()}` : ''} × ₹{money(l.rate)}
                  {Number(l.discount_pct) ? ` · ${Number(l.discount_pct)}% off` : ''}
                  {lc.gst_rate != null ? ` · GST ${Number(lc.gst_rate)}%` : ''}
                </span> : <span className="text-paragraph-sm text-text-sub-600">Tap to choose the item</span>}
                {l.order_line && <span className="self-start rounded-full bg-primary-alpha-10 px-2 py-0.5 text-paragraph-xs text-primary-base">From order</span>}
              </span>
              {!readOnly && <RiArrowRightSLine className="size-5 shrink-0 text-text-soft-400" aria-hidden />}
            </span>
          )
          return (
            <li key={rowKey(l, i)}>
              {readOnly ? <div className="list-card">{inside}</div> : (
                <button type="button" className="list-card is-button" aria-label={`Line ${i + 1}: ${l.item_code || 'no item yet'}. Tap to change.`}
                  onClick={() => setOpen({ key: rowKey(l, i), isNew: false })}>{inside}</button>
              )}
            </li>
          )
        })}
      </ul>
      {computed && lines.some((l) => l.item) && (
        <div className="mt-2 flex items-baseline justify-between px-1 text-label-md text-text-strong-950">
          <span className="text-text-sub-600">{lines.filter((l) => l.item).length} line{lines.filter((l) => l.item).length === 1 ? '' : 's'}, total</span>
          <span className="tabular-nums">₹{money(total)}</span>
        </div>
      )}
      {!readOnly && (
        <button type="button" onClick={add}
          className="mt-3 flex min-h-12 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stroke-sub-300 text-label-md text-text-sub-600 active:bg-primary-alpha-10 active:text-primary-base">
          <RiAddLine className="size-5" aria-hidden /> Add line
        </button>
      )}

      <Sheet open={Boolean(line)} onClose={close} icon={RiListCheck2}
        title={line ? (open?.isNew ? 'New line' : `Line ${at + 1}`) : ''}
        footer={line && (
          <>
            <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { emit(latest.current.filter((_, j) => j !== at)); setOpen(null) }}>Remove</Button>
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {line && c && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Item">
              <Lookup<Item>
                endpoint="/masters/items/"
                params={{ is_active: 'true' }}
                value={line.item}
                size="medium"
                display={(r) => `${r.code} - ${r.name}`}
                onChange={(id, rec) => void pickItem(at, id, rec)}
                aria-label="Item"
              />
            </Field>
            {line.description && <p className="-mt-2 text-paragraph-sm text-text-sub-600">{line.description}</p>}
            <div className="grid grid-cols-2 gap-3">
              <Field label={line.uqc ? `Quantity (${line.uqc.toUpperCase()})` : 'Quantity'}>
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" placeholder="0" value={line.qty} onChange={(v) => set(at, { qty: v })} />
              </Field>
              <Field label="Rate (₹)">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" placeholder="0.00" value={line.rate} onChange={(v) => set(at, { rate: v })} />
              </Field>
              <Field label="Discount %">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={line.discount_pct} onChange={(v) => set(at, { discount_pct: v })} />
              </Field>
              {showCustomerCode && (
                <Field label="Customer part no.">
                  <TextInput size="medium" value={line.customer_item_code ?? ''} onChange={(v) => set(at, { customer_item_code: v })} />
                </Field>
              )}
            </div>
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 rounded-2xl bg-bg-white-0 p-4 text-paragraph-md ring-1 ring-inset ring-stroke-soft-200">
              <dt className="text-text-sub-600">HSN · GST</dt>
              <dd className="m-0 text-right tabular-nums">{c.hsn_code ? `${c.hsn_code}${c.gst_rate != null ? ` · ${Number(c.gst_rate)}%` : ''}` : '–'}</dd>
              <dt className="text-text-sub-600">Taxable</dt>
              <dd className="m-0 text-right tabular-nums">{c.taxable_value != null ? `₹${money(c.taxable_value)}` : '–'}</dd>
              <dt className="text-text-sub-600">Tax</dt>
              <dd className="m-0 text-right tabular-nums">{c.taxable_value != null ? `₹${money(taxOf(c))}` : '–'}</dd>
              <dt className="text-label-md text-text-strong-950">Line total</dt>
              <dd className="m-0 text-right text-label-md tabular-nums text-text-strong-950">{c.line_total != null ? `₹${money(c.line_total)}` : '–'}</dd>
            </dl>
          </div>
        )}
      </Sheet>
    </div>
  )
}
