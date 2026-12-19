import { ShareMenu } from '../components/ShareMenu'
import {
  RiArrowLeftLine, RiCalculatorLine, RiCloseCircleLine, RiExchangeDollarLine, RiFileCopyLine, RiFileTextLine, RiInformationLine, RiQrCodeLine,
  RiSaveLine, RiSendPlaneLine, RiShoppingCart2Line, RiTimeLine, RiUser3Line,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, type Page } from '../api/client'
import type { DocLine, Location, NumberSeries, Party, SalesInvoice, SalesNote } from '../api/types'
import { useSession } from '../auth/session'
import { blankLine, LinesGrid } from '../components/LinesGrid'
import { Lookup } from '../components/Lookup'
import { Button, ButtonLink, Card, ErrorBanner, Facts, Field, fieldError, FormGrid, Loading, Notice, PageHeader, ReasonDialog, Select, StatusBadge, TextInput } from '../components/ui'
import { dateTime, date as fmtDate, money, today } from '../format'
import { Totals } from './InvoiceEditor'

type Form = Omit<Partial<SalesNote>, 'lines'> & { lines: DocLine[] }

const REASONS = [
  { value: 'RATE', label: 'Rate difference' },
  { value: 'REJ', label: 'Rejection / return (goods come back into stock)' },
  { value: 'SHORT', label: 'Short supply' },
  { value: 'OTHER', label: 'Other' },
]

/** Debit and credit notes against sales (legacy S7055 DC_GST). */
export function NoteEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>({ note_type: 'CN', reason: 'RATE', date: today(), lines: [blankLine()], remarks: '', against_invoice: null, location: null })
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
  const seriesList = useMemo(
    () => (series.data ?? []).filter((s) => !s.gstin || !sellerGstin || s.gstin === sellerGstin),
    [series.data, sellerGstin],
  )
  useEffect(() => {
    if (status === 'D' && seriesList.length && !seriesList.some((s) => s.id === form.series)) {
      setForm((f) => ({ ...f, series: seriesList.find((s) => s.is_default)?.id ?? seriesList[0]?.id }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesList, form.series])

  const editable = status === 'D' && (isNew ? can('sales.add_salesnote') : can('sales.change_salesnote'))
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  // A full return or a rate correction usually covers the bill's own items: copy them in to edit, not retype.
  const copyBillLines = () => {
    const bill = againstInvoice.data
    if (!bill) return
    set({
      lines: bill.lines.filter((l) => l.item).map((l) => ({
        ...blankLine(), item: l.item, item_code: l.item_code, description: l.description, qty: l.qty,
        rate: form.reason === 'RATE' ? '0' : l.rate, discount_pct: l.discount_pct || '0',
      })),
    })
  }

  const payload = () => ({
    ...form,
    lines: form.lines.filter((l) => l.item).map(({ item, description, qty, rate, discount_pct }) => ({ item, description, qty, rate, discount_pct: discount_pct || '0' })),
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
                  onChange={(iid) => set({ against_invoice: iid })} aria-label="Against invoice" />
              </Field>
              {editable && form.against_invoice && (
                <div className="col-span-full flex flex-wrap items-center gap-2">
                  <Button icon={RiFileCopyLine} onClick={copyBillLines} disabled={!againstInvoice.data}>Copy the bill's items</Button>
                  <span className="text-paragraph-xs text-text-sub-600">
                    {form.reason === 'RATE' ? 'Quantities come over; enter the rate difference on each line.' : 'Items, quantities and rates come over; change what differs.'}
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
                <Select value={form.series ?? ''} onChange={(v) => set({ series: Number(v) })}
                  options={seriesList.map((s) => ({ value: s.id, label: !form.number ? `${s.code} — next ${s.preview}` : s.code }))} />
              </Field>
              <Field label="Number"><TextInput readOnly value={form.number || '(on posting)'} /></Field>
              <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
              <Field label="Reason"><Select value={form.reason ?? 'RATE'} options={REASONS} onChange={(v) => set({ reason: v as SalesNote['reason'] })} /></Field>
              {form.reason === 'REJ' && form.note_type === 'CN' && (
                <Field label="Receive goods into" error={fieldError(err, 'location')} wide>
                  <Select value={form.location ?? ''} placeholder="Select location" onChange={(v) => set({ location: v ? Number(v) : null })}
                    options={(locations.data?.results ?? []).map((l) => ({ value: l.id, label: `${l.code} - ${l.name}` }))} />
                </Field>
              )}
            </FormGrid>
          </Card>
        </fieldset>

        <Card title="Items" icon={RiShoppingCart2Line} description="For a rate difference, enter the quantity and the difference in rate per unit." bodyClassName="p-3">
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          <LinesGrid lines={form.lines} onChange={(lines) => set({ lines })} readOnly={!editable} computed={editable ? undefined : note.data?.lines} />
        </Card>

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
