import { RiCloseCircleLine, RiRoadsterLine, RiTruckLine } from '@remixicon/react'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api/client'
import type { EInvoiceBrief, SalesInvoice } from '../api/types'
import { useSession } from '../auth/session'
import { Button, ErrorBanner, Field, fieldError, FormGrid, Modal, Select, TextInput } from '../components/ui'
import { dateTime, today } from '../format'

export const MODES = [{ value: '1', label: 'Road' }, { value: '2', label: 'Rail' }, { value: '3', label: 'Air' }, { value: '4', label: 'Ship' }]
export const CANCEL_REASONS = [{ value: '1', label: 'Duplicate' }, { value: '2', label: 'Order cancelled' }, { value: '3', label: 'Data entry mistake' }, { value: '4', label: 'Others' }]
const VEHICLE_REASONS = [{ value: '1', label: 'Vehicle broke down' }, { value: '2', label: 'Transhipment' }, { value: '4', label: 'First time (Part B was blank)' }, { value: '3', label: 'Others' }]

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
      {allowed && einv.status === 'GENERATED' && (
        <div className="no-print flex flex-wrap gap-2 pt-1">
          {!einv.ewb_active && <Button size="xsmall" icon={RiTruckLine} onClick={() => setDialog('make')}>Make e-way bill</Button>}
          {einv.ewb_active && <Button size="xsmall" icon={RiRoadsterLine} onClick={() => setDialog('vehicle')}>Change vehicle</Button>}
          {einv.ewb_active && <Button size="xsmall" tone="danger" icon={RiCloseCircleLine} onClick={() => setDialog('cancel')}>Cancel e-way bill</Button>}
        </div>
      )}
      {dialog === 'make' && <MakeDialog einv={einv} invoice={invoice} onClose={close} onDone={done} />}
      {dialog === 'vehicle' && <VehicleDialog url={`/gst/einvoices/${einv.id}/vehicle/`} ewbNo={einv.ewb_no} vehicleNo={einv.ewb_vehicle_no ?? ''} onClose={close} onDone={done} />}
      {dialog === 'cancel' && <CancelDialog url={`/gst/einvoices/${einv.id}/cancel-e-way-bill/`} ewbNo={einv.ewb_no} onClose={close} onDone={done} />}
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
        <Field label="Distance (km)" hint="0 = the portal works it out from the PIN codes" error={fieldError(m.error, 'distance')}>
          <TextInput type="number" min={0} max={4000} value={f.distance} onChange={(v) => set({ distance: v })} /></Field>
        <Field label="Mode"><Select value={f.trans_mode} options={MODES} onChange={(v) => set({ trans_mode: v })} /></Field>
        <Field label="Vehicle no." error={fieldError(m.error, 'vehicle_no')}>
          <TextInput value={f.vehicle_no} placeholder="HR55AB1234" onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
        <Field label="Transporter GSTIN / ID" hint="Lets the transporter add the vehicle later">
          <TextInput value={f.transporter_gstin} maxLength={15} onChange={(v) => set({ transporter_gstin: v.toUpperCase() })} /></Field>
        <Field label="Transporter name" wide><TextInput value={f.transporter_name} onChange={(v) => set({ transporter_name: v })} /></Field>
        <Field label="LR / transport doc no." error={fieldError(m.error, 'trans_doc_no')}>
          <TextInput value={f.trans_doc_no} maxLength={15} onChange={(v) => set({ trans_doc_no: v })} /></Field>
        <Field label="LR date"><TextInput type="date" value={f.trans_doc_date} onChange={(v) => set({ trans_doc_date: v })} /></Field>
      </FormGrid>
    </Modal>
  )
}

type DialogProps = { url: string; ewbNo: string; onClose: () => void; onDone: () => void }

export function VehicleDialog({ url, ewbNo, vehicleNo, onClose, onDone }: DialogProps & { vehicleNo: string }) {
  const [f, setF] = useState({ vehicle_no: '', from_place: '', reason_code: vehicleNo ? '1' : '4', reason_remarks: '', trans_mode: '1', trans_doc_no: '', trans_doc_date: '' })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const m = usePost(url, onDone)
  return (
    <Modal title={`Change vehicle on ${ewbNo}`} icon={RiRoadsterLine} onClose={onClose}
      description={vehicleNo ? `Now: ${vehicleNo}` : 'No vehicle on the e-way bill yet.'}
      footer={<><Button onClick={onClose}>Back</Button>
        <Button tone="primary" disabled={m.isPending} onClick={() => m.mutate({ ...f, trans_doc_date: f.trans_doc_date || null })}>
          {m.isPending ? 'Updating…' : 'Update'}</Button></>}>
      <ErrorBanner error={m.error} />
      <FormGrid>
        <Field label="New vehicle no." required error={fieldError(m.error, 'vehicle_no')}>
          <TextInput value={f.vehicle_no} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
        <Field label="Moving from (place)" required error={fieldError(m.error, 'from_place')}>
          <TextInput value={f.from_place} maxLength={50} onChange={(v) => set({ from_place: v })} /></Field>
        <Field label="Reason"><Select value={f.reason_code} options={VEHICLE_REASONS} onChange={(v) => set({ reason_code: v })} /></Field>
        <Field label="Mode"><Select value={f.trans_mode} options={MODES} onChange={(v) => set({ trans_mode: v })} /></Field>
        <Field label="Remarks" wide><TextInput value={f.reason_remarks} maxLength={50} onChange={(v) => set({ reason_remarks: v })} /></Field>
        <Field label="LR / transport doc no."><TextInput value={f.trans_doc_no} maxLength={15} onChange={(v) => set({ trans_doc_no: v })} /></Field>
        <Field label="LR date"><TextInput type="date" value={f.trans_doc_date} max={today()} onChange={(v) => set({ trans_doc_date: v })} /></Field>
      </FormGrid>
    </Modal>
  )
}

export function CancelDialog({ url, ewbNo, onClose, onDone }: DialogProps) {
  const [reason, setReason] = useState('2')
  const [remarks, setRemarks] = useState('')
  const m = usePost(url, onDone)
  return (
    <Modal title={`Cancel e-way bill ${ewbNo}?`} icon={RiCloseCircleLine} onClose={onClose}
      description="Allowed within 24 hours of generation. The invoice stays as it is."
      footer={<><Button onClick={onClose}>Back</Button>
        <Button tone="danger" disabled={m.isPending} onClick={() => m.mutate({ reason_code: Number(reason), remarks })}>
          {m.isPending ? 'Cancelling…' : 'Cancel e-way bill'}</Button></>}>
      <ErrorBanner error={m.error} />
      <FormGrid>
        <Field label="Reason"><Select value={reason} options={CANCEL_REASONS} onChange={setReason} /></Field>
        <Field label="Remarks"><TextInput value={remarks} maxLength={50} onChange={setRemarks} /></Field>
      </FormGrid>
    </Modal>
  )
}
