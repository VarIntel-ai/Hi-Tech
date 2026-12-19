import {
  RiAddLine, RiArrowDownSLine, RiArrowLeftLine, RiCheckboxCircleFill, RiDeleteBinLine, RiEditBoxLine, RiFileTextLine, RiGlobalLine,
  RiLoader4Line, RiMapPinLine, RiQrCodeLine, RiSearchLine, RiSendPlaneLine, RiShoppingCart2Line, RiUserLine,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import * as Dropdown from '../alignui/dropdown'
import { api, qs } from '../api/client'
import type { EInvoiceRow, Party } from '../api/types'
import { useSession } from '../auth/session'
import { Lookup } from '../components/Lookup'
import { useStates } from '../components/MasterScreen'
import {
  Button, EmptyRow, ErrorBanner, Field, fieldError, IconButton, Modal, Notice, PageHeader, Select, Table, Td, TextArea, TextInput, Th, Tr,
  useDebounced,
} from '../components/ui'
import { date, money } from '../format'
import { PortalSection, Segmented, SubHead } from './EwayBills'
import { Cards, ListCard } from '../components/CardList'
import { AddLineButton, Sheet, SheetTotal, useLineSheet } from '../components/Sheet'
import { useIsPhone } from '../platform/screen'

type Candidate = {
  document_type: 'invoice' | 'note'; document_id: number; number: string; date: string; party_name: string; gstin: string
  amount: string; einvoice_id: number | null; status: string; error: string
}

/** "New e-invoice ▾" on the E-invoice list: from a posted bill, an IRN made on the portal, or typed by hand. */
export function NewEinvoiceMenu() {
  const navigate = useNavigate()
  const [open, setOpen] = useState<'direct' | 'record' | null>(null)
  const items = [
    { key: 'direct', icon: RiSendPlaneLine, label: 'From a posted bill', hint: 'Direct: the ERP asks the IRP for the IRN now', go: () => setOpen('direct') },
    { key: 'record', icon: RiGlobalLine, label: 'IRN made on the portal', hint: 'Enter an IRN generated on the IRP website', go: () => setOpen('record') },
    { key: 'manual', icon: RiEditBoxLine, label: 'Type an invoice by hand', hint: 'Manual: a document that is not in the ERP', go: () => navigate('/gst/einvoices/new') },
  ] as const
  return (
    <>
      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <Button tone="primary" icon={RiAddLine}><span className="inline-flex items-center gap-1">New e-invoice<RiArrowDownSLine className="size-4 opacity-80" /></span></Button>
        </Dropdown.Trigger>
        <Dropdown.Content align="end" className="w-[320px]">
          {items.map((x) => (
            <Dropdown.Item key={x.key} onSelect={x.go}>
              <Dropdown.ItemIcon as={x.icon} />
              <span className="flex min-w-0 flex-col"><span>{x.label}</span><span className="text-paragraph-xs text-text-sub-600">{x.hint}</span></span>
            </Dropdown.Item>
          ))}
        </Dropdown.Content>
      </Dropdown.Root>
      {open === 'direct' && <DirectDialog onClose={() => setOpen(null)} />}
      {open === 'record' && <RecordDialog onClose={() => setOpen(null)} />}
    </>
  )
}

function useCandidates(search: string) {
  const s = useDebounced(search, 300)
  return useQuery({ queryKey: ['/gst/einvoices/candidates', s], queryFn: () => api<Candidate[]>(`/gst/einvoices/candidates/${qs({ search: s })}`) })
}

function DirectDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const list = useCandidates(search)
  const isPhone = useIsPhone()
  const { company } = useSession()
  const off = company !== null && !company.einvoice_enabled
  const key = (c: Candidate) => `${c.document_type}-${c.document_id}`
  const go = async (c: Candidate) => {
    setBusy(key(c)); setErrors((e) => ({ ...e, [key(c)]: '' }))
    try {
      const r = await api<EInvoiceRow>('/gst/einvoices/start/', { method: 'POST', json: { document_type: c.document_type, document_id: c.document_id } })
      void queryClient.invalidateQueries({ queryKey: ['/gst/einvoices'] })
      if (r.status === 'GENERATED') { onClose(); navigate(`/gst/einvoices/${r.id}`) }
      else setErrors((e) => ({ ...e, [key(c)]: r.error || 'The IRP did not issue the IRN; it is queued to try again.' }))
    } catch (e) {
      setErrors((x) => ({ ...x, [key(c)]: (e as Error).message }))
    } finally { setBusy(null) }
  }
  const rows = list.data ?? []
  return (
    <Modal wide title="E-invoice from a posted bill" icon={RiSendPlaneLine} onClose={onClose}
      description="Posted bills and notes of registered buyers that have no IRN yet. Press Get IRN and the ERP asks the IRP now.">
      {off && <Notice tone="warning" className="mb-3">E-invoicing is off for {company?.name}, so the IRP will not be asked. Turn on "E-invoicing applies" in the company settings first.</Notice>}
      <TextInput icon={RiSearchLine} className="mb-3 w-full" placeholder="Bill no. or party" aria-label="Search" value={search} onChange={setSearch} />
      {isPhone ? (
        <Cards items={rows} getKey={key} empty={list.data ? 'Every posted bill has its IRN.' : 'Loading…'} render={(c) => (
          <span className="flex min-w-0 flex-col gap-1.5 text-left">
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate text-label-md text-text-strong-950">{c.number}</span>
              <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(c.amount)}</span>
            </span>
            <span className="truncate text-paragraph-sm text-text-sub-600">{c.party_name} · {date(c.date)} · {c.document_type === 'invoice' ? 'Invoice' : 'Note'}</span>
            {(errors[key(c)] || c.error) && <span className="text-paragraph-xs text-error-base">{errors[key(c)] || c.error}</span>}
            <Button tone="primary" icon={busy === key(c) ? RiLoader4Line : RiQrCodeLine} onClick={() => void go(c)} disabled={busy !== null || off}>
              {busy === key(c) ? 'Asking IRP…' : 'Get IRN'}</Button>
          </span>
        )} />
      ) : (
      <Table dense>
        <thead><tr><Th>Document</Th><Th>Party</Th><Th align="right">Amount (₹)</Th><Th /></tr></thead>
        <tbody>
          {rows.map((c) => (
            <Tr key={key(c)}>
              <Td>
                <div className="whitespace-nowrap text-label-sm text-text-strong-950">{c.number}</div>
                <div className="whitespace-nowrap text-paragraph-xs text-text-sub-600">{date(c.date)} · {c.document_type === 'invoice' ? 'Invoice' : 'Note'}{c.status ? ` · ${c.status.toLowerCase()}` : ''}</div>
              </Td>
              <Td>
                <div className="max-w-64 truncate text-paragraph-sm text-text-strong-950">{c.party_name}</div>
                {(errors[key(c)] || c.error) && <div className="max-w-80 text-paragraph-xs text-error-base">{errors[key(c)] || c.error}</div>}
              </Td>
              <Td align="right" className="tabular-nums">{money(c.amount)}</Td>
              <Td align="right">
                <Button size="xsmall" tone="primary" icon={busy === key(c) ? RiLoader4Line : RiQrCodeLine} onClick={() => void go(c)} disabled={busy !== null || off}>
                  {busy === key(c) ? 'Asking IRP…' : 'Get IRN'}</Button>
              </Td>
            </Tr>
          ))}
          {list.data && rows.length === 0 && <EmptyRow colSpan={4} icon={RiCheckboxCircleFill}>Every posted bill has its IRN.</EmptyRow>}
        </tbody>
      </Table>
      )}
    </Modal>
  )
}

function RecordDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [pick, setPick] = useState<Candidate | null>(null)
  const [f, setF] = useState({ irn: '', ack_no: '', ack_date: '', signed_qr: '' })
  const list = useCandidates(search)
  const save = useMutation({
    mutationFn: () => api<EInvoiceRow>('/gst/einvoices/record/', { method: 'POST', json: { document_type: pick?.document_type, document_id: pick?.document_id, ...f } }),
    onSuccess: (r) => { void queryClient.invalidateQueries({ queryKey: ['/gst/einvoices'] }); onClose(); navigate(`/gst/einvoices/${r.id}`) },
  })
  const err = save.error
  return (
    <Modal wide title="Enter an IRN made on the portal" icon={RiGlobalLine} onClose={onClose}
      description="When the IRN was generated on the government IRP website, enter it here so the ERP prints the QR and tracks it. Nothing is sent."
      footer={<>
        <Button onClick={onClose}>Close</Button>
        <Button tone="primary" icon={RiCheckboxCircleFill} onClick={() => save.mutate()} disabled={!pick || save.isPending}>{save.isPending ? 'Saving…' : 'Save IRN'}</Button>
      </>}>
      <div className="flex flex-col gap-5">
        <div>
          <div className="mb-2 text-label-sm text-text-strong-950">1. The bill it belongs to</div>
          {pick ? (
            <div className="flex items-center gap-3 rounded-xl bg-primary-alpha-10 px-4 py-3">
              <RiFileTextLine className="size-5 text-primary-base" />
              <div className="min-w-0 flex-1">
                <div className="text-label-sm text-text-strong-950">{pick.number} · {pick.party_name}</div>
                <div className="text-paragraph-xs text-text-sub-600">{date(pick.date)} · ₹ {money(pick.amount)}</div>
              </div>
              <Button size="xsmall" onClick={() => setPick(null)}>Change</Button>
            </div>
          ) : <>
            <TextInput icon={RiSearchLine} className="mb-2 w-full" placeholder="Bill no. or party" aria-label="Search bills" value={search} onChange={setSearch} />
            <div className="max-h-52 overflow-y-auto rounded-xl ring-1 ring-inset ring-stroke-soft-200">
              {(list.data ?? []).map((c) => (
                <button key={`${c.document_type}-${c.document_id}`} type="button" onClick={() => setPick(c)}
                  className="flex w-full items-center gap-3 border-b border-stroke-soft-200 px-3 py-2 text-left last:border-0 hover:bg-bg-weak-50">
                  <span className="w-40 shrink-0 text-label-sm text-text-strong-950">{c.number}</span>
                  <span className="min-w-0 flex-1 truncate text-paragraph-sm text-text-sub-600">{c.party_name}</span>
                  <span className="text-paragraph-sm tabular-nums text-text-strong-950">{money(c.amount)}</span>
                </button>
              ))}
              {list.data?.length === 0 && <div className="p-4 text-center text-paragraph-sm text-text-sub-600">No posted bills without an IRN.</div>}
            </div>
          </>}
          {fieldError(err, 'document_id') && <p className="m-0 mt-1 text-paragraph-xs text-error-base">{fieldError(err, 'document_id')}</p>}
        </div>
        <div>
          <div className="mb-2 text-label-sm text-text-strong-950">2. What the portal showed</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="IRN" required wide error={fieldError(err, 'irn')} hint="64 characters">
              <TextInput className="font-mono" value={f.irn} maxLength={64} onChange={(v) => setF({ ...f, irn: v.trim() })} /></Field>
            <Field label="Ack no." required error={fieldError(err, 'ack_no')}><TextInput className="font-mono" value={f.ack_no} maxLength={20} onChange={(v) => setF({ ...f, ack_no: v.replace(/\D/g, '') })} /></Field>
            <Field label="Ack date and time" required error={fieldError(err, 'ack_date')}><TextInput type="datetime-local" value={f.ack_date} onChange={(v) => setF({ ...f, ack_date: v })} /></Field>
            <Field label="Signed QR code" wide hint="Optional, but needed to print the QR on the invoice. Copy it from the portal's JSON or download.">
              <TextArea rows={3} value={f.signed_qr} onChange={(v) => setF({ ...f, signed_qr: v })} /></Field>
          </div>
        </div>
        <ErrorBanner error={err && !fieldError(err, 'irn') && !fieldError(err, 'ack_no') && !fieldError(err, 'ack_date') ? err : null} />
      </div>
    </Modal>
  )
}

/* ---------- Manual: typed by hand, laid out like the IRP portal's "Generate IRN" form ---------- */

const SUPPLY = [
  { value: 'B2B', label: 'B2B (registered buyer)' }, { value: 'SEZWP', label: 'SEZ with payment' }, { value: 'SEZWOP', label: 'SEZ without payment' },
  { value: 'EXPWP', label: 'Export with payment' }, { value: 'EXPWOP', label: 'Export without payment' }, { value: 'DEXP', label: 'Deemed export' },
]
const DOC = [{ value: 'INV', label: 'Invoice' }, { value: 'CRN', label: 'Credit note' }, { value: 'DBN', label: 'Debit note' }]
const RATES = ['0', '0.1', '0.25', '1', '1.5', '3', '5', '6', '7.5', '12', '18', '28', '40'].map((r) => ({ value: r, label: `${r}%` }))
type Line = { description: string; hsn: string; qty: string; unit: string; rate: string; discount: string; gst_rate: string }
const blank = (): Line => ({ description: '', hsn: '', qty: '1', unit: 'NOS', rate: '0', discount: '0', gst_rate: '18' })
const num = (v: unknown) => Number(v || 0)
const r2 = (v: number) => Math.round(v * 100) / 100

/** Items of a typed-in e-invoice on a phone: a card per item, its fields in a sheet. */
function ManualPhoneLines({ lines, calc, lineErr, setLine, removeLine, addLine }: {
  lines: Line[]; calc: { taxable: number; total: number }[]; lineErr: (i: number) => string | undefined
  setLine: (i: number, p: Partial<Line>) => void; removeLine: (i: number) => void; addLine: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.description && !lines[i]?.hsn, removeLine)
  const l = open ? lines[open.i] : undefined
  return (
    <div>
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ i }) => i} empty="No items yet."
        onOpen={({ i }) => setOpen({ i, isNew: false })}
        render={({ x, i }) => (
          <ListCard title={x.description || <span className="text-text-sub-600">Describe the item</span>} right={`₹${money(calc[i]?.total ?? 0)}`}
            subtitle={`${x.qty} ${x.unit} × ₹${money(x.rate)}${num(x.discount) ? ` − ₹${money(x.discount)}` : ''} · GST ${x.gst_rate}%`}
            meta={x.hsn ? `HSN ${x.hsn}` : 'No HSN'}
            status={lineErr(i) ? <span className="text-label-sm text-error-base">Check</span> : undefined} />
        )} />
      <AddLineButton label="Add item" onClick={() => setOpen({ i: addLine(), isNew: true })} />
      <Sheet open={Boolean(l)} onClose={close} icon={RiShoppingCart2Line} title={open?.isNew ? 'New item' : l?.description || `Item ${(open?.i ?? 0) + 1}`}
        footer={l && (
          <>
            {lines.length > 1 && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(open!.i); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && open && (
          <div className="flex flex-col gap-4 pb-2">
            {lineErr(open.i) && <Notice tone="error">{lineErr(open.i)}</Notice>}
            <Field label="Description"><TextInput size="medium" value={l.description} maxLength={300} onChange={(v) => setLine(open.i, { description: v })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="HSN / SAC"><TextInput size="medium" className="font-mono" inputMode="numeric" value={l.hsn} maxLength={8} onChange={(v) => setLine(open.i, { hsn: v.replace(/\D/g, '') })} /></Field>
              <Field label="GST"><Select size="medium" value={l.gst_rate} options={RATES} onChange={(v) => setLine(open.i, { gst_rate: String(v) })} /></Field>
              <Field label="Quantity"><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.qty} onChange={(v) => setLine(open.i, { qty: v })} /></Field>
              <Field label="Unit"><TextInput size="medium" value={l.unit} maxLength={8} onChange={(v) => setLine(open.i, { unit: v.toUpperCase() })} /></Field>
              <Field label="Rate (₹)"><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.rate} onChange={(v) => setLine(open.i, { rate: v })} /></Field>
              <Field label="Discount (₹)"><TextInput size="medium" type="number" inputMode="decimal" align="right" value={l.discount} onChange={(v) => setLine(open.i, { discount: v })} /></Field>
            </div>
            <SheetTotal label={`Taxable ₹${money(calc[open.i]?.taxable ?? 0)} · total`} value={`₹${money(calc[open.i]?.total ?? 0)}`} />
          </div>
        )}
      </Sheet>
    </div>
  )
}

export function EInvoiceNew() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { company } = useSession()
  const states = useStates()
  const stateOptions = (states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))
  const stateCode = (id: number | null | undefined) => (states.data ?? []).find((s) => s.id === id)?.code
  const [doc, setDoc] = useState({ doc_type: 'INV', doc_no: '', doc_date: new Date().toISOString().slice(0, 10), supply_type: 'B2B', reverse_charge: false })
  const [orig, setOrig] = useState({ no: '', date: '' })
  const [party, setParty] = useState<number | null>(null)
  const [buyer, setBuyer] = useState({ gstin: '', name: '', address: '', place: '', pincode: '', state: null as number | null, pos: null as number | null })
  const [lines, setLines] = useState<Line[]>([blank()])
  const [other, setOther] = useState({ other_charges: '0', round_off: '0' })
  const setLine = (i: number, p: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)))
  const exportSupply = doc.supply_type.startsWith('EXP')
  const inter = exportSupply || doc.supply_type.startsWith('SEZ') || (stateCode(buyer.pos ?? buyer.state) ?? '') !== (stateCode(company?.state) ?? '')

  const pickParty = async (pid: number | null) => {
    setParty(pid)
    if (!pid) return
    const p = await api<{ to_gstin: string; to_name: string; to_address: string; to_place: string; to_pincode: string; to_state: number }>(`/gst/eway-bills/prefill/${qs({ party: pid })}`)
    setBuyer({ gstin: p.to_gstin ?? '', name: p.to_name ?? '', address: p.to_address ?? '', place: p.to_place ?? '', pincode: p.to_pincode ?? '', state: p.to_state ?? null, pos: p.to_state ?? null })
  }

  const calc = lines.map((l) => {
    const amount = r2(num(l.qty) * num(l.rate))
    const taxable = r2(amount - num(l.discount))
    const tax = r2((taxable * num(l.gst_rate)) / 100)
    return { amount, taxable, tax, total: r2(taxable + tax) }
  })
  const taxable = r2(calc.reduce((s, c) => s + c.taxable, 0))
  const tax = r2(calc.reduce((s, c) => s + c.tax, 0))
  const total = r2(taxable + tax + num(other.other_charges) + num(other.round_off))

  const send = useMutation({
    mutationFn: () => api<EInvoiceRow>('/gst/einvoices/manual/', {
      method: 'POST', json: { ...doc, buyer, lines, ...other, original: doc.doc_type === 'INV' ? undefined : orig },
    }),
    onSuccess: (r) => { void queryClient.invalidateQueries({ queryKey: ['/gst/einvoices'] }); navigate(`/gst/einvoices/${r.id}`) },
  })
  const err = send.error
  const lineErr = (i: number) => fieldError(err, `lines.${i + 1}`)
  const isPhone = useIsPhone()

  return (
    <div>
      <PageHeader title="New e-invoice" code="S5052E" icon={RiQrCodeLine} description="Typed by hand for a document that is not in the ERP. Laid out like the IRP portal.">
        <Button icon={RiArrowLeftLine} onClick={() => navigate('/gst/einvoices')}>List</Button>
      </PageHeader>
      <Notice tone="information">Bills made in the ERP get their IRN on their own page. Use this only for a document that is not in the ERP; it is not added to the books or GSTR-1.</Notice>
      {err != null && <Notice tone="error"><b>IRN not generated.</b> Fix what is marked below and press Generate IRN again.</Notice>}

      <div className="flex flex-col gap-6">
        <PortalSection n={1} title="Document details">
          <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Supply type" required error={fieldError(err, 'supply_type')}><Select value={doc.supply_type} options={SUPPLY} onChange={(v) => setDoc({ ...doc, supply_type: String(v) })} /></Field>
            <Field label="Reverse charge" required><Segmented value={doc.reverse_charge ? 'Y' : 'N'} options={[{ value: 'N', label: 'No' }, { value: 'Y', label: 'Yes' }]} onChange={(v) => setDoc({ ...doc, reverse_charge: v === 'Y' })} /></Field>
            <Field label="Document type" required wide><Segmented value={doc.doc_type} options={DOC} onChange={(v) => setDoc({ ...doc, doc_type: v })} /></Field>
            <Field label="Document no." required error={fieldError(err, 'doc_no')} hint="Up to 16 letters, digits, / and -">
              <TextInput value={doc.doc_no} maxLength={16} onChange={(v) => setDoc({ ...doc, doc_no: v.toUpperCase() })} /></Field>
            <Field label="Document date" required error={fieldError(err, 'doc_date')}><TextInput type="date" value={doc.doc_date} onChange={(v) => setDoc({ ...doc, doc_date: v })} /></Field>
            {doc.doc_type !== 'INV' && <>
              <Field label="Original invoice no." required error={fieldError(err, 'original')}><TextInput value={orig.no} maxLength={16} onChange={(v) => setOrig({ ...orig, no: v.toUpperCase() })} /></Field>
              <Field label="Original invoice date" required><TextInput type="date" value={orig.date} onChange={(v) => setOrig({ ...orig, date: v })} /></Field>
            </>}
          </div>
        </PortalSection>

        <PortalSection n={2} title="Supplier and recipient" bodyClassName="p-0">
          <div className="grid lg:grid-cols-2">
            <div className="flex flex-col gap-4 p-5">
              <SubHead icon={RiMapPinLine}>Supplier (you)</SubHead>
              {fieldError(err, 'seller') && <p className="m-0 text-paragraph-xs text-error-base">{fieldError(err, 'seller')}</p>}
              <div className="rounded-xl bg-bg-weak-50 p-4 text-paragraph-sm ring-1 ring-inset ring-stroke-soft-200">
                <div className="text-label-md text-text-strong-950">{company?.legal_name || company?.name}</div>
                <div className="font-mono text-paragraph-xs text-text-sub-600">{company?.gstin || 'No GSTIN in Company settings'}</div>
                <div className="mt-1 text-text-sub-600">{[company?.address1, company?.address2].filter(Boolean).join(', ')}</div>
                <div className="text-text-strong-950">{company?.city} {company?.pincode} · {company?.state_name}</div>
              </div>
              <p className="m-0 text-paragraph-xs text-text-sub-600">From Company settings. The IRN is issued under this GSTIN.</p>
            </div>
            <div className="flex flex-col gap-4 border-t border-stroke-soft-200 p-5 lg:border-l lg:border-t-0">
              <SubHead icon={RiUserLine}>Recipient (buyer)</SubHead>
              <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
                <Field label="Party" wide hint="Optional: fills the details below from the party master">
                  <Lookup<Party> endpoint="/masters/parties/" value={party} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => void pickParty(pid)} aria-label="Party" />
                </Field>
                <Field label="GSTIN" required={!exportSupply} error={fieldError(err, 'buyer.gstin')} hint={exportSupply ? 'URP for exports' : undefined}>
                  <TextInput className="font-mono" value={exportSupply ? 'URP' : buyer.gstin} disabled={exportSupply} maxLength={15} onChange={(v) => setBuyer({ ...buyer, gstin: v.toUpperCase() })} /></Field>
                <Field label="Legal name" required error={fieldError(err, 'buyer.name')}><TextInput value={buyer.name} maxLength={100} onChange={(v) => setBuyer({ ...buyer, name: v })} /></Field>
                <Field label="Address" required wide error={fieldError(err, 'buyer.address')}><TextInput value={buyer.address} maxLength={100} onChange={(v) => setBuyer({ ...buyer, address: v })} /></Field>
                <Field label="Place" required><TextInput value={buyer.place} maxLength={50} onChange={(v) => setBuyer({ ...buyer, place: v })} /></Field>
                <Field label="PIN code" required={!exportSupply} error={fieldError(err, 'buyer.pincode')}><TextInput className="font-mono" value={buyer.pincode} maxLength={6} onChange={(v) => setBuyer({ ...buyer, pincode: v.replace(/\D/g, '') })} /></Field>
                <Field label="State" required={!exportSupply} error={fieldError(err, 'buyer.state')}><Select value={buyer.state ?? ''} options={stateOptions} onChange={(v) => setBuyer({ ...buyer, state: v ? Number(v) : null, pos: buyer.pos ?? (v ? Number(v) : null) })} /></Field>
                <Field label="Place of supply" hint={!exportSupply && !buyer.state && !buyer.pos ? 'Decides IGST or CGST + SGST' : inter ? 'Other state: IGST' : 'Same state: CGST + SGST'}><Select value={buyer.pos ?? ''} placeholder="Same as state" options={stateOptions} onChange={(v) => setBuyer({ ...buyer, pos: v ? Number(v) : null })} /></Field>
              </div>
            </div>
          </div>
        </PortalSection>

        <PortalSection n={3} title="Item details" bodyClassName="p-0" note={fieldError(err, 'lines') ?? 'HSN for goods, SAC (starting 99) for services'}
          actions={isPhone ? undefined : <Button size="xsmall" icon={RiAddLine} onClick={() => setLines([...lines, blank()])}>Add item</Button>}>
          <div className="p-3">
            {isPhone ? (
              <ManualPhoneLines lines={lines} calc={calc} lineErr={lineErr} setLine={setLine}
                removeLine={(i) => setLines((ls) => ls.filter((_, j) => j !== i))}
                addLine={() => { setLines((ls) => [...ls, blank()]); return lines.length }} />
            ) : (
            <Table dense>
              <thead><tr>
                <Th>#</Th><Th>Description</Th><Th>HSN / SAC</Th><Th align="right">Qty</Th><Th>Unit</Th><Th align="right">Rate (₹)</Th><Th align="right">Discount (₹)</Th>
                <Th>GST</Th><Th align="right">Taxable (₹)</Th><Th align="right">Total (₹)</Th><Th />
              </tr></thead>
              <tbody>
                {lines.map((l, i) => (
                  <Tr key={i}>
                    <Td muted className="w-8 tabular-nums">{i + 1}</Td>
                    <Td className="min-w-52"><TextInput aria-label="Description" value={l.description} maxLength={300} onChange={(v) => setLine(i, { description: v })} />
                      {lineErr(i) && <div className="mt-1 text-paragraph-xs text-error-base">{lineErr(i)}</div>}</Td>
                    <Td className="w-28"><TextInput aria-label="HSN" className="font-mono" value={l.hsn} maxLength={8} hasError={Boolean(lineErr(i))} onChange={(v) => setLine(i, { hsn: v.replace(/\D/g, '') })} /></Td>
                    <Td className="w-24"><TextInput aria-label="Qty" type="number" align="right" value={l.qty} onChange={(v) => setLine(i, { qty: v })} /></Td>
                    <Td className="w-20"><TextInput aria-label="Unit" value={l.unit} maxLength={8} onChange={(v) => setLine(i, { unit: v.toUpperCase() })} /></Td>
                    <Td className="w-28"><TextInput aria-label="Rate" type="number" align="right" value={l.rate} onChange={(v) => setLine(i, { rate: v })} /></Td>
                    <Td className="w-28"><TextInput aria-label="Discount" type="number" align="right" value={l.discount} onChange={(v) => setLine(i, { discount: v })} /></Td>
                    <Td className="w-24"><Select aria-label="GST rate" value={l.gst_rate} options={RATES} onChange={(v) => setLine(i, { gst_rate: String(v) })} /></Td>
                    <Td align="right" className="whitespace-nowrap tabular-nums">{money(calc[i].taxable)}</Td>
                    <Td align="right" className="whitespace-nowrap tabular-nums text-text-strong-950">{money(calc[i].total)}</Td>
                    <Td className="w-10">{lines.length > 1 && <IconButton icon={RiDeleteBinLine} label="Remove item" onClick={() => setLines(lines.filter((_, j) => j !== i))} />}</Td>
                  </Tr>
                ))}
                {lines.length === 0 && <EmptyRow colSpan={11} icon={RiShoppingCart2Line}>No items yet.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </div>
        </PortalSection>

        <PortalSection n={4} title="Value details" note="Worked out from the items; taxes go as IGST or as CGST + SGST by the place of supply">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
            <ValueTile k="Taxable" v={taxable} />
            <ValueTile k="CGST" v={inter ? 0 : r2(tax / 2)} />
            <ValueTile k="SGST" v={inter ? 0 : r2(tax / 2)} />
            <ValueTile k="IGST" v={inter ? tax : 0} />
            <Field label="Other charges"><TextInput type="number" align="right" value={other.other_charges} onChange={(v) => setOther({ ...other, other_charges: v })} /></Field>
            <Field label="Round off"><TextInput type="number" align="right" value={other.round_off} onChange={(v) => setOther({ ...other, round_off: v })} /></Field>
            <ValueTile k="Total invoice value" v={total} strong />
          </div>
        </PortalSection>

        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-2xl bg-bg-white-0/90 px-5 py-3 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200 backdrop-blur">
          <span className="flex-1 text-paragraph-sm text-text-sub-600">
            {lines.length} item{lines.length === 1 ? '' : 's'} · Total invoice value <strong className="text-label-lg tabular-nums text-text-strong-950">₹ {money(total)}</strong>
          </span>
          <Button tone="primary" icon={send.isPending ? RiLoader4Line : RiQrCodeLine} onClick={() => send.mutate()} disabled={send.isPending}>
            {send.isPending ? 'Asking IRP…' : 'Generate IRN'}</Button>
        </div>
      </div>
    </div>
  )
}

function ValueTile({ k, v, strong }: { k: string; v: number; strong?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-label-sm text-text-strong-950">{k}</span>
      <span className={`flex h-9 items-center justify-end rounded-lg px-3 tabular-nums ring-1 ring-inset ring-stroke-soft-200 ${strong ? 'bg-primary-alpha-10 text-label-md text-text-strong-950' : 'bg-bg-weak-50 text-paragraph-sm text-text-strong-950'}`}>{money(v)}</span>
    </div>
  )
}
