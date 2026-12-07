import { RiArrowGoBackLine, RiLinksLine, RiMagicLine, RiScales3Line } from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, qs, type Page } from '../../api/client'
import type { AdjustmentT, Party, PartyBills } from '../../api/types'
import { useSession } from '../../auth/session'
import { Lookup } from '../../components/Lookup'
import {
  Button, Card, cn, EmptyRow, ErrorBanner, FilterBar, InlineField, Notice, PageHeader, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr,
} from '../../components/ui'
import { date, money, today } from '../../format'
import { DOC_TYPES } from './Vouchers'

const num = (v: string | number | null | undefined) => Number(v || 0)

/** Legacy S7061 Payment Allocation: set advances and credit notes against a party's bills (no money moves). */
export function PaymentAllocation() {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const [partyId, setPartyId] = useState<number | null>(null)
  const [side, setSide] = useState<'R' | 'P'>('R')
  const [when, setWhen] = useState(today())
  const [remarks, setRemarks] = useState('')
  const [amounts, setAmounts] = useState<Record<number, string>>({})
  const [notice, setNotice] = useState('')

  const bills = useQuery({
    queryKey: ['/accounts/party-bills', 'party', partyId, side],
    queryFn: () => api<PartyBills>(`/accounts/party-bills/${qs({ party: partyId, side })}`),
    enabled: Boolean(partyId),
  })
  const history = useQuery({
    queryKey: ['/accounts/adjustments', partyId, side],
    queryFn: () => api<Page<AdjustmentT>>(`/accounts/adjustments/${qs({ party: partyId, side })}`),
    enabled: Boolean(partyId),
  })
  const refresh = () => {
    for (const key of ['/accounts/party-bills', '/accounts/adjustments', '/accounts/outstanding']) void queryClient.invalidateQueries({ queryKey: [key] })
  }
  const save = useMutation({
    mutationFn: () => api<AdjustmentT>('/accounts/adjustments/', {
      method: 'POST',
      json: {
        party: partyId, side, date: when, remarks,
        lines: rows.filter((b) => num(amounts[b.id])).map((b) => ({ open_item: b.id, amount: (Math.sign(num(b.outstanding)) * num(amounts[b.id])).toFixed(2) })),
      },
    }),
    onSuccess: (adj) => { setAmounts({}); setRemarks(''); setNotice(`Adjusted ₹ ${money(adj.amount)}.`); refresh() },
  })
  const undo = useMutation({
    mutationFn: (id: number) => api(`/accounts/adjustments/${id}/cancel/`, { method: 'POST', json: {} }),
    onSuccess: () => { setNotice('Adjustment cancelled; the bills are open again.'); refresh() },
  })

  const rows = bills.data?.bills ?? []
  const debits = rows.filter((b) => num(b.outstanding) > 0)
  const credits = rows.filter((b) => num(b.outstanding) < 0)
  const sumOf = (list: typeof rows) => list.reduce((s, b) => s + num(amounts[b.id]), 0)
  const diff = sumOf(debits) - sumOf(credits)

  function autoFill() {
    const totalCredit = credits.reduce((s, b) => s - num(b.outstanding), 0)
    const totalDebit = debits.reduce((s, b) => s + num(b.outstanding), 0)
    let a = Math.min(totalCredit, totalDebit)
    let c = a
    const next: Record<number, string> = {}
    for (const b of [...debits].sort((x, y) => x.doc_date.localeCompare(y.doc_date))) {
      if (a <= 0) break
      const take = Math.min(a, num(b.outstanding))
      next[b.id] = take.toFixed(2)
      a -= take
    }
    for (const b of [...credits].sort((x, y) => x.doc_date.localeCompare(y.doc_date))) {
      if (c <= 0) break
      const take = Math.min(c, -num(b.outstanding))
      next[b.id] = take.toFixed(2)
      c -= take
    }
    setAmounts(next)
  }

  const err = save.error ?? undo.error ?? bills.error
  const table = (list: typeof rows, title: string, empty: string) => (
    <Card title={title} icon={RiLinksLine} bodyClassName="p-3">
      <Table dense>
        <thead><tr><Th>Type</Th><Th>Number</Th><Th>Date</Th><Th align="right">Open</Th><Th align="right">Adjust</Th></tr></thead>
        <tbody>
          {list.map((b) => (
            <Tr key={b.id}>
              <Td muted>{DOC_TYPES[b.doc_type] ?? b.doc_type}</Td>
              <Td strong>{b.doc_number}</Td>
              <Td className="whitespace-nowrap">{date(b.doc_date)}</Td>
              <Td align="right" className="tabular-nums">{money(Math.abs(num(b.outstanding)))}</Td>
              <Td align="right"><TextInput size="xsmall" align="right" className="w-32" type="number" step="any" min="0" aria-label={`Adjust ${b.doc_number}`}
                value={amounts[b.id] ?? ''} onChange={(v) => setAmounts((m) => ({ ...m, [b.id]: v }))} /></Td>
            </Tr>
          ))}
          {list.length === 0 && <EmptyRow colSpan={5} icon={RiLinksLine}>{empty}</EmptyRow>}
        </tbody>
        {list.length > 0 && <tfoot><tr><Tf colSpan={4} align="right" className="font-normal text-text-sub-600">Selected</Tf><Tf align="right" className="tabular-nums">{money(sumOf(list))}</Tf></tr></tfoot>}
      </Table>
    </Card>
  )

  return (
    <div>
      <PageHeader title="Payment allocation" code="S7061" icon={RiScales3Line}
        description="Set a party's advances, on-account payments and credit notes against their open bills. No money moves; only the bills are marked as settled." />
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      <Card flush className="mb-6">
        <FilterBar>
          <div className="w-80"><Lookup<Party> endpoint="/masters/parties/" value={partyId} display={(p) => `${p.code} - ${p.name}`} aria-label="Party" placeholder="Choose a customer or supplier"
            onChange={(pid, p) => { setPartyId(pid); setAmounts({}); setNotice(''); if (p) setSide(p.party_type === 'S' ? 'P' : 'R') }} /></div>
          <Select aria-label="Side" className="w-56" value={side} onChange={(v) => { setSide(v as 'R' | 'P'); setAmounts({}) }}
            options={[{ value: 'R', label: 'Customer bills (sales)' }, { value: 'P', label: 'Supplier bills (purchase)' }]} />
          <InlineField label="Date"><TextInput type="date" className="w-40" value={when} onChange={setWhen} /></InlineField>
          <TextInput className="w-64" aria-label="Remarks" placeholder="Remarks" value={remarks} onChange={setRemarks} />
          <Button size="small" tone="soft" icon={RiMagicLine} disabled={!debits.length || !credits.length} onClick={autoFill}>Oldest first</Button>
          <span className={cn('ml-auto text-paragraph-sm', diff === 0 ? 'text-text-sub-600' : 'text-error-base')}>
            {diff === 0 ? 'Bills and credits match' : `Difference ₹ ${money(Math.abs(diff))}`}
          </span>
          {can('accounts.add_adjustment') && (
            <Button tone="primary" icon={RiLinksLine} disabled={!partyId || diff !== 0 || sumOf(rows) === 0 || save.isPending} onClick={() => { setNotice(''); save.mutate() }}>Adjust</Button>
          )}
        </FilterBar>
      </Card>
      {partyId ? (
        <div className="flex flex-col gap-6">
          <div className="grid items-start gap-6 lg:grid-cols-2">
            {table(debits, side === 'R' ? 'Bills the party owes' : 'Bills we owe', 'No open bills.')}
            {table(credits, 'Advances & credit notes', 'No advances or credit notes to adjust.')}
          </div>
          <Card title="Earlier adjustments" icon={RiArrowGoBackLine} bodyClassName="p-3">
            <Table dense>
              <thead><tr><Th>Date</Th><Th>Bills</Th><Th>Remarks</Th><Th align="right">Amount</Th><Th>Status</Th><Th /></tr></thead>
              <tbody>
                {(history.data?.results ?? []).map((a) => (
                  <Tr key={a.id}>
                    <Td className="whitespace-nowrap">{date(a.date)}</Td>
                    <Td>{a.lines.map((l) => l.doc_number).join(', ')}</Td>
                    <Td muted>{a.remarks}</Td>
                    <Td align="right" className="tabular-nums">{money(a.amount)}</Td>
                    <Td><StatusBadge status={a.is_cancelled ? 'X' : 'P'} label={a.is_cancelled ? 'Cancelled' : 'Done'} /></Td>
                    <Td>{!a.is_cancelled && can('accounts.delete_adjustment') && <Button size="xsmall" tone="ghost" icon={RiArrowGoBackLine} onClick={() => undo.mutate(a.id)} disabled={undo.isPending}>Undo</Button>}</Td>
                  </Tr>
                ))}
                {!history.isLoading && !history.data?.results.length && <EmptyRow colSpan={6} icon={RiArrowGoBackLine}>No adjustments for this party yet.</EmptyRow>}
              </tbody>
            </Table>
          </Card>
        </div>
      ) : <Notice tone="information">Choose a customer or supplier to see their open bills.</Notice>}
    </div>
  )
}
