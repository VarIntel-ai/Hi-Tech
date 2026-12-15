import { useEffect, useState } from 'react'
import { TextArea } from './ui'

/** One address box over the two stored lines (address1, address2: up to 100 characters each, as GST e-invoices allow). */
export const ADDRESS_LINE = 100

/** The two stored lines shown as one block of text. */
export function joinAddress(a1?: string | null, a2?: string | null) {
  return [a1, a2].filter(Boolean).join('\n')
}

/** Splits typed text back into the two stored lines. The first line break, or else the last comma or space
 *  before 100 characters, ends line 1; everything after goes on line 2. */
export function splitAddress(text: string): { address1: string; address2: string } {
  const t = text.replace(/\r/g, '')
  const nl = t.indexOf('\n')
  let cut = nl >= 0 && nl <= ADDRESS_LINE ? nl : -1
  if (cut < 0 && t.length > ADDRESS_LINE) {
    const head = t.slice(0, ADDRESS_LINE + 1)
    const comma = head.lastIndexOf(',')
    cut = comma > ADDRESS_LINE / 2 ? comma : head.lastIndexOf(' ')
    if (cut <= 0) cut = ADDRESS_LINE
  }
  if (cut < 0) return { address1: t, address2: '' }
  const rest = t.slice(cut + (t[cut] === ',' ? 1 : t[cut] === '\n' || t[cut] === ' ' ? 1 : 0))
  return { address1: t.slice(0, cut).trim().replace(/,$/, ''), address2: rest.replace(/\s*\n\s*/g, ', ').trim() }
}

/** The address as one text box. Keeps exactly what is typed (line breaks, spaces) and stores it as two lines. */
export function AddressBox({ address1, address2, onChange, disabled }: {
  address1?: string | null; address2?: string | null; onChange: (lines: { address1: string; address2: string }) => void; disabled?: boolean
}) {
  const [text, setText] = useState(() => joinAddress(address1, address2))
  // Another record opened (or the lines changed from outside): show its address.
  useEffect(() => {
    const mine = splitAddress(text)
    if (mine.address1 !== (address1 ?? '') || mine.address2 !== (address2 ?? '')) setText(joinAddress(address1, address2))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address1, address2])
  return (
    <TextArea rows={3} placeholder="Building, street, area" value={text} disabled={disabled}
      onChange={(v) => { setText(v); onChange(splitAddress(v)) }} />
  )
}
