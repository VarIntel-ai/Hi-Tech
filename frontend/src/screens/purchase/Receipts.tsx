import {
  RiAddLine, RiArrowLeftLine, RiCheckDoubleLine, RiCloseCircleLine, RiDeleteBinLine, RiFileList3Line, RiFileTextLine,
  RiInboxArchiveLine, RiSaveLine, RiSearchLine, RiTimeLine, RiTruckLine, RiUser3Line,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { GateEntry, Location, MaterialReceipt, MaterialReceiptLine, Party, PendingPoLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { Sheet, SheetTotal } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Facts, Field, fieldError, FilterBar, FormGrid, IconButton, InlineField, Loading,
  Notice, PageHeader, Pager, ReasonDialog, Select, StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useDebounced, useParamState,
} from '../../components/ui'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { PhoneFilters, SupplierStrip, useParty, useSeries } from './common'

const STATUSES = [
  { value: 'D', label: 'Awaiting authorisation' },
  { value: 'A', label: 'Authorised' },
  { value: 'X', label: 'Cancelled' },
]

export function MaterialReceiptList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useParamState('status')
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [from, setFrom] = useState(status ? '' : firstOfMonth())
  const [to, setTo] = useState(status ? '' : today())
  const [page, setPage] = useState(1)
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<MaterialReceipt>('/purchase/receipts/', { search: debounced, status, date_from: from, date_to: to, ordering: '-date' }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/purchase/receipts', debounced, status, from, to, page],
    queryFn: () => api<Page<MaterialReceipt>>(`/purchase/receipts/${qs({ search: debounced, status, date_from: from, date_to: to, page, ordering: '-date' })}`),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []
  return (
    <div>
      <PageHeader title="Material receipts (MRN)" code="S3003" icon={RiInboxArchiveLine}
        description="Goods received against authorised purchase orders. Authorising a receipt adds the accepted quantity to stock.">
        {can('purchase.add_materialreceipt') && <ButtonLink tone="primary" icon={RiAddLine} to="/purchase/receipts/new">New receipt</ButtonLink>}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {isPhone ? (
        <>
          <PhoneFilters search={search} onSearch={setSearch} placeholder="MRN, supplier, challan, bill"
            from={from} to={to} onFrom={setFrom} onTo={setTo} status={status} onStatus={setStatus} statuses={STATUSES} />
          <CardList list={cards} noun="receipts" getKey={(r) => r.id} empty="No receipts in this period." onOpen={(r) => navigate(`/purchase/receipts/${r.id}`)}
            render={(r) => (
              <ListCard title={r.number} right={`₹${money(r.total_value)}`} subtitle={r.party_name}
                meta={[date(r.date), r.challan_no && `challan ${r.challan_no}`, r.bill_no && `bill ${r.bill_no}`].filter(Boolean).join(' · ')}
                status={<StatusBadge status={r.status} label={r.status_display} />} />
            )} />
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" aria-label="Search" placeholder="MRN, supplier, challan, bill" value={search} onChange={(v) => { setSearch(v); setPage(1) }} />
          <InlineField label="From"><TextInput type="date" className="w-40" value={from} onChange={(v) => { setFrom(v); setPage(1) }} /></InlineField>
          <InlineField label="To"><TextInput type="date" className="w-40" value={to} onChange={(v) => { setTo(v); setPage(1) }} /></InlineField>
          <Select aria-label="Status" className="w-52" value={status} placeholder="All statuses" options={STATUSES} onChange={(v) => { setStatus(v); setPage(1) }} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>MRN no.</Th><Th>Date</Th><Th>Supplier</Th><Th>Gate entry</Th><Th>Challan</Th><Th>Supplier bill</Th><Th align="right">Value</Th><Th>Status</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/purchase/receipts/${r.id}`)}>
                  <Td strong className="whitespace-nowrap">{r.number}</Td>
                  <Td className="whitespace-nowrap">{date(r.date)}</Td>
                  <Td>{r.party_name} <span className="text-paragraph-xs text-text-sub-600">{r.party_code}</span></Td>
                  <Td muted>{r.gate_entry_number}</Td>
                  <Td muted>{r.challan_no}</Td>
                  <Td muted>{r.bill_no}{r.bill_date ? ` · ${date(r.bill_date)}` : ''}</Td>
                  <Td align="right" className="tabular-nums">{money(r.total_value)}</Td>
                  <Td><StatusBadge status={r.status} label={r.status_display} /></Td>
                </Tr>
              ))}
              {!list.isLoading && rows.length === 0 && <EmptyRow colSpan={8} icon={RiInboxArchiveLine}>No receipts in this period.</EmptyRow>}
            </tbody>
          </Table>
        </div>
        {list.data && <Pager page={page} count={list.data.count} hasPrev={Boolean(list.data.previous)} hasNext={Boolean(list.data.next)} onPage={setPage} noun="receipts" />}
      </Card>
      )}
    </div>
  )
}

type Form = Omit<Partial<MaterialReceipt>, 'lines'> & { lines: MaterialReceiptLine[] }

const blank = (): Form => ({
  date: today(), gate_entry: null, challan_no: '', challan_date: null, bill_no: '', bill_date: null, eway_bill_no: '',
  transporter: '', vehicle_no: '', remarks: '', lines: [],
})

function toPayload(form: Form) {
  const { lines, ...rest } = form
  return {
    ...rest,
    lines: lines.map((l) => ({
      po_line: l.po_line, item: l.item, received_qty: l.received_qty || '0', rejected_qty: l.rejected_qty || '0',
      location: l.location, rack: l.rack, remarks: l.remarks,
    })),
  }
}

export function MaterialReceiptEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Form>(blank)
  const [notice, setNotice] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)

  const receipt = useQuery({ queryKey: ['/purchase/receipts', id], queryFn: () => api<MaterialReceipt>(`/purchase/receipts/${id}/`), enabled: !isNew })
  const series = useSeries('MR')
  const party = useParty(form.party)
  const locations = useQuery({ queryKey: ['/masters/locations', 'all'], queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200') })
  const status = receipt.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('purchase.add_materialreceipt') : can('purchase.change_materialreceipt'))
  const pending = useQuery({
    queryKey: ['/purchase/orders/pending-lines', form.party],
    queryFn: () => api<PendingPoLine[]>(`/purchase/orders/pending-lines/${qs({ party: form.party })}`),
    enabled: editable && Boolean(form.party),
  })

  useEffect(() => { if (receipt.data) setForm({ ...receipt.data }) }, [receipt.data])
  useEffect(() => {
    if (isNew && series.data && !form.series) setForm((f) => ({ ...f, series: series.data.find((s) => s.is_default)?.id ?? series.data[0]?.id }))
  }, [isNew, series.data, form.series])

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<MaterialReceiptLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const defaultLoc = locations.data?.results.find((l) => l.code === 'RM')?.id ?? locations.data?.results[0]?.id ?? null

  function addPoLine(p: PendingPoLine) {
    set({
      lines: [...form.lines, {
        po_line: p.po_line, po_number: p.order_number, po_date: p.order_date, po_qty: p.ordered_qty, item: p.item, item_code: p.item_code,
        item_name: p.item_name, uom: p.uom, received_qty: p.balance_qty, rejected_qty: '0', rate: p.net_rate, location: defaultLoc, rack: '', remarks: '',
      }],
    })
  }

  function pickGate(gid: number | null, rec: GateEntry | null) {
    if (!gid || !rec) return set({ gate_entry: null })
    set({
      gate_entry: gid, party: rec.party, challan_no: rec.challan_no || form.challan_no, challan_date: rec.challan_date || form.challan_date,
      bill_no: rec.bill_no || form.bill_no, bill_date: rec.bill_date || form.bill_date, vehicle_no: rec.vehicle_no || form.vehicle_no,
      eway_bill_no: rec.eway_bill_no || form.eway_bill_no, transporter: rec.transporter_name || form.transporter,
    })
  }

  const save = useMutation({
    mutationFn: () => (isNew
      ? api<MaterialReceipt>('/purchase/receipts/', { method: 'POST', json: toPayload(form) })
      : api<MaterialReceipt>(`/purchase/receipts/${id}/`, { method: 'PUT', json: toPayload(form) })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/purchase/receipts', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/purchase/receipts'] })
      setNotice(`Receipt ${saved.number} saved. Stock is updated when it is authorised.`)
      if (isNew) navigate(`/purchase/receipts/${saved.id}`, { replace: true })
      else setForm({ ...saved })
    },
  })
  const action = useMutation({
    mutationFn: async ({ verb, body }: { verb: 'authorise' | 'cancel'; body?: unknown }) => {
      if (verb === 'authorise' && editable) await save.mutateAsync() // authorise what is on screen, not the last save
      return api<MaterialReceipt>(`/purchase/receipts/${id}/${verb}/`, { method: 'POST', json: body ?? {} })
    },
    onSuccess: (saved, { verb }) => {
      queryClient.setQueryData(['/purchase/receipts', String(saved.id)], saved)
      for (const key of ['/purchase/receipts', '/purchase/orders', '/purchase/pending-mrn', '/gate/entries']) void queryClient.invalidateQueries({ queryKey: [key] })
      setCancelling(false)
      setNotice(verb === 'authorise' ? 'Receipt authorised. The accepted quantity is now in stock and the bill can be passed.' : 'Receipt cancelled and the stock reversed.')
    },
  })

  if (!isNew && receipt.isLoading) return <Loading />
  const err = save.error ?? action.error
  const r = receipt.data
  const used = new Set(form.lines.map((l) => l.po_line))
  const available = (pending.data ?? []).filter((p) => !used.has(p.po_line))
  const totalValue = form.lines.reduce((s, l) => s + (Number(l.received_qty || 0) - Number(l.rejected_qty || 0)) * Number(l.rate || 0), 0)
  const facts: [string, string][] = r && !isNew ? [
    ...(r.authorised_at ? [['Authorised', `${r.authorised_by_name} · ${dateTime(r.authorised_at)}`] as [string, string]] : []),
    ...(r.cancel_reason ? [['Cancelled', r.cancel_reason] as [string, string]] : []),
  ] : []

  return (
    <div>
      <PageHeader title={isNew ? 'New material receipt' : `MRN ${r?.number}`} code="S3003" icon={RiInboxArchiveLine}
        description="Record what arrived against purchase orders. Only the accepted quantity (received − rejected) goes into stock."
        badge={!isNew ? <StatusBadge status={status} label={r?.status_display} /> : undefined}>
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/receipts">List</ButtonLink>
        {status === 'A' && can('purchase.cancel_materialreceipt') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel receipt</Button>}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
        {!isNew && status === 'D' && can('purchase.authorise_materialreceipt') && (
          <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => { setNotice(''); action.mutate({ verb: 'authorise' }) }} disabled={action.isPending}>Authorise</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}

      <div className="flex flex-col gap-6">
        <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card title="Supplier" icon={RiUser3Line} description="Pick the gate entry if the vehicle was logged at the gate">
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Gate entry (optional)" error={fieldError(err, 'gate_entry')} wide>
                  <Lookup<GateEntry> endpoint="/gate/entries/" value={form.gate_entry ?? null} disabled={!isNew} params={{ status: 'O', entry_type: 'PUR' }}
                    display={(g) => `${g.number} - ${g.party_name}`} onChange={pickGate} aria-label="Gate entry" />
                </Field>
                <Field label="Supplier" error={fieldError(err, 'party')} wide>
                  <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} disabled={!isNew || form.lines.length > 0}
                    display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => set({ party: pid ?? undefined })} aria-label="Supplier" />
                </Field>
                <SupplierStrip party={party.data} />
              </FormGrid>
            </Card>
            <Card title="Receipt details" icon={RiFileTextLine}>
              <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
                <Field label="Series" error={fieldError(err, 'series')}>
                  <Select value={form.series ?? ''} disabled={!isNew} onChange={(v) => set({ series: Number(v) })}
                    options={(series.data ?? []).map((s) => ({ value: s.id, label: `${s.code} — next ${s.preview}` }))} />
                </Field>
                <Field label="MRN no."><TextInput readOnly value={form.number || '(on saving)'} /></Field>
                <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
                <Field label="Remarks"><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
              </FormGrid>
            </Card>
          </div>
          <Card title="Documents & transport" icon={RiTruckLine}>
            <FormGrid>
              <Field label="Challan no."><TextInput value={form.challan_no} onChange={(v) => set({ challan_no: v })} /></Field>
              <Field label="Challan date"><TextInput type="date" value={form.challan_date} onChange={(v) => set({ challan_date: v || null })} /></Field>
              <Field label="Supplier bill no."><TextInput value={form.bill_no} onChange={(v) => set({ bill_no: v })} /></Field>
              <Field label="Supplier bill date"><TextInput type="date" value={form.bill_date} onChange={(v) => set({ bill_date: v || null })} /></Field>
              <Field label="E-way bill no."><TextInput value={form.eway_bill_no} onChange={(v) => set({ eway_bill_no: v })} /></Field>
              <Field label="Transporter"><TextInput value={form.transporter} onChange={(v) => set({ transporter: v })} /></Field>
              <Field label="Vehicle no."><TextInput value={form.vehicle_no} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
            </FormGrid>
          </Card>
        </fieldset>

        {editable && form.party && (
          <Card title="Pending order lines" icon={RiFileList3Line} description={`Authorised orders from this supplier with quantity still to come. ${isPhone ? 'Tap a line' : 'Click Add'} to receive it.`} bodyClassName="p-3">
            {isPhone ? (
              <Cards items={available} getKey={(p) => p.po_line} empty="No authorised order lines are pending for this supplier."
                onOpen={(p) => { addPoLine(p); setOpenLine(form.lines.length) }}
                render={(p) => (
                  <span className="flex min-w-0 flex-col gap-0.5 text-left">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-label-md text-text-strong-950">{p.item_code}</span>
                      <span className="flex shrink-0 items-center gap-1 text-label-sm text-primary-base"><RiAddLine className="size-4" aria-hidden />Add</span>
                    </span>
                    <span className="truncate text-paragraph-sm text-text-sub-600">{p.item_name}</span>
                    <CardFigures items={[
                      ['Still to come', `${qty(p.balance_qty)} ${p.uom ?? ''}`],
                      ['Net rate', `₹${money(p.net_rate)}`],
                      ['Expected', p.eta ? date(p.eta) : '–'],
                    ]} />
                    <span className="text-paragraph-xs text-text-sub-600">Order {p.order_number} · {date(p.order_date)}</span>
                  </span>
                )} />
            ) : (
            <Table dense>
              <thead><tr><Th>Order</Th><Th>Date</Th><Th>Item</Th><Th align="right">Ordered</Th><Th align="right">Balance</Th><Th>Unit</Th><Th align="right">Net rate</Th><Th>ETA</Th><Th /></tr></thead>
              <tbody>
                {available.map((p) => (
                  <Tr key={p.po_line}>
                    <Td strong>{p.order_number}</Td><Td>{date(p.order_date)}</Td>
                    <Td><span className="font-medium">{p.item_code}</span> <span className="text-text-sub-600">{p.item_name}</span></Td>
                    <Td align="right">{qty(p.ordered_qty)}</Td><Td align="right" strong>{qty(p.balance_qty)}</Td><Td muted>{p.uom}</Td>
                    <Td align="right">{money(p.net_rate)}</Td><Td muted>{date(p.eta)}</Td>
                    <Td><Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => addPoLine(p)}>Add</Button></Td>
                  </Tr>
                ))}
                {!pending.isLoading && available.length === 0 && <EmptyRow colSpan={9} icon={RiFileList3Line}>No authorised order lines are pending for this supplier.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </Card>
        )}

        <Card title="Received items" icon={RiInboxArchiveLine} bodyClassName="p-3">
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          {isPhone ? (
            <div>
              <Cards items={form.lines.map((l, i) => ({ l, i }))} getKey={({ l, i }) => l.id ?? `n${l.po_line}-${i}`}
                empty={form.party ? 'Tap a pending order line above to add it.' : 'Pick the supplier (or a gate entry) first.'}
                onOpen={editable ? ({ i }) => setOpenLine(i) : undefined}
                render={({ l }) => {
                  const accepted = Number(l.received_qty || 0) - Number(l.rejected_qty || 0)
                  return (
                    <span className="flex min-w-0 flex-col gap-0.5 text-left">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-label-md text-text-strong-950">{l.item_code}</span>
                        <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(accepted * Number(l.rate || 0))}</span>
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                      <CardFigures items={[
                        ['Received', `${qty(l.received_qty)} ${l.uom ?? ''}`],
                        ['Rejected', <span key="v" className={Number(l.rejected_qty) ? 'text-warning-base' : ''}>{qty(l.rejected_qty || 0)}</span>],
                        ['Store', `${locations.data?.results.find((x) => x.id === l.location)?.code ?? l.location_code ?? '–'}${l.rack ? ` / ${l.rack}` : ''}`],
                      ]} />
                      <span className="text-paragraph-xs text-text-sub-600">Order {l.po_number}{!isNew && status !== 'D' ? ` · billed ${qty(l.billed_qty)}` : ''}</span>
                    </span>
                  )
                }} />
              {form.lines.length > 0 && <SheetTotal label="Total value" value={`₹${money(totalValue)}`} />}
              <MrnLineSheet line={openLine != null ? form.lines[openLine] : undefined} locations={locations.data?.results ?? []}
                onChange={(patch) => openLine != null && setLine(openLine, patch)} onClose={() => setOpenLine(null)}
                onRemove={() => { if (openLine != null) set({ lines: form.lines.filter((_, j) => j !== openLine) }); setOpenLine(null) }} />
            </div>
          ) : (
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th><Th>Order</Th><Th className="min-w-[220px]">Item</Th><Th align="right">Received</Th><Th align="right">Rejected</Th>
              <Th align="right">Accepted</Th><Th>Unit</Th><Th align="right">Rate</Th><Th align="right">Value</Th><Th>Location</Th><Th>Rack</Th>
              {!isNew && status !== 'D' && <Th align="right">Billed</Th>}{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const accepted = Number(l.received_qty || 0) - Number(l.rejected_qty || 0)
                return (
                  <Tr key={l.id ?? `n${l.po_line}-${i}`}>
                    <Td muted>{i + 1}</Td>
                    <Td className="whitespace-nowrap">{l.po_number}<div className="text-paragraph-xs text-text-sub-600">{date(l.po_date)}</div></Td>
                    <Td><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-24" type="number" step="any" aria-label={`Received quantity for line ${i + 1}`} value={l.received_qty} onChange={(v) => setLine(i, { received_qty: v })} /> : qty(l.received_qty)}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-20" type="number" step="any" aria-label={`Rejected quantity for line ${i + 1}`} value={l.rejected_qty} onChange={(v) => setLine(i, { rejected_qty: v })} /> : Number(l.rejected_qty) ? qty(l.rejected_qty) : ''}</Td>
                    <Td align="right" strong className="tabular-nums">{qty(accepted)}</Td>
                    <Td muted>{l.uom}</Td>
                    <Td align="right" className="tabular-nums">{money(l.rate)}</Td>
                    <Td align="right" className="tabular-nums">{money(accepted * Number(l.rate || 0))}</Td>
                    <Td>{editable ? <Select size="xsmall" className="w-24" aria-label={`Location for line ${i + 1}`} value={l.location ?? ''} onChange={(v) => setLine(i, { location: Number(v) })}
                      options={(locations.data?.results ?? []).map((loc) => ({ value: loc.id, label: loc.code }))} /> : l.location_code}</Td>
                    <Td>{editable ? <TextInput size="xsmall" className="w-20" aria-label={`Rack for line ${i + 1}`} value={l.rack} onChange={(v) => setLine(i, { rack: v })} /> : l.rack}</Td>
                    {!isNew && status !== 'D' && <Td align="right">{qty(l.billed_qty)}</Td>}
                    {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                  </Tr>
                )
              })}
              {form.lines.length === 0 && <EmptyRow colSpan={13} icon={RiInboxArchiveLine}>{form.party ? 'Add lines from the pending order lines above.' : 'Pick the supplier (or a gate entry) first.'}</EmptyRow>}
            </tbody>
            {form.lines.length > 0 && (
              <tfoot><tr>
                <Tf colSpan={8} align="right" className="font-normal text-text-sub-600">Total value</Tf>
                <Tf align="right" className="tabular-nums">{money(totalValue)}</Tf>
                <Tf colSpan={4} />
              </tr></tfoot>
            )}
          </Table>
          )}
        </Card>
        {facts.length > 0 && <Card title="Authorisation" icon={RiTimeLine}><Facts items={facts} /></Card>}
      </div>
      {cancelling && <ReasonDialog title="Cancel this receipt?" busy={action.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
  )
}

/** One received item on a phone: how many came, how many were rejected, and where it is stored. Accepted = received − rejected. */
function MrnLineSheet({ line: l, locations, onChange, onClose, onRemove }: {
  line?: MaterialReceiptLine; locations: Location[]; onChange: (patch: Partial<MaterialReceiptLine>) => void; onClose: () => void; onRemove: () => void
}) {
  const accepted = l ? Number(l.received_qty || 0) - Number(l.rejected_qty || 0) : 0
  return (
    <Sheet open={Boolean(l)} onClose={onClose} icon={RiInboxArchiveLine} title={l?.item_code ?? ''}
      footer={l && (
        <>
          <Button tone="danger" icon={RiDeleteBinLine} onClick={onRemove}>Remove</Button>
          <Button tone="primary" onClick={onClose}>Done</Button>
        </>
      )}>
      {l && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{l.item_name}<br />Order {l.po_number}{l.po_qty ? `, ordered ${qty(l.po_qty)} ${l.uom ?? ''}` : ''}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label={l.uom ? `Received (${l.uom})` : 'Received'}>
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.received_qty} onChange={(v) => onChange({ received_qty: v })} />
            </Field>
            <Field label="Rejected">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rejected_qty} onChange={(v) => onChange({ rejected_qty: v })} />
            </Field>
            <Field label="Store">
              <Select value={l.location ?? ''} placeholder="Select" onChange={(v) => onChange({ location: Number(v) })}
                options={locations.map((loc) => ({ value: loc.id, label: `${loc.code} - ${loc.name}` }))} />
            </Field>
            <Field label="Rack"><TextInput size="medium" value={l.rack} onChange={(v) => onChange({ rack: v })} /></Field>
          </div>
          <Field label="Remarks"><TextInput size="medium" value={l.remarks ?? ''} onChange={(v) => onChange({ remarks: v })} /></Field>
          {accepted < 0 && <p className="m-0 text-paragraph-md text-error-base">More rejected than received. Check the count.</p>}
          <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 rounded-2xl bg-bg-white-0 p-4 text-paragraph-md ring-1 ring-inset ring-stroke-soft-200">
            <dt className="text-text-sub-600">Accepted (goes into stock)</dt>
            <dd className="m-0 text-right tabular-nums">{qty(accepted)} {l.uom}</dd>
            <dt className="text-text-sub-600">Rate</dt>
            <dd className="m-0 text-right tabular-nums">₹{money(l.rate)}</dd>
            <dt className="text-label-md text-text-strong-950">Value</dt>
            <dd className="m-0 text-right text-label-md tabular-nums text-text-strong-950">₹{money(accepted * Number(l.rate || 0))}</dd>
          </dl>
        </div>
      )}
    </Sheet>
  )
}
