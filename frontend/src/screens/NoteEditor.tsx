import { ShareMenu } from '../components/ShareMenu'
import { DocThroughField } from '../components/DocThrough'
import {
  RiAddLine, RiArrowLeftLine, RiCalculatorLine, RiCloseCircleLine, RiExchangeDollarLine, RiFileCopyLine, RiFileTextLine, RiInformationLine, RiQrCodeLine,
  RiSaveLine, RiSendPlaneLine, RiShoppingCart2Line, RiTimeLine, RiTruckLine, RiUser3Line,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, type Page } from '../api/client'
import type { DocLine, Location, NumberSeries, Party, SalesInvoice, SalesNote } from '../api/types'
import { useSession } from '../auth/session'
import { blankLine, LinesGrid } from '../components/LinesGrid'
import { Lookup } from '../components/Lookup'
import { Button, ButtonLink, Card, ErrorBanner, Facts, Field, fieldError, FormGrid, Loading, Notice, PageHeader, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Th } from '../components/ui'
import { dateTime, date as fmtDate, money, qty as fmtQty, today } from '../format'
import { Totals } from './InvoiceEditor'
import { SeriesSelect, useDocSeries } from '../series'

type Form = Omit<Partial<SalesNote>, 'lines'> & { lines: DocLine[] }

const REASONS = [
  { value: 'RATE', label: 'Rate difference' },
  { value: 'REJ', label: 'Rejection / return (goods come back into stock)' },
  { value: 'WRONG', label: 'Wrong bill / correction (job work parts go back on the challans)' },
  { value: 'SHORT', label: 'Short supply' },
  { value: 'OTHER', label: 'Other' },
]

/** The reason the GST return asks for; left empty, the usual one for the note's reason is used. */
const GST_REASONS = [
  { value: '', label: 'Usual for the reason' },
  { value: '01', label: '01 Sales return' },
  { value: '02', label: '02 Post sale discount' },
  { value: '03', label: '03 Deficiency in service' },
  { value: '04', label: '04 Correction in invoice' },
  { value: '05', label: '05 Change in place of supply' },
  { value: '06', label: '06 Finalization of provisional assessment' },
  { value: '07', label: '07 Others' },
]

/** Reasons where the quantity is what is credited back, so a line takes the bill line's rate. */
const QTY_REASONS = ['REJ', 'WRONG', 'SHORT']

/** Debit and credit notes against sales (legacy S7055 DC_GST). */
/** A new credit note and a new debit note (?type=DN) are separate editors, so switching between the two shortcuts while one
 *  is open starts the right kind of note instead of keeping the first one's form. */
export function NoteEditor() {
  const { id } = useParams()
  const [params] = useSearchParams()
  return <NoteForm key={`${id}:${id === 'new' ? (params.get('type') ?? '') : ''}`} />
}

function NoteForm() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can, company } = useSession()
  // A new note opens as a debit note when asked for one (?type=DN, as the home page's shortcut does); otherwise as a credit note.
  const [params] = useSearchParams()
  const [form, setForm] = useState<Form>({ note_type: isNew && params.get('type') === 'DN' ? 'DN' : 'CN', reason: 'RATE', date: today(), lines: [blankLine()], remarks: '', against_invoice: null, location: null, gst_reason: '', customer_ref_no: '', customer_ref_date: null, vehicle_no: '', driver_name: '', transporter_name: '', packages: 0, packing_note: '', doc_through: '' })
  const [cancelling, setCancelling] = useState(false)
  const [notice, setNotice] = useState('')

  const note = useQuery({ queryKey: ['/sales/notes', id], queryFn: () => api<SalesNote>(`/sales/notes/${id}/`), enabled: !isNew })
  const docType = form.note_type === 'DN' ? 'DN' : 'CN'
  const series = useQuery({
    queryKey: ['/number-series', docType],
    queryFn: () => api<NumberSeries[]>(`/number-series/?doc_type=${docType}&is_active=true`),
  })
  const locations = useQuery({
    queryKey: ['/masters/locations', 'all'],
    queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200'),
  })

  useEffect(() => {
    if (note.data) setForm({ ...note.data })
  }, [note.data])
  const status = note.data?.status ?? 'D'
  // A note is issued under the GSTIN of the invoice it corrects (else its store's): offer only that GSTIN's series.
  const againstInvoice = useQuery({
    queryKey: ['/sales/invoices', form.against_invoice],
    queryFn: () => api<SalesInvoice & { seller_gstin?: string }>(`/sales/invoices/${form.against_invoice}/`),
    enabled: Boolean(form.against_invoice),
  })
  const sellerGstin = (form.against_invoice ? againstInvoice.data?.seller_gstin : undefined)
    ?? locations.data?.results.find((l) => l.id === form.location)?.seller_gstin ?? ''
  const gstinSeries = useMemo(
    () => (series.data ?? []).filter((s) => !s.gstin || !sellerGstin || s.gstin === sellerGstin),
    [series.data, sellerGstin],
  )
  const seriesList = useDocSeries(gstinSeries, form.date, form.series, status === 'D', (id) => setForm((f) => ({ ...f, series: id })))

  const editable = status === 'D' && (isNew ? can('sales.add_salesnote') : can('sales.change_salesnote'))
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const billLines = againstInvoice.data?.lines ?? []
  const setLine = (i: number, patch: Partial<DocLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  // A bill line as a note line: same item, the billed quantity, and the bill's rate (zero for a rate difference).
  const fromBillLine = (b: DocLine): DocLine => ({
    ...blankLine(), item: b.item, item_code: b.item_code, description: b.description, qty: b.qty,
    rate: QTY_REASONS.includes(form.reason ?? '') ? b.rate : '0', discount_pct: b.discount_pct, hsn_code: b.hsn_code, uqc: b.uqc,
    against_line: b.id ?? null,
  })
  // Add a bill line to the note.
  const addBillLine = (b: DocLine) => set({ lines: [...form.lines.filter((l) => l.item), fromBillLine(b)] })
  // A full return or a rate correction usually covers all the bill's items: copy them in to edit, not retype.
  const copyBillLines = () => set({ lines: billLines.filter((l) => l.item).map(fromBillLine) })

  const payload = () => ({
    ...form,
    customer_ref_date: form.customer_ref_date || null,
    packages: form.packages || 0,
    lines: form.lines.filter((l) => l.item).map(({ item, description, qty, rate, discount_pct, against_line, pack_qty, packets, box_breakdown }) => ({
      item, description, qty, rate, discount_pct: discount_pct || '0', against_line: against_line ?? null,
      pack_qty: pack_qty || '0', packets: packets || 0, box_breakdown: box_breakdown ?? '',
    })),
  })
  const save = useMutation({
    mutationFn: () =>
      isNew ? api<SalesNote>('/sales/notes/', { method: 'POST', json: payload() }) : api<SalesNote>(`/sales/notes/${id}/`, { method: 'PUT', json: payload() }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/sales/notes', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/sales/notes'] })
      setNotice('Draft saved. Check the totals, then post.')
      if (isNew) navigate(`/sales/notes/${saved.id}`, { replace: true })
    },
  })
  const action = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'post' | 'cancel'; body?: unknown }) => {
      if (verb === 'post' && editable) await save.mutateAsync() // post what is on screen, not the last save
      return api<SalesNote>(`/sales/notes/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (_, { verb }) => {
      void queryClient.invalidateQueries({ queryKey: ['/sales/notes'] })
      setCancelling(false)
      setNotice(verb === 'post' ? 'Note posted.' : 'Note cancelled.')
    },
  })

  if (!isNew && note.isLoading) return <Loading />
  const err = save.error ?? action.error
  const label = form.note_type === 'DN' ? 'debit note' : 'credit note'
  const title = isNew ? `New ${label}` : note.data?.number ? `${note.data.note_type_display} ${note.data.number}` : `Draft ${label} #${id}`
  const einv = note.data?.einvoice

  return (
    <div>
      <PageHeader
        title={title}
        code="S7055"
        icon={RiExchangeDollarLine}
        description="Debit and credit notes against sales invoices."
        badge={!isNew ? <StatusBadge status={status} label={note.data?.status_display} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/sales/notes">List</ButtonLink>
        {!isNew && <ShareMenu pdf={`/sales/notes/${id}/pdf/?copies=1`} fileName={String(title)} />}
        {status === 'P' && can('sales.cancel_salesnote') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel note</Button>}
        {editable && <Button icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save draft</Button>}
        {!isNew && status === 'D' && can('sales.post_salesnote') && (
          <Button tone="primary" icon={RiSendPlaneLine} onClick={() => action.mutate({ verb: 'post' })} disabled={action.isPending}>Post</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}

      <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 grid min-w-0 items-start gap-6 border-0 p-0 lg:grid-cols-2">
          <Card title="Customer" icon={RiUser3Line} description="The note usually follows an earlier invoice">
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Customer" error={fieldError(err, 'party')} wide>
                <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`}
                  onChange={(pid) => set({ party: pid ?? undefined, against_invoice: null })} aria-label="Customer" />
              </Field>
              <Field label="Against invoice" error={fieldError(err, 'against_invoice')} wide hint="Recommended: the note takes the invoice's tax treatment">
                <Lookup<SalesInvoice> endpoint="/sales/invoices/" value={form.against_invoice ?? null} disabled={!form.party}
                  params={{ party: form.party, status: 'P' }}
                  display={(i) => `${i.number} · ${fmtDate(i.date)} · ₹${money(i.grand_total)}`}
                  onChange={(iid) => set({ against_invoice: iid, lines: form.lines.map((l) => ({ ...l, against_line: null })) })} aria-label="Against invoice" />
              </Field>
              <Field label="Customer's debit note no." hint="The number on the customer's own debit note">
                <TextInput value={form.customer_ref_no ?? ''} onChange={(v) => set({ customer_ref_no: v })} maxLength={30} />
              </Field>
              <Field label="Debit note date">
                <TextInput type="date" value={form.customer_ref_date ?? ''} onChange={(v) => set({ customer_ref_date: v || null })} />
              </Field>
              {editable && form.against_invoice && (
                <div className="col-span-full flex flex-wrap items-center gap-2">
                  <Button icon={RiFileCopyLine} onClick={copyBillLines} disabled={!againstInvoice.data}>Copy the bill's items</Button>
                  <span className="text-paragraph-xs text-text-sub-600">
                    {QTY_REASONS.includes(form.reason ?? '') ? 'Items, quantities and rates come over; change what differs.' : 'Quantities come over; enter the rate difference on each line.'}
                  </span>
                </div>
              )}
              <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} maxLength={300} /></Field>
            </FormGrid>
          </Card>
          <Card title="Note details" icon={RiFileTextLine} description="Type, series, date and reason">
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Note type" wide>
                <Select value={form.note_type ?? 'CN'} disabled={!isNew} onChange={(v) => set({ note_type: v as 'CN' | 'DN', series: undefined })}
                  options={[{ value: 'CN', label: 'Credit note (reduces what the customer owes)' }, { value: 'DN', label: 'Debit note (increases it)' }]} />
              </Field>
              <Field label="Series" error={fieldError(err, 'series')}>
                <SeriesSelect list={seriesList} value={form.series} disabled={status !== 'D'} onChange={(id) => set({ series: id })} />
              </Field>
              <Field label="Number"><TextInput readOnly value={form.number || '(on posting)'} /></Field>
              <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
              <Field label="Reason"><Select value={form.reason ?? 'RATE'} options={REASONS} onChange={(v) => set({ reason: v as SalesNote['reason'] })} /></Field>
              <Field label="GST reason"><Select value={form.gst_reason ?? ''} options={GST_REASONS} onChange={(v) => set({ gst_reason: v as SalesNote['gst_reason'] })} /></Field>
              {form.reason === 'REJ' && form.note_type === 'CN' && (
                <Field label="Receive goods into" error={fieldError(err, 'location')} wide>
                  <Select value={form.location ?? ''} placeholder="Select location" onChange={(v) => set({ location: v ? Number(v) : null })}
                    options={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: `${l.code} - ${l.name}` }))} />
                </Field>
              )}
            </FormGrid>
          </Card>
          <Card title="Transport" icon={RiTruckLine} description="How returned goods came back: printed on the note">
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Vehicle no." error={fieldError(err, 'vehicle_no')}>
                <TextInput value={form.vehicle_no ?? ''} maxLength={15} onChange={(v) => set({ vehicle_no: v.toUpperCase().replace(/\s/g, '') })} />
              </Field>
              <Field label="Driver" error={fieldError(err, 'driver_name')}>
                <TextInput value={form.driver_name ?? ''} maxLength={60} onChange={(v) => set({ driver_name: v })} />
              </Field>
              <Field label="Transporter" error={fieldError(err, 'transporter_name')} wide>
                <TextInput value={form.transporter_name ?? ''} maxLength={100} onChange={(v) => set({ transporter_name: v })} />
              </Field>
              <Field label="Packages" error={fieldError(err, 'packages')} hint="Boxes or packages that came back">
                <TextInput type="number" min={0} value={String(form.packages ?? 0)} onChange={(v) => set({ packages: Math.max(0, Math.floor(Number(v) || 0)) })} />
              </Field>
              <Field label="Packing" error={fieldError(err, 'packing_note')} hint="As printed, e.g. 1 TROLLY">
                <TextInput value={form.packing_note ?? ''} maxLength={40} onChange={(v) => set({ packing_note: v })} />
              </Field>
              <DocThroughField base="/sales/notes" isNew={isNew} kind="note" value={form.doc_through} error={fieldError(err, 'doc_through')}
                onChange={(v) => set({ doc_through: v })} />
            </FormGrid>
          </Card>
        </fieldset>

        <Card title="Items" icon={RiShoppingCart2Line} description="For a rate difference, enter the quantity and the difference in rate per unit." bodyClassName="p-3">
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          <LinesGrid lines={form.lines} onChange={(lines) => set({ lines })} readOnly={!editable} computed={editable ? undefined : note.data?.lines}
            party={form.party} date={form.date} showCustomerCode showBoxes />
        </Card>

        {Boolean(form.against_invoice) && (
          <Card title="Bill lines corrected" icon={RiFileTextLine} bodyClassName="p-3"
            description={`Which line of the invoice each note line corrects. A wrong-bill${company?.rejection_note_reopens_challans === false ? '' : ' or rejection'} note on a job work bill puts the parts back on the challans that bill line took them from.`}>
            <Table dense>
              <thead><tr><Th>Note line</Th><Th>Item</Th><Th align="right">Qty</Th><Th>Against bill line</Th></tr></thead>
              <tbody>
                {form.lines.filter((l) => l.item).length === 0 && <tr><Td colSpan={4} className="py-4 text-center text-text-soft-400">No lines yet. Add them from the bill below.</Td></tr>}
                {form.lines.map((l, i) => l.item ? (
                  <tr key={l._k ?? l.id ?? i}>
                    <Td>{i + 1}</Td>
                    <Td>{l.item_code}</Td>
                    <Td align="right">{fmtQty(l.qty)}</Td>
                    <Td>{editable
                      ? <Select aria-label={`Bill line for note line ${i + 1}`} value={l.against_line ? String(l.against_line) : ''} placeholder="Not linked"
                          onChange={(v) => setLine(i, { against_line: v ? Number(v) : null })}
                          options={billLines.filter((b) => b.item === l.item).map((b) => ({ value: String(b.id), label: `Line ${b.line_no} · ${fmtQty(b.qty)} @ ₹${money(b.rate)}` }))} />
                      : (l.against_line_no ? `Line ${l.against_line_no}` : '—')}</Td>
                  </tr>
                ) : null)}
              </tbody>
            </Table>
            {editable && billLines.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 px-2 text-label-sm text-text-strong-950">Invoice {againstInvoice.data?.number} lines</p>
                <Table dense>
                  <thead><tr><Th>Line</Th><Th>Item</Th><Th align="right">Billed</Th><Th align="right">Rate</Th><Th /></tr></thead>
                  <tbody>
                    {billLines.map((b) => (
                      <tr key={b.id}>
                        <Td>{b.line_no}</Td>
                        <Td><span className="font-medium">{b.item_code}</span><span className="block text-paragraph-xs text-text-sub-600">{b.description}</span></Td>
                        <Td align="right">{fmtQty(b.qty)}</Td>
                        <Td align="right">{money(b.rate)}</Td>
                        <Td align="right"><Button icon={RiAddLine} onClick={() => addBillLine(b)}>Add to note</Button></Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </Card>
        )}

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-6">
            {(note.data?.posted_at || status === 'X') && (
              <Card title="Posting" icon={RiTimeLine}>
                <Facts
                  items={[
                    ...(note.data?.posted_at ? [['Posted', dateTime(note.data.posted_at)] as [string, string]] : []),
                    ...(status === 'X' ? [['Cancelled', note.data?.cancel_reason ?? ''] as [string, string]] : []),
                  ]}
                />
              </Card>
            )}
            {einv && (
              <Card title="E-invoice" icon={RiQrCodeLine} actions={<StatusBadge status={einv.status} label={einv.status.toLowerCase()} />}>
                <div className="rounded-xl bg-bg-weak-50 p-4 ring-1 ring-inset ring-stroke-soft-200">
                  {einv.irn
                    ? <p className="break-all font-mono text-paragraph-xs text-text-strong-950"><span className="text-text-sub-600">IRN</span> {einv.irn}</p>
                    : <p className="text-paragraph-xs text-text-sub-600">No IRN yet.</p>}
                </div>
              </Card>
            )}
            {editable && (
              <div className="flex items-start gap-2 rounded-xl bg-bg-weak-50 p-4 text-paragraph-sm text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">
                <RiInformationLine className="mt-0.5 size-4 shrink-0" />
                Totals are calculated by the server when you save the draft.
              </div>
            )}
          </div>
          <Card title="Totals" icon={RiCalculatorLine}>
            <Totals t={note.data} />
          </Card>
        </div>
      </div>

      {cancelling && (
        <ReasonDialog title="Cancel this note?" busy={action.isPending} onClose={() => setCancelling(false)}
          onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />
      )}
    </div>
  )
}
