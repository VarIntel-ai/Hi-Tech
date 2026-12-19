import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine, RiArrowLeftLine, RiCheckDoubleLine, RiCloseCircleLine, RiFileList3Line, RiInboxArchiveLine, RiSaveLine, RiSearchLine,
} from '@remixicon/react'
import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { GateEntry, JobWorkReceipt, Location, NumberSeries, ReceiptLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { Sheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Field, fieldError, FilterBar, FormGrid, InlineField, Loading, Notice, PageHeader,
  ReasonDialog, Select, StatusBadge, Table, Td, Tf, Th, TextInput, Tr, useDebounced, useParamState,
} from '../../components/ui'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'

export function ReceiptList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status ? '' : firstOfMonth())
  const [to, setTo] = useState(status ? '' : today())
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<JobWorkReceipt>('/gate/job-work-receipts/', { search: debounced, status, date_from: from, date_to: to }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/gate/job-work-receipts', debounced, status, from, to],
    queryFn: () => api<Page<JobWorkReceipt>>(`/gate/job-work-receipts/${qs({ search: debounced, status, date_from: from, date_to: to })}`),
    placeholderData: keepPreviousData,
  })
  return (
    <div>
      <PageHeader title="Material receipts (job work)" code="S3052" icon={RiInboxArchiveLine} description="Job work material taken into stock against gate entries.">
        {can('gate.add_jobworkreceipt') && <ButtonLink tone="primary" icon={RiAddLine} to="/gate/receipts/new">New receipt</ButtonLink>}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" placeholder="Receipt, party, challan / F57, gate entry" aria-label="Search" value={search} onChange={setSearch} />
            <div className="grid grid-cols-2 gap-2">
              <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={setFrom} /></InlineField>
              <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={setTo} /></InlineField>
            </div>
            <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={setStatus}
              options={[{ value: 'D', label: 'Awaiting authorisation' }, { value: 'A', label: 'Authorised' }, { value: 'X', label: 'Cancelled' }]} />
          </div>
          <CardList list={cards} noun="receipts" getKey={(r) => r.id} empty="No receipts for these dates." onOpen={(r) => navigate(`/gate/receipts/${r.id}`)}
            render={(r) => (
              <ListCard title={r.number} right={`₹${money(r.total_value)}`} subtitle={r.party_name}
                meta={`${date(r.date)} · ${r.f57_no || r.challan_no ? `challan ${r.f57_no || r.challan_no}` : r.gate_entry_number}`}
                status={<StatusBadge status={r.status} label={r.status_display} />} />
            )} />
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" placeholder="Receipt, party, challan / F57, gate entry" aria-label="Search" value={search} onChange={setSearch} />
          <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={setFrom} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-40" value={to} onChange={setTo} /></InlineField>
          <Select aria-label="Status" className="w-52" value={status} placeholder="All" onChange={setStatus}
            options={[{ value: 'D', label: 'Awaiting authorisation' }, { value: 'A', label: 'Authorised' }, { value: 'X', label: 'Cancelled' }]} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>Receipt</Th><Th>Date</Th><Th>Gate entry</Th><Th>Party</Th><Th>Challan / F57</Th><Th>Job work</Th><Th align="right">Value</Th><Th>Status</Th></tr></thead>
            <tbody>
              {(list.data?.results ?? []).map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/gate/receipts/${r.id}`)}>
                  <Td strong>{r.number}</Td><Td muted className="whitespace-nowrap">{date(r.date)}</Td><Td>{r.gate_entry_number}</Td><Td>{r.party_name}</Td>
                  <Td>{r.f57_no || r.challan_no} {r.challan_date && <span className="text-paragraph-xs text-text-sub-600">{date(r.challan_date)}</span>}</Td>
                  <Td>{r.job_work}</Td><Td align="right" className="tabular-nums">{money(r.total_value)}</Td>
                  <Td><StatusBadge status={r.status} label={r.status_display} /></Td>
                </Tr>
              ))}
              {list.data?.results.length === 0 && <EmptyRow colSpan={8} icon={RiInboxArchiveLine}>No receipts in this period.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      )}
    </div>
  )
}

type Form = Omit<Partial<JobWorkReceipt>, 'lines'> & { lines: ReceiptLine[] }

export function ReceiptEditor() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>({ date: today(), lines: [], f57_no: '', rrgr_no: '', road_permit_no: '', rel_no: '', transporter: '', vehicle_no: '', job_work: '', remarks: '', total_cases: 0, rrgr_date: null, f57_date: null })
  const [cancelling, setCancelling] = useState(false)
  const [notice, setNotice] = useState('')
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)

  const receipt = useQuery({ queryKey: ['/gate/job-work-receipts', id], queryFn: () => api<JobWorkReceipt>(`/gate/job-work-receipts/${id}/`), enabled: !isNew })
  const series = useQuery({ queryKey: ['/number-series', 'JR'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=JR&is_active=true') })
  const locations = useQuery({ queryKey: ['/masters/locations', 'all'], queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200') })
  const gateEntryId = form.gate_entry ?? (isNew && params.get('gate_entry') ? Number(params.get('gate_entry')) : undefined)
  const gate = useQuery({ queryKey: ['/gate/entries', String(gateEntryId)], queryFn: () => api<GateEntry>(`/gate/entries/${gateEntryId}/`), enabled: Boolean(gateEntryId) })

  useEffect(() => { if (receipt.data) setForm({ ...receipt.data }) }, [receipt.data])
  useEffect(() => {
    if (isNew && series.data && !form.series) setForm((f) => ({ ...f, series: series.data.find((s) => s.is_default)?.id ?? series.data[0]?.id }))
  }, [isNew, series.data, form.series])
  // When a gate entry is picked on a new receipt, bring its lines and challan details across.
  useEffect(() => {
    const g = gate.data
    if (!isNew || !g || form.gate_entry === g.id && form.lines.length) return
    const defaultLoc = locations.data?.results.find((l) => l.code === 'JWS')?.id ?? locations.data?.results[0]?.id ?? null
    setForm((f) => ({
      ...f,
      gate_entry: g.id,
      party_name: g.party_name,
      challan_no: g.challan_no,
      challan_date: g.challan_date,
      f57_no: f.f57_no || g.challan_no,
      f57_date: f.f57_date || g.challan_date,
      transporter: f.transporter || g.transporter_name,
      vehicle_no: f.vehicle_no || g.vehicle_no,
      total_cases: f.total_cases || g.packets,
      lines: g.lines.map((l) => ({
        gate_line: l.id!, item: l.item, item_code: l.item_code, item_name: l.item_name, uom: l.uom, challan_qty: l.challan_qty,
        received_qty: l.challan_qty, rejected_qty: '0', rate: '0', location: defaultLoc, rack: '',
      })),
    }))
  }, [isNew, gate.data, locations.data, form.gate_entry, form.lines.length])
  // Lines can arrive before the location list; give them the default location once it loads.
  useEffect(() => {
    const defaultLoc = locations.data?.results.find((l) => l.code === 'JWS')?.id ?? locations.data?.results[0]?.id
    if (!isNew || !defaultLoc || !form.lines.some((l) => l.location == null)) return
    setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.location == null ? { ...l, location: defaultLoc } : l)) }))
  }, [isNew, locations.data, form.lines])

  const status = receipt.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('gate.add_jobworkreceipt') : can('gate.change_jobworkreceipt'))
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<ReceiptLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const totalValue = form.lines.reduce((s, l) => s + Number(l.received_qty || 0) * Number(l.rate || 0), 0)

  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        lines: form.lines.map(({ gate_line, received_qty, rejected_qty, rate, location, rack }) => ({
          gate_line, received_qty: received_qty || '0', rejected_qty: rejected_qty || '0', rate: rate || '0', location, rack,
        })),
      }
      return isNew ? api<JobWorkReceipt>('/gate/job-work-receipts/', { method: 'POST', json: body }) : api<JobWorkReceipt>(`/gate/job-work-receipts/${id}/`, { method: 'PUT', json: body })
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(['/gate/job-work-receipts', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/gate/job-work-receipts'] })
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries'] })
      setNotice(`Receipt ${saved.number} saved. It goes into stock when authorised.`)
      if (isNew) navigate(`/gate/receipts/${saved.id}`, { replace: true })
    },
  })
  const action = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'authorise' | 'cancel'; body?: unknown }) => {
      if (verb === 'authorise' && editable) await save.mutateAsync() // authorise what is on screen, not the last save
      return api<JobWorkReceipt>(`/gate/job-work-receipts/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (_, { verb }) => {
      setCancelling(false)
      setNotice(verb === 'authorise' ? 'Authorised. The material is now in stock and the gate entry is closed.' : 'Receipt cancelled and stock reversed.')
      void queryClient.invalidateQueries({ queryKey: ['/gate/job-work-receipts'] })
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries'] })
    },
  })

  if (!isNew && receipt.isLoading) return <Loading />
  const err = save.error ?? action.error
  const r = receipt.data

  return (
    <div>
      <PageHeader
        title={isNew ? 'New material receipt (job work)' : `Material receipt ${r?.number}`}
        code="S3013"
        icon={RiInboxArchiveLine}
        badge={!isNew ? <StatusBadge status={status} label={r?.status_display} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/gate/receipts">List</ButtonLink>
        {!isNew && status !== 'X' && can('gate.cancel_jobworkreceipt') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel receipt</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
        {!isNew && status === 'D' && can('gate.authorise_jobworkreceipt') && (
          <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => action.mutate({ verb: 'authorise' })} disabled={action.isPending}>Authorise</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {status === 'A' && <Notice tone="success">Authorised by {r?.authorised_by_name} on {dateTime(r?.authorised_at)}</Notice>}
      {status === 'X' && <Notice tone="warning">Cancelled: {r?.cancel_reason}</Notice>}

      <div className="flex flex-col gap-6">
        <Card title="Receipt details" icon={RiFileList3Line}>
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Series" error={fieldError(err, 'series')}>
              <Select value={form.series ?? ''} disabled={!isNew} onChange={(v) => set({ series: Number(v) })}
                options={(series.data ?? []).map((s) => ({ value: s.id, label: `${s.code} | ${s.name} — next ${s.preview}` }))} />
            </Field>
            <Field label="Receipt no."><TextInput readOnly value={form.number || '(on saving)'} /></Field>
            <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
            <Field label="Gate entry no." error={fieldError(err, 'gate_entry')} hint={gate.data ? `${dateTime(gate.data.entry_at)} · ${gate.data.entry_type_display}` : 'Open job work gate entries'}>
              <Lookup<GateEntry> endpoint="/gate/entries/" value={gateEntryId ?? null} disabled={!isNew} params={{ status: 'O', entry_type: 'JOB' }}
                display={(g) => `${g.number} · ${g.party_name} · challan ${g.challan_no}`}
                onChange={(gid) => set({ gate_entry: gid ?? undefined, lines: [] })} aria-label="Gate entry" />
            </Field>
            <Field label="Supplier (principal)" wide><TextInput readOnly value={form.party_name ?? gate.data?.party_name ?? ''} /></Field>
            <Field label="Challan no."><TextInput value={form.challan_no} onChange={(v) => set({ challan_no: v })} /></Field>
            <Field label="Challan date"><TextInput type="date" value={form.challan_date} onChange={(v) => set({ challan_date: v || null })} /></Field>
            <Field label="F57 no." hint="Principal's job work challan (ITC-04)"><TextInput value={form.f57_no} onChange={(v) => set({ f57_no: v })} /></Field>
            <Field label="F57 date"><TextInput type="date" value={form.f57_date} onChange={(v) => set({ f57_date: v || null })} /></Field>
            <Field label="RRGR no."><TextInput value={form.rrgr_no} onChange={(v) => set({ rrgr_no: v })} /></Field>
            <Field label="RRGR date"><TextInput type="date" value={form.rrgr_date} onChange={(v) => set({ rrgr_date: v || null })} /></Field>
            <Field label="Road permit no."><TextInput value={form.road_permit_no} onChange={(v) => set({ road_permit_no: v })} /></Field>
            <Field label="Total cases"><TextInput type="number" align="right" value={form.total_cases || ''} placeholder="0" onChange={(v) => set({ total_cases: Number(v) || 0 })} /></Field>
            <Field label="Rel. no."><TextInput value={form.rel_no} onChange={(v) => set({ rel_no: v })} /></Field>
            <Field label="Transporter"><TextInput value={form.transporter} onChange={(v) => set({ transporter: v })} /></Field>
            <Field label="Vehicle no."><TextInput value={form.vehicle_no} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
            <Field label="Job work (process)"><TextInput value={form.job_work} placeholder="e.g. Anodizing" onChange={(v) => set({ job_work: v })} /></Field>
          </FormGrid>
        </Card>

        <Card title="Items" icon={RiInboxArchiveLine} bodyClassName="p-2">
          {fieldError(err, 'lines') && <p className="px-3 pt-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {form.lines.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-paragraph-sm text-text-sub-600">
              <RiInboxArchiveLine className="size-8 text-text-disabled-300" />
              Pick the gate entry to bring its items here.
            </div>
          ) : isPhone ? (
            <div className="px-1 pt-1">
              <Cards items={form.lines.map((l, i) => ({ l, i }))} getKey={({ l }) => l.gate_line} onOpen={editable ? ({ i }) => setOpenLine(i) : undefined}
                render={({ l }) => {
                  const short = Number(l.received_qty || 0) + Number(l.rejected_qty || 0) !== Number(l.challan_qty)
                  return (
                    <span className="flex min-w-0 flex-col gap-0.5 text-left">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                        <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(Number(l.received_qty || 0) * Number(l.rate || 0))}</span>
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                      <CardFigures items={[
                        ['On challan', `${qty(l.challan_qty)} ${l.uom ?? ''}`],
                        ['Received', <span key="v" className={short ? 'text-warning-base' : ''}>{qty(l.received_qty)}</span>],
                        ['Store', `${locations.data?.results.find((x) => x.id === l.location)?.code ?? l.location_code ?? '–'}${l.rack ? ` / ${l.rack}` : ''}`],
                      ]} />
                    </span>
                  )
                }} />
              <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950"><span>Total value</span><span className="tabular-nums">₹{money(totalValue)}</span></p>
              <ReceiptLineSheet line={openLine != null ? form.lines[openLine] : undefined} locations={locations.data?.results ?? []}
                onChange={(patch) => openLine != null && setLine(openLine, patch)} onClose={() => setOpenLine(null)} />
            </div>
          ) : (
            <Table dense>
              <thead><tr><Th>Item code</Th><Th>Item name</Th><Th>Unit</Th><Th align="right">Chl. qty</Th><Th align="right">Rec. qty</Th><Th align="right">Rejected</Th><Th align="right">Rate</Th><Th align="right">Value</Th><Th>Location</Th><Th>Rack</Th></tr></thead>
              <tbody>
                {form.lines.map((l, i) => (
                  <Tr key={l.gate_line}>
                    <Td strong>{l.item_code}</Td><Td>{l.item_name}</Td><Td muted>{l.uom}</Td>
                    <Td align="right" className="tabular-nums">{qty(l.challan_qty)}</Td>
                    <Td align="right" className="tabular-nums">{editable ? <TextInput aria-label={`Received quantity for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-24" type="number" step="any" value={l.received_qty} onChange={(v) => setLine(i, { received_qty: v })} /> : qty(l.received_qty)}</Td>
                    <Td align="right" className="tabular-nums">{editable ? <TextInput aria-label={`Rejected quantity for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-20" type="number" step="any" value={l.rejected_qty} onChange={(v) => setLine(i, { rejected_qty: v })} /> : qty(l.rejected_qty)}</Td>
                    <Td align="right" className="tabular-nums">{editable ? <TextInput aria-label={`Rate for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-24" type="number" step="any" value={l.rate} onChange={(v) => setLine(i, { rate: v })} /> : money(l.rate)}</Td>
                    <Td align="right" strong className="tabular-nums">{money(Number(l.received_qty || 0) * Number(l.rate || 0))}</Td>
                    <Td>{editable ? (
                      <Select aria-label={`Location for ${l.item_code}`} size="xsmall" className="w-28" value={l.location ?? ''} placeholder="Select" onChange={(v) => setLine(i, { location: v ? Number(v) : null })}
                        options={(locations.data?.results ?? []).map((loc) => ({ value: loc.id, label: loc.code }))} />
                    ) : l.location_code}</Td>
                    <Td>{editable ? <TextInput aria-label={`Rack for ${l.item_code}`} size="xsmall" className="w-24" value={l.rack} onChange={(v) => setLine(i, { rack: v })} /> : l.rack}</Td>
                  </Tr>
                ))}
              </tbody>
              <tfoot><tr><Tf colSpan={7} align="right" className="font-normal text-text-sub-600">Total value</Tf><Tf align="right" className="tabular-nums">{money(totalValue)}</Tf><Tf colSpan={2} /></tr></tfoot>
            </Table>
          )}
          <FormGrid className="border-t border-stroke-soft-200 px-3 pb-2 pt-4 mt-2">
            <Field label="Remarks" wide><TextInput value={form.remarks} disabled={!editable} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
        </Card>
      </div>
      {cancelling && <ReasonDialog title="Cancel this receipt?" busy={action.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
  )
}

/** One received item on a phone: how many came in good, how many rejected, the rate, and where it is stored. */
function ReceiptLineSheet({ line: l, locations, onChange, onClose }: {
  line?: ReceiptLine; locations: Location[]; onChange: (patch: Partial<ReceiptLine>) => void; onClose: () => void
}) {
  const off = l ? Number(l.challan_qty) - Number(l.received_qty || 0) - Number(l.rejected_qty || 0) : 0
  return (
    <Sheet open={Boolean(l)} onClose={onClose} icon={RiInboxArchiveLine} title={l?.item_code ?? ''}
      footer={l && <Button tone="primary" onClick={onClose}>Done</Button>}>
      {l && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{l.item_name}<br />On the challan: {qty(l.challan_qty)} {l.uom}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Received (good)">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.received_qty} onChange={(v) => onChange({ received_qty: v })} />
            </Field>
            <Field label="Rejected">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rejected_qty} onChange={(v) => onChange({ rejected_qty: v })} />
            </Field>
            <Field label="Rate (₹)">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rate} onChange={(v) => onChange({ rate: v })} />
            </Field>
            <Field label="Rack"><TextInput size="medium" value={l.rack} onChange={(v) => onChange({ rack: v })} /></Field>
          </div>
          <Field label="Store">
            <Select value={l.location ?? ''} placeholder="Select" onChange={(v) => onChange({ location: v ? Number(v) : null })}
              options={locations.map((loc) => ({ value: loc.id, label: `${loc.code} - ${loc.name}` }))} />
          </Field>
          {off !== 0 && (
            <p className="m-0 text-paragraph-md text-warning-base">
              {off > 0 ? `${qty(off)} fewer than the challan.` : `${qty(-off)} more than the challan.`} Check the count before saving.
            </p>
          )}
          <p className="m-0 flex justify-between rounded-2xl bg-bg-white-0 p-4 text-label-md text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
            <span className="text-text-sub-600">Value</span><span className="tabular-nums">₹{money(Number(l.received_qty || 0) * Number(l.rate || 0))}</span>
          </p>
        </div>
      )}
    </Sheet>
  )
}
