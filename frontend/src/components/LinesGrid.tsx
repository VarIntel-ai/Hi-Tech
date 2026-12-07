import { api, qs } from '../api/client'
import type { DocLine, Item } from '../api/types'
import { money, qty as fmtQty } from '../format'
import { Lookup } from './Lookup'
import { RiAddLine, RiDeleteBinLine } from '@remixicon/react'
import { Button, IconButton, Table, Td, TextInput, Th, Tr } from './ui'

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

export const blankLine = (): DocLine => ({ item: null, description: '', qty: '1', rate: '0', discount_pct: '0', customer_item_code: '' })

export function LinesGrid({ lines, onChange, readOnly, computed, party, date, showCustomerCode }: Props) {
  const set = (i: number, patch: Partial<DocLine>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  async function pickItem(i: number, id: number | null, record: Item | null) {
    if (!id || !record) {
      set(i, { item: null })
      return
    }
    const patch: Partial<DocLine> = { item: id, item_code: record.code, description: record.name, rate: record.sale_rate, order_line: null }
    if (party) {
      try {
        const r = await api<{ rate: string; discount_pct: string; customer_item_code: string }>(
          `/masters/parties/${party}/item-rate/${qs({ item: id, date })}`,
        )
        Object.assign(patch, { rate: r.rate, discount_pct: r.discount_pct, customer_item_code: r.customer_item_code })
      } catch {
        /* keep item defaults */
      }
    }
    set(i, patch)
  }

  return (
    <div>
      <Table dense>
        <thead>
          <tr>
            <Th className="w-8">#</Th>
            <Th className="min-w-[240px]">Item</Th>
            <Th className="min-w-[180px]">Description</Th>
            {showCustomerCode && <Th className="min-w-[130px]">Cust. part no.</Th>}
            <Th align="right">Qty</Th>
            <Th align="right">Rate</Th>
            <Th align="right">Disc. %</Th>
            <Th>HSN</Th>
            <Th align="right">GST %</Th>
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
              <Tr key={line.id ?? `n${i}`}>
                <Td muted>{i + 1}</Td>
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
                  {line.order_line && <div className="mt-0.5 text-paragraph-xs text-primary-base">From order</div>}
                </Td>
                <Td>{readOnly ? line.description : <TextInput size="xsmall" aria-label="Description" value={line.description} onChange={(v) => set(i, { description: v })} />}</Td>
                {showCustomerCode && (
                  <Td>{readOnly ? line.customer_item_code : <TextInput size="xsmall" aria-label="Customer part no." value={line.customer_item_code ?? ''} onChange={(v) => set(i, { customer_item_code: v })} />}</Td>
                )}
                <Td align="right">
                  {readOnly ? fmtQty(line.qty) : <TextInput size="xsmall" align="right" className="w-24" aria-label="Quantity" type="number" step="any" value={line.qty} onChange={(v) => set(i, { qty: v })} />}
                </Td>
                <Td align="right">
                  {readOnly ? money(line.rate) : <TextInput size="xsmall" align="right" className="w-28" aria-label="Rate" type="number" step="any" value={line.rate} onChange={(v) => set(i, { rate: v })} />}
                </Td>
                <Td align="right">
                  {readOnly ? Number(line.discount_pct) : <TextInput size="xsmall" align="right" className="w-20" aria-label="Discount percent" type="number" step="any" value={line.discount_pct} onChange={(v) => set(i, { discount_pct: v })} />}
                </Td>
                <Td muted>{c.hsn_code}</Td>
                <Td align="right" muted>{c.gst_rate != null ? Number(c.gst_rate) : ''}</Td>
                <Td align="right">{c.taxable_value != null ? money(c.taxable_value) : ''}</Td>
                <Td align="right">{c.taxable_value != null ? money(taxAmt) : ''}</Td>
                <Td align="right" strong>{c.line_total != null ? money(c.line_total) : ''}</Td>
                {!readOnly && (
                  <Td>
                    <IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => onChange(lines.filter((_, j) => j !== i))} />
                  </Td>
                )}
              </Tr>
            )
          })}
        </tbody>
      </Table>
      {!readOnly && (
        <Button size="xsmall" tone="soft" icon={RiAddLine} className="mt-3" onClick={() => onChange([...lines, blankLine()])}>
          Add line
        </Button>
      )}
    </div>
  )
}
