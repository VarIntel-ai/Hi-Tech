import { api, qs } from '../api/client'
import type { DocLine, Item } from '../api/types'
import { money, qty as fmtQty } from '../format'
import { Lookup } from './Lookup'
import { RiAddLine, RiDeleteBinLine } from '@remixicon/react'
import { useRef, type ReactNode } from 'react'
import { cn, IconButton, Table, Td, TextInput, Th, Tr } from './ui'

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

export function LinesGrid({ lines, onChange, readOnly, computed, party, date, showCustomerCode }: Props) {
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
    set(i, { item: id, item_code: record.code, description: record.name, rate: record.sale_rate, hsn_code: record.hsn_code, uqc: record.uom_code, order_line: null, against_line: null })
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
            const taxAmt = ['cgst_amount', 'sgst_amount', 'igst_amount', 'cess_amount'].reduce((s, k) => s + Number((c as any)[k] ?? 0), 0)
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
