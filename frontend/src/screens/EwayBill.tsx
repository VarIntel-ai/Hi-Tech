import { RiArrowRightLine, RiCloseCircleLine, RiRoadsterLine, RiTruckLine } from '@remixicon/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type Page } from '../api/client'
import type { EInvoiceBrief, SalesInvoice, Vehicle } from '../api/types'
import { useSession } from '../auth/session'
import { Button, cn, ErrorBanner, Field, fieldError, FormGrid, Modal, Select, TextInput } from '../components/ui'
import { dateTime, fromNow, plusHours, stillOpen, today } from '../format'

/** What can still be done to a live e-way bill, and until when. */
export function EwbDeadlines({ ewbDate, validUntil }: { ewbDate: string | null | undefined; validUntil: string | null | undefined }) {
  const cancelUntil = plusHours(ewbDate, 24)
  const row = (label: string, until: string | null, closed: string) => (
    <div className="flex flex-wrap gap-x-2">
      <span className="text-text-sub-600">{label}</span>
      <span className={stillOpen(until) ? 'text-text-strong-950' : 'text-text-soft-400'}>
        {stillOpen(until) ? <>until {dateTime(until)} <span className="text-text-sub-600">({fromNow(until)})</span></> : closed}</span>
    </div>
  )
  return (
    <div className="flex flex-col gap-1 text-paragraph-xs">
      {row('Change vehicle', validUntil ?? null, 'closed: the e-way bill has expired')}
      {row('Cancel', cancelUntil, 'closed: 24 hours are over')}
    </div>
  )
}

export const MODES = [{ value: '1', label: 'Road' }, { value: '2', label: 'Rail' }, { value: '3', label: 'Air' }, { value: '4', label: 'Ship' }]
export const CANCEL_REASONS = [{ value: '1', label: 'Duplicate' }, { value: '2', label: 'Order cancelled' }, { value: '3', label: 'Data entry mistake' }, { value: '4', label: 'Others' }]

/** E-way bill lines and actions inside the invoice's e-invoice card. */
export function EwayBillPanel({ einv, invoice, onChanged }: { einv: EInvoiceBrief; invoice: SalesInvoice; onChanged: () => void }) {
  const { can } = useSession()
  const [dialog, setDialog] = useState<'make' | 'vehicle' | 'cancel' | null>(null)
  // The portal refuses an e-way bill with the IRN when every line is a service (job work charges);
  // those invoices get a stand-alone e-way bill instead.
  const goods = !invoice.job_work && invoice.lines.some((l) => !String(l.hsn_code ?? '').startsWith('99'))
  const allowed = can('gst.manage_ewaybill') && invoice.status === 'P' && goods
  const close = () => setDialog(null)
  const done = () => { setDialog(null); onChanged() }

  return (
    <>
      {einv.ewb_no && (
        <p className="text-paragraph-xs">
          E-way bill <span className="font-medium text-text-strong-950">{einv.ewb_no}</span>
          {einv.ewb_active
            ? <> · {einv.ewb_vehicle_no || 'no vehicle yet'} · valid until {dateTime(einv.ewb_valid_until)}</>
            : <span className="text-error-base"> · cancelled {dateTime(einv.ewb_cancelled_at)}</span>}
        </p>
      )}
      {einv.ewb_no && einv.ewb_active && <EwbDeadlines ewbDate={einv.ewb_date} validUntil={einv.ewb_valid_until} />}
      {allowed && einv.status === 'GENERATED' && (
        <div className="no-print flex flex-wrap gap-2 pt-1">
          {!einv.ewb_active && <Button size="xsmall" icon={RiTruckLine} onClick={() => setDialog('make')}>Make e-way bill</Button>}
          {einv.ewb_active && stillOpen(einv.ewb_valid_until) && <Button size="xsmall" icon={RiRoadsterLine} onClick={() => setDialog('vehicle')}>Change vehicle</Button>}
          {einv.ewb_active && stillOpen(plusHours(einv.ewb_date, 24)) && <Button size="xsmall" tone="danger" icon={RiCloseCircleLine} onClick={() => setDialog('cancel')}>Cancel e-way bill</Button>}
        </div>
      )}
      {dialog === 'make' && <MakeDialog einv={einv} invoice={invoice} onClose={close} onDone={done} />}
      {dialog === 'vehicle' && <VehicleDialog url={`/gst/einvoices/${einv.id}/vehicle/`} ewbNo={einv.ewb_no} vehicleNo={einv.ewb_vehicle_no ?? ''} validUntil={einv.ewb_valid_until} onClose={close} onDone={done} />}
      {dialog === 'cancel' && <CancelDialog url={`/gst/einvoices/${einv.id}/cancel-e-way-bill/`} ewbNo={einv.ewb_no} ewbDate={einv.ewb_date} onClose={close} onDone={done} />}
    </>
  )
}

function usePost(url: string, onDone: () => void) {
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api(url, { method: 'POST', json: body }),
    onSuccess: onDone,
  })
}

function MakeDialog({ einv, invoice, onClose, onDone }: { einv: EInvoiceBrief; invoice: SalesInvoice; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    distance: String(invoice.distance_km || 0), trans_mode: invoice.transport_mode || '1', vehicle_no: invoice.vehicle_no,
    transporter_gstin: invoice.transporter_gstin, transporter_name: invoice.transporter_name,
    trans_doc_no: invoice.lr_no, trans_doc_date: invoice.lr_date ?? '',
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const m = usePost(`/gst/einvoices/${einv.id}/e-way-bill/`, onDone)
  return (
    <Modal title="Make e-way bill" icon={RiTruckLine} onClose={onClose}
      description="Part A comes from the e-invoice. Give the transport details (Part B)."
      footer={<><Button onClick={onClose}>Back</Button>
        <Button tone="primary" icon={RiTruckLine} disabled={m.isPending}
          onClick={() => m.mutate({ ...f, distance: Number(f.distance || 0), trans_doc_date: f.trans_doc_date || null })}>
          {m.isPending ? 'Generating…' : 'Generate'}</Button></>}>
      <ErrorBanner error={m.error} />
      <FormGrid>
        <Field label="Distance (km)" required hint="0 = the portal works it out from the PIN codes" error={fieldError(m.error, 'distance')}>
          <TextInput type="number" min={0} max={4000} value={f.distance} onChange={(v) => set({ distance: v })} /></Field>
        <Field label="Mode" required><Select value={f.trans_mode} options={MODES} onChange={(v) => set({ trans_mode: v })} /></Field>
        <Field label="Vehicle no." required={f.trans_mode === '1' && !f.transporter_gstin} error={fieldError(m.error, 'vehicle_no')}>
          <TextInput value={f.vehicle_no} placeholder="HR55AB1234" onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
        <Field label="Transporter GSTIN / ID" required={f.trans_mode === '1' && !f.vehicle_no} hint="Give the vehicle no. or this: the transporter then adds the vehicle">
          <TextInput value={f.transporter_gstin} maxLength={15} onChange={(v) => set({ transporter_gstin: v.toUpperCase() })} /></Field>
        <Field label="Transporter name" wide><TextInput value={f.transporter_name} onChange={(v) => set({ transporter_name: v })} /></Field>
        <Field label="LR / transport doc no." required={f.trans_mode !== '1'} error={fieldError(m.error, 'trans_doc_no')}>
          <TextInput value={f.trans_doc_no} maxLength={15} onChange={(v) => set({ trans_doc_no: v })} /></Field>
        <Field label="LR date" required={f.trans_mode !== '1'}><TextInput type="date" value={f.trans_doc_date} onChange={(v) => set({ trans_doc_date: v })} /></Field>
      </FormGrid>
    </Modal>
  )
}

type DialogProps = { url: string; ewbNo: string; onClose: () => void; onDone: () => void; ewbDate?: string | null; validUntil?: string | null }

/** One-click choices laid out as cards, instead of a dropdown that hides them. */
function Choices({ value, options, onChange, cols = 2, label }: { value: string; options: { value: string; label: string; note?: string }[]; onChange: (v: string) => void; cols?: number; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('grid gap-2', cols === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-1 sm:grid-cols-2')}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            className={cn('flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-left ring-1 ring-inset transition-colors',
              on ? 'bg-primary-alpha-10 ring-primary-base' : 'ring-stroke-soft-200 hover:bg-bg-weak-50')}>
            <span className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full ring-1 ring-inset', on ? 'bg-primary-base ring-primary-base' : 'ring-stroke-sub-300')}>
              {on && <span className="size-1.5 rounded-full bg-white" />}
            </span>
            <span className="min-w-0">
              <span className={cn('block text-label-sm', on ? 'text-primary-base' : 'text-text-strong-950')}>{o.label}</span>
              {o.note && <span className="block text-paragraph-xs text-text-sub-600">{o.note}</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}

const REASON_CARDS = [
  { value: '1', label: 'Vehicle broke down', note: 'Goods moved to another truck' },
  { value: '2', label: 'Transhipment', note: 'Changing trucks on the way' },
  { value: '4', label: 'First time', note: 'Part B was blank (transporter adds)' },
  { value: '3', label: 'Others', note: 'Say why in the remarks' },
]
const CANCEL_CARDS = [
  { value: '2', label: 'Order cancelled', note: 'The goods are not going' },
  { value: '3', label: 'Data entry mistake', note: 'Make a new one with the right details' },
  { value: '1', label: 'Duplicate', note: 'Another e-way bill covers these goods' },
  { value: '4', label: 'Others', note: 'Say why in the remarks' },
]
const plate = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '')

export function VehicleDialog({ url, ewbNo, vehicleNo, onClose, onDone, validUntil }: DialogProps & { vehicleNo: string }) {
  const [f, setF] = useState({ vehicle_no: '', from_place: '', reason_code: vehicleNo ? '1' : '4', reason_remarks: '', trans_mode: '1', trans_doc_no: '', trans_doc_date: '' })
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const m = usePost(url, onDone)
  const road = f.trans_mode === '1'
  // The truck master, searched as the number is typed (any part, e.g. the last 4 digits).
  const fleet = useQuery({ queryKey: ['/masters/vehicles', 'all'], queryFn: () => api<Page<Vehicle>>('/masters/vehicles/?page_size=1000'), staleTime: 60_000 })
  const typed = plate(f.vehicle_no)
  const matches = typed.length >= 2 && road
    ? (fleet.data?.results ?? []).filter((v) => v.vehicle_no.includes(typed) && v.vehicle_no !== typed && v.vehicle_no !== vehicleNo)
        .sort((a, b) => Number(b.vehicle_no.endsWith(typed)) - Number(a.vehicle_no.endsWith(typed))).slice(0, 6)
    : []
  const known = fleet.data?.results.find((v) => v.vehicle_no === typed)
  const plateOk = !road || /^[A-Z]{2}[0-9A-Z]{5,13}$/.test(typed)
  const ready = (road ? plateOk : f.trans_doc_no.trim()) && f.from_place.trim() && (f.reason_code !== '3' || f.reason_remarks.trim())
  const remarks = f.reason_remarks.trim() || REASON_CARDS.find((r) => r.value === f.reason_code)?.label || ''
  return (
    <Modal wide title={`Change vehicle on ${ewbNo}`} icon={RiRoadsterLine} onClose={onClose}
      description={validUntil ? `Allowed while the e-way bill is valid: until ${dateTime(validUntil)} (${fromNow(validUntil)})` : undefined}
      footer={<><Button onClick={onClose}>Back</Button>
        <Button tone="primary" icon={RiRoadsterLine} disabled={m.isPending || !ready}
          onClick={() => m.mutate({ ...f, vehicle_no: road ? typed : f.vehicle_no, reason_remarks: remarks.slice(0, 50), trans_doc_date: f.trans_doc_date || null })}>
          {m.isPending ? 'Updating…' : 'Update vehicle'}</Button></>}>
      <ErrorBanner error={m.error} />
      <div className="flex flex-col gap-5">
        {/* Old → new, at a glance */}
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-bg-weak-50 px-4 py-3 ring-1 ring-inset ring-stroke-soft-200">
          <div><div className="text-paragraph-xs text-text-sub-600">Now</div><div className="font-mono text-label-md text-text-strong-950">{vehicleNo || 'No vehicle'}</div></div>
          <RiArrowRightLine className="size-5 text-text-soft-400" />
          <div><div className="text-paragraph-xs text-text-sub-600">New</div>
            <div className={cn('font-mono text-label-md', typed ? 'text-primary-base' : 'text-text-soft-400')}>{road ? typed || '—' : f.trans_doc_no || '—'}</div></div>
          {known && <div className="ml-auto text-paragraph-xs text-text-sub-600">In the master{known.transporter_name ? ` · ${known.transporter_name}` : ''}{known.driver_name ? ` · ${known.driver_name}` : ''}</div>}
        </div>

        <Field label="Mode" required><Choices label="Mode" cols={4} value={f.trans_mode} options={MODES} onChange={(v) => set({ trans_mode: v })} /></Field>

        <div className="grid gap-4 sm:grid-cols-2">
          {road ? (
            <Field label="New vehicle no." required error={fieldError(m.error, 'vehicle_no') || (typed.length >= 6 && !plateOk ? 'Like HR55AB1234' : undefined)}
              hint={matches.length ? undefined : 'Type any part, e.g. the last 4 digits, to pick from the truck master'}>
              <TextInput value={f.vehicle_no} placeholder="HR55AB1234 or 1234" autoFocus onChange={(v) => set({ vehicle_no: v.toUpperCase() })} />
              {matches.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {matches.map((v) => (
                    <button key={v.id} type="button" onClick={() => set({ vehicle_no: v.vehicle_no })}
                      className="rounded-lg px-2.5 py-1 font-mono text-label-xs text-primary-base ring-1 ring-inset ring-primary-base hover:bg-primary-alpha-10"
                      title={[v.transporter_name, v.driver_name].filter(Boolean).join(' · ')}>{v.vehicle_no}</button>
                  ))}
                </div>
              )}
            </Field>
          ) : (
            <Field label={MODES.find((x) => x.value === f.trans_mode)?.label + ' doc no.'} required error={fieldError(m.error, 'trans_doc_no')}>
              <TextInput value={f.trans_doc_no} maxLength={15} autoFocus onChange={(v) => set({ trans_doc_no: v })} /></Field>
          )}
          <Field label="Goods are now at (place)" required error={fieldError(m.error, 'from_place')} hint="Where the new vehicle picks them up">
            <TextInput value={f.from_place} maxLength={50} placeholder="e.g. Palwal" onChange={(v) => set({ from_place: v })} /></Field>
        </div>

        <Field label="Reason" required><Choices label="Reason" value={f.reason_code} options={REASON_CARDS} onChange={(v) => set({ reason_code: v })} /></Field>
        <Field label="Remarks" required={f.reason_code === '3'} hint={f.reason_code === '3' ? undefined : 'Optional: the reason above is sent if left empty'}>
          <TextInput value={f.reason_remarks} maxLength={50} onChange={(v) => set({ reason_remarks: v })} /></Field>

        {road ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="LR no."><TextInput value={f.trans_doc_no} maxLength={15} onChange={(v) => set({ trans_doc_no: v })} /></Field>
            <Field label="LR date"><TextInput type="date" value={f.trans_doc_date} max={today()} onChange={(v) => set({ trans_doc_date: v })} /></Field>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Doc date" required><TextInput type="date" value={f.trans_doc_date} max={today()} onChange={(v) => set({ trans_doc_date: v })} /></Field>
          </div>
        )}
      </div>
    </Modal>
  )
}

export function CancelDialog({ url, ewbNo, onClose, onDone, ewbDate }: DialogProps) {
  const [reason, setReason] = useState('2')
  const [remarks, setRemarks] = useState('')
  const m = usePost(url, onDone)
  const until = plusHours(ewbDate, 24)
  const text = remarks.trim() || CANCEL_CARDS.find((r) => r.value === reason)?.label || ''
  const ready = reason !== '4' || remarks.trim()
  return (
    <Modal wide title={`Cancel e-way bill ${ewbNo}?`} icon={RiCloseCircleLine} onClose={onClose}
      description={until ? `Allowed until ${dateTime(until)} (${fromNow(until)}). The bill stays as it is.` : 'Allowed within 24 hours of generation. The bill stays as it is.'}
      footer={<><Button onClick={onClose}>Keep it</Button>
        <Button tone="danger" icon={RiCloseCircleLine} disabled={m.isPending || !ready} onClick={() => m.mutate({ reason_code: Number(reason), remarks: text.slice(0, 50) })}>
          {m.isPending ? 'Cancelling…' : 'Cancel e-way bill'}</Button></>}>
      <ErrorBanner error={m.error} />
      <div className="flex flex-col gap-5">
        <Field label="Reason" required><Choices label="Reason" value={reason} options={CANCEL_CARDS} onChange={setReason} /></Field>
        <Field label="Remarks" required={reason === '4'} hint={reason === '4' ? undefined : 'Optional: the reason above is sent if left empty'}>
          <TextInput value={remarks} maxLength={50} onChange={setRemarks} /></Field>
        <p className="rounded-lg bg-error-lighter px-3 py-2 text-paragraph-xs text-error-base">The portal cancels it for good; a cancelled e-way bill cannot be brought back.</p>
      </div>
    </Modal>
  )
}
