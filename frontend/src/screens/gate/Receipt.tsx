import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine, RiArrowLeftLine, RiCheckDoubleLine, RiCloseCircleLine, RiEditLine, RiFileList3Line, RiInboxArchiveLine, RiSaveLine,
  RiArrowRightSLine, RiBuilding2Line, RiCalendarLine, RiFileTextLine, RiStackLine, RiCheckboxCircleLine, RiCloseLine, RiMoneyRupeeCircleLine, RiSearchLine,
} from '@remixicon/react'
import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { GateEntry, JobWorkReceipt, Location, NumberSeries, Rack, ReceiptLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardFigures, CardList, Cards, ListCard, useLoadMore } from '../../components/CardList'
import { Lookup } from '../../components/Lookup'
import { Sheet } from '../../components/Sheet'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, ErrorBanner, Field, fieldError, FormGrid, InlineField, Loading, Modal, Notice, PageHeader,
  ReasonDialog, Select, StatCard, StatusBadge, Table, Td, Tf, Th, TextInput, Tr, useDebounced,
} from '../../components/ui'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { date, dateTime, firstOfMonth, money, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'
import { ProcessChain } from '../../components/ProcessChain'
import { SeriesSelect, useDocSeries } from '../../series'

const RECEIPT_STATUSES = [{ value: 'D', label: 'Awaiting authorisation' }, { value: 'A', label: 'Authorised' }, { value: 'X', label: 'Cancelled' }]

// The list's columns: what each shows, and how its filter box works (the server knows the same keys).
const RECEIPT_COLUMNS: GridColumn<JobWorkReceipt>[] = [
  { key: 'number', label: 'Receipt', width: 130, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="text-text-sub-600">{date(r.date)}</span> },
  { key: 'gate_entry', label: 'Gate entry', width: 130, filter: 'text', cell: (r) => r.gate_entry_number },
  { key: 'party', label: 'Party', width: 230, filter: 'text', text: (r) => r.party_name, cell: (r) => <span title={r.party_name}>{r.party_name}</span> },
  { key: 'challan', label: 'Challan / F57', width: 170, filter: 'text',
    text: (r) => `${r.f57_no || r.challan_no}${r.challan_date ? ` ${date(r.challan_date)}` : ''}`,
    cell: (r) => <>{r.f57_no || r.challan_no} {r.challan_date && <span className="text-text-sub-600">{date(r.challan_date)}</span>}</> },
  { key: 'job_work', label: 'Job work', width: 150, filter: 'text', cell: (r) => r.job_work },
  { key: 'value', label: 'Value', width: 120, align: 'right', filter: 'number', text: (r) => r.total_value, cell: (r) => money(r.total_value) },
  { key: 'status', label: 'Status', width: 170, filter: { options: RECEIPT_STATUSES }, text: (r) => r.status_display,
    cell: (r) => <StatusBadge status={r.status} label={r.status_display} /> },
]

export function ReceiptList() {
  const navigate = useNavigate()
  const { can } = useSession()
  // Opened from the dashboard with a status ("drafts", "waiting"): every such document is listed, whatever its date.
  const [params] = useSearchParams()
  const anyDate = params.has('status') || params.has('f_status')
  const grid = useGrid(RECEIPT_COLUMNS, { status: '', from: anyDate ? '' : firstOfMonth(), to: anyDate ? '' : today() })
  const { f, page, size } = grid
  const { status, from, to } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<JobWorkReceipt>>(`/gate/job-work-receipts/${qs({ ...grid.params, from: undefined, to: undefined, status, date_from: from, date_to: to, page: p, page_size: n })}`, { allUnits: true })
  // Phones show the list as cards that load 30 at a time, with their own search box.
  const isPhone = useIsPhone()
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<JobWorkReceipt>('/gate/job-work-receipts/', { search: debounced, status, date_from: from, date_to: to }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/gate/job-work-receipts', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('gate.add_jobworkreceipt')
    ? [{ label: 'New receipt', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/gate/receipts/new') }] : []
  return (
    <div>
      <PageHeader title="Material receipts (job work)" code="S3052" icon={RiInboxArchiveLine} description="Job work material taken into stock against gate entries.">
        {isPhone && can('gate.add_jobworkreceipt') && <ButtonLink tone="primary" icon={RiAddLine} to="/gate/receipts/new">New receipt</ButtonLink>}
      </PageHeader>
      {isPhone ? (
        <>
          <ErrorBanner error={cards.error} />
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" placeholder="Receipt, party, challan / F57, gate entry" aria-label="Search" value={search} onChange={setSearch} />
            <div className="grid grid-cols-2 gap-2">
              <InlineField label="From"><TextInput type="date" className="w-full" value={from} onChange={(v) => f.apply({ from: v })} /></InlineField>
              <InlineField label="To"><TextInput type="date" className="w-full" value={to} onChange={(v) => f.apply({ to: v })} /></InlineField>
            </div>
            <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={(v) => f.apply({ status: v })} options={RECEIPT_STATUSES} />
          </div>
          <CardList list={cards} noun="receipts" getKey={(r) => r.id} empty="No receipts for these dates." onOpen={(r) => navigate(`/gate/receipts/${r.id}`)}
            render={(r) => (
              <ListCard title={r.number} right={`₹${money(r.total_value)}`} subtitle={r.party_name}
                meta={`${date(r.date)} · ${r.f57_no || r.challan_no ? `challan ${r.f57_no || r.challan_no}` : r.gate_entry_number}`}
                status={<StatusBadge status={r.status} label={r.status_display} />} />
            )} />
        </>
      ) : (
      <DataGrid listKey="gate-receipts" title="Material receipts (job work)" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/gate/receipts/${r.id}`)} actions={actions} noun="receipts"
        onRefresh={() => void list.refetch()}
        summary={<>{from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'today'}</b></> : 'All dates'}
          {status && <> · <b className="font-medium text-text-strong-950">{RECEIPT_STATUSES.find((x) => x.value === status)?.label}</b></>}</>}
        empty="No receipts match. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
          <Select aria-label="Status" className="w-52" value={f.draft.status} placeholder="Any status" onChange={(v) => f.apply({ status: v })} options={RECEIPT_STATUSES} />
        </>} />
      )}
    </div>
  )
}

type Form = Omit<Partial<JobWorkReceipt>, 'lines'> & { lines: ReceiptLine[] }

/** CMC's receipt rate: value / received qty (challan qty when nothing was received), rounded half up to the paise.
 *  Worked in whole paise and thousandths of a unit so it agrees with the server to the paise. */
function rateFromValue(value: string | number | null | undefined, received: string | number | null | undefined, challan?: string | number | null) {
  const paise = Math.round(Number(value || 0) * 100)
  const milli = Math.round(Number(received || 0) * 1000) || Math.round(Number(challan || 0) * 1000)
  if (!milli || paise <= 0) return '0'
  return (Math.floor((2 * paise * 1000 + milli) / (2 * milli)) / 100).toFixed(2)
}

export function ReceiptEditor() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can, company } = useSession()
  const [form, setForm] = useState<Form>({ date: today(), lines: [], f57_no: '', rrgr_no: '', road_permit_no: '', rel_no: '', transporter: '', vehicle_no: '', job_work: '', job_work_type: 'N', remarks: '', total_cases: 0, rrgr_date: null, f57_date: null })
  const [cancelling, setCancelling] = useState(false)
  const [reopening, setReopening] = useState(false)
  const [notice, setNotice] = useState('')
  const isPhone = useIsPhone()
  const [openLine, setOpenLine] = useState<number | null>(null)
  // Lines whose rate was typed (value follows the rate); every other line is value-first.
  const [rateTyped, setRateTyped] = useState<Set<number>>(() => new Set())

  const receipt = useQuery({ queryKey: ['/gate/job-work-receipts', id], queryFn: () => api<JobWorkReceipt>(`/gate/job-work-receipts/${id}/`), enabled: !isNew })
  const series = useQuery({ queryKey: ['/number-series', 'JR'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=JR&is_active=true') })
  const locations = useQuery({ queryKey: ['/masters/locations', 'all'], queryFn: () => api<Page<Location>>('/masters/locations/?is_active=true&page_size=200') })
  const racks = useQuery({ queryKey: ['/masters/racks', 'all'], queryFn: () => api<Page<Rack>>('/masters/racks/?is_active=true&page_size=1000') })
  const racksOf = (loc: number | null) => (racks.data?.results ?? []).filter((r) => r.location === loc)
  // New lines start in the company's receipt store (Settings; blank = JWS), on its rack when it has just one.
  const storeOf = (code?: string) => { const all = locations.data?.results ?? []; return (all.find((l) => l.code === (code || 'JWS')) ?? all.find((l) => l.code === 'JWS') ?? all[0])?.id ?? null }
  const onlyRack = (loc: number | null) => { const rs = racksOf(loc); return rs.length === 1 ? rs[0].code : '' }
  const gateEntryId = form.gate_entry ?? (isNew && params.get('gate_entry') ? Number(params.get('gate_entry')) : undefined)
  const gate = useQuery({ queryKey: ['/gate/entries', String(gateEntryId)], queryFn: () => api<GateEntry>(`/gate/entries/${gateEntryId}/`), enabled: Boolean(gateEntryId) })

  useEffect(() => { if (receipt.data) setForm({ ...receipt.data }) }, [receipt.data])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))
  // When a gate entry is picked on a new receipt, bring its lines and challan details across.
  useEffect(() => {
    const g = gate.data
    if (!isNew || !g || form.gate_entry === g.id && form.lines.length) return
    const defaultLoc = storeOf(company?.receipt_store)
    setForm((f) => ({
      ...f,
      gate_entry: g.id,
      party_name: g.party_name,
      challan_no: g.challan_no,
      challan_date: g.challan_date,
      // F57 is the principal's own challan number: typed from their paper, not copied from the challan.
      f57_date: f.f57_date || g.challan_date,
      transporter: f.transporter || g.transporter_name,
      vehicle_no: f.vehicle_no || g.vehicle_no,
      total_cases: f.total_cases || g.packets,
      lines: g.lines.map((l) => ({
        gate_line: l.id!, item: l.item, item_code: l.item_code, item_name: l.item_name, uom: l.uom, challan_qty: l.challan_qty,
        received_qty: l.challan_qty, rejected_qty: '0', rate: '0', value: '0', receive_type: 'N',
        // The item's own store and rack (item master), else the job work store.
        location: l.store_location ?? defaultLoc, rack: l.store_location ? l.store_rack ?? '' : onlyRack(defaultLoc),
      })),
    }))
  }, [isNew, gate.data, locations.data, form.gate_entry, form.lines.length])
  // Lines can arrive before the location list; give them the default location once it loads.
  useEffect(() => {
    const defaultLoc = storeOf(company?.receipt_store)
    if (!isNew || !defaultLoc || !form.lines.some((l) => l.location == null || (l.location === defaultLoc && !l.rack && onlyRack(defaultLoc)))) return
    setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.location == null || (l.location === defaultLoc && !l.rack) ? { ...l, location: defaultLoc, rack: onlyRack(defaultLoc) } : l)) }))
  }, [isNew, locations.data, racks.data, form.lines])

  const status = receipt.data?.status ?? 'D'
  const editable = status === 'D' && (isNew ? can('gate.add_jobworkreceipt') : can('gate.change_jobworkreceipt'))
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  // As in CMC, value first: the value is typed from the customer's challan and the rate is worked out from it
  // (value / received qty, to the paise). A typed rate still works the other way and fills the value.
  const setLine = (i: number, patch: Partial<ReceiptLine>) => {
    const key = form.lines[i]?.gate_line
    const byRate = 'rate' in patch ? true : 'value' in patch ? false : rateTyped.has(key)
    if ('rate' in patch || 'value' in patch) setRateTyped((s) => { const n = new Set(s); if (byRate) n.add(key); else n.delete(key); return n })
    set({
      lines: form.lines.map((l, j) => {
        if (j !== i) return l
        const next = { ...l, ...patch }
        if (!('rate' in patch || 'value' in patch || 'received_qty' in patch)) return next
        if (byRate) {
          if (Number(next.rate || 0) > 0) next.value = (Number(next.received_qty || 0) * Number(next.rate)).toFixed(2)
        } else if (Number(next.value || 0) > 0) {
          next.rate = rateFromValue(next.value, next.received_qty, next.challan_qty)
        }
        return next
      }),
    })
  }
  const lineValue = (l: ReceiptLine) => Number(l.value || 0) || Number(l.received_qty || 0) * Number(l.rate || 0)
  const totalValue = form.lines.reduce((s, l) => s + lineValue(l), 0)

  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        lines: form.lines.map(({ gate_line, received_qty, rejected_qty, rate, value, receive_type, location, rack }) => ({
          gate_line, received_qty: received_qty || '0', rejected_qty: rejected_qty || '0', rate: rate || '0', value: value || '0', receive_type, location, rack,
        })),
      }
      return isNew ? api<JobWorkReceipt>('/gate/job-work-receipts/', { method: 'POST', json: body }) : api<JobWorkReceipt>(`/gate/job-work-receipts/${id}/`, { method: 'PUT', json: body })
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(['/gate/job-work-receipts', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/gate/job-work-receipts'] })
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries'] })
      setNotice(saved.status === 'A'
        ? `Receipt ${saved.number} saved and authorised: every item arrived in full, so the material is in stock and the gate entry is closed.`
        : `Receipt ${saved.number} saved. Some items are short, so it goes into stock when authorised.`)
      if (isNew) navigate(`/gate/receipts/${saved.id}`, { replace: true })
    },
  })
  const action = useMutation({
    mutationFn: ({ verb, body }: { verb: 'authorise' | 'unauthorise' | 'cancel'; body?: unknown }) =>
      api<JobWorkReceipt>(`/gate/job-work-receipts/${id}/${verb}/`, { method: 'POST', json: body ?? {} }),
    onSuccess: (done, { verb }) => {
      queryClient.setQueryData(['/gate/job-work-receipts', String(done.id)], done)
      setCancelling(false)
      setReopening(false)
      setNotice(verb === 'authorise' ? 'Authorised. The material is now in stock and the gate entry is closed.'
        : verb === 'unauthorise' ? 'Open for changes. Its stock has been taken back out; save it again to receive it.'
        : 'Receipt cancelled and stock reversed.')
      void queryClient.invalidateQueries({ queryKey: ['/gate/job-work-receipts'] })
      void queryClient.invalidateQueries({ queryKey: ['/gate/entries'] })
    },
  })

  if (!isNew && receipt.isLoading) return <Loading />
  const err = save.error ?? action.error
  // The rarely used header fields open by themselves when one of them already has something in it.
  const moreFilled = Boolean(form.rrgr_no || form.rrgr_date || form.road_permit_no || Number(form.total_cases) || form.rel_no
    || form.transporter || form.vehicle_no || form.job_work_type === 'C' || form.job_work)
  const r = receipt.data

  return (
    <div>
      <PageHeader
        title={isNew ? 'New material receipt (job work)' : `Material receipt (job work) ${r?.number}`}
        code="S3013"
        icon={RiInboxArchiveLine}
        badge={!isNew ? <StatusBadge status={status} label={r?.status_display} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/gate/receipts">List</ButtonLink>
        {!isNew && status !== 'X' && can('gate.cancel_jobworkreceipt') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel receipt</Button>}
        {status === 'A' && can('gate.authorise_jobworkreceipt') && can('gate.change_jobworkreceipt') && (
          <Button tone="primary" icon={RiEditLine} onClick={() => { setNotice(''); setReopening(true) }}>Edit</Button>
        )}
        {editable && <Button tone={isNew ? 'primary' : 'neutral'} icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
        {!isNew && status === 'D' && can('gate.authorise_jobworkreceipt') && (
          <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => action.mutate({ verb: 'authorise' })} disabled={action.isPending}>Authorise</Button>
        )}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {status === 'A' && (
        <Notice tone="success">
          Received. The material is in stock and gate entry {r?.gate_entry_number} is closed. Authorised by {r?.authorised_by_name} on {dateTime(r?.authorised_at)}.
        </Notice>
      )}
      {status === 'X' && <Notice tone="warning">Cancelled: {r?.cancel_reason}</Notice>}

      <div className="flex flex-col gap-6">
        {!editable && r && <ReceiptSummary r={r} lines={form.lines} totalValue={totalValue} />}
        {editable && <Card title="Receipt" icon={RiFileList3Line} description="Pick the gate entry: the supplier, challan and items come from it.">
          <FormGrid>
            <Field label="Gate entry (party challan)" required wide error={fieldError(err, 'gate_entry')} hint={isNew ? 'Job work gate entries still waiting for their receipt' : undefined}>
              <Lookup<GateEntry> endpoint="/gate/entries/" value={gateEntryId ?? null} disabled={!isNew} params={{ pending: 'true', entry_type: 'JOB' }}
                display={(g) => `${g.number} · ${g.party_name} · challan ${g.challan_no}`}
                onChange={(gid) => set({ gate_entry: gid ?? undefined, lines: [] })} aria-label="Gate entry" />
            </Field>
            <Field label="Date" required error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
            <Field label="Series" error={fieldError(err, 'series')} hint={isNew ? `Receipt no. on saving: ${(series.data ?? []).find((x) => x.id === form.series)?.preview ?? '—'}` : `Receipt no. ${form.number}`}>
              <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} next={false} onChange={(id) => set({ series: id })} />
            </Field>
          </FormGrid>
          {gate.data && (
            <div className="mx-5 mb-5 grid gap-x-8 gap-y-3 rounded-xl bg-bg-weak-50 px-4 py-3 sm:grid-cols-2 xl:grid-cols-4">
              {([
                ['Supplier (principal)', gate.data.party_name, gate.data.party_code],
                ['Party challan', gate.data.challan_no || '—', date(gate.data.challan_date)],
                ['Arrived at gate', dateTime(gate.data.entry_at), gate.data.vehicle_no ? `Vehicle ${gate.data.vehicle_no}` : undefined],
                ['Items on the challan', `${gate.data.lines.length} line${gate.data.lines.length === 1 ? '' : 's'}`, `${qty(String(gate.data.lines.reduce((t, l) => t + Number(l.challan_qty || 0), 0)))} pcs`],
              ] as [string, string, string | undefined][]).map(([k, v, sub]) => (
                <div key={k} className="min-w-0">
                  <div className="text-label-xs text-text-soft-400">{k}</div>
                  <div className="truncate text-label-md text-text-strong-950" title={v}>{v}</div>
                  {sub && <div className="text-paragraph-xs text-text-sub-600">{sub}</div>}
                </div>
              ))}
            </div>
          )}
          <FormGrid className="border-t border-stroke-soft-200 pt-5">
            <Field label="F57 no." hint={company?.f57_mandatory ? "Principal's job work challan (ITC-04): required, digits only." : "Principal's job work challan (ITC-04). Left blank, the party challan no. is used."} error={fieldError(err, 'f57_no')}>
              <TextInput value={form.f57_no} inputMode="numeric" placeholder={gate.data?.challan_no || ''} onChange={(v) => set({ f57_no: v })} />
            </Field>
            <Field label="F57 date"><TextInput type="date" value={form.f57_date} onChange={(v) => set({ f57_date: v || null })} /></Field>
            <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
          <details className="group border-t border-stroke-soft-200 px-5 py-3" open={moreFilled || undefined}>
            <summary className="flex cursor-pointer select-none items-center gap-2 text-label-sm text-text-sub-600 marker:content-none">
              <RiArrowRightSLine className="size-5 transition group-open:rotate-90" />
              More details — challan correction, RRGR, road permit, cases, transporter, vehicle, job work type
            </summary>
            <FormGrid className="px-0 pb-1 pt-4">
              <Field label="Challan no." hint="As on the gate entry; change only to correct it"><TextInput value={form.challan_no} onChange={(v) => set({ challan_no: v })} /></Field>
              <Field label="Challan date"><TextInput type="date" value={form.challan_date} onChange={(v) => set({ challan_date: v || null })} /></Field>
              <Field label="RRGR no."><TextInput value={form.rrgr_no} onChange={(v) => set({ rrgr_no: v })} /></Field>
              <Field label="RRGR date"><TextInput type="date" value={form.rrgr_date} onChange={(v) => set({ rrgr_date: v || null })} /></Field>
              <Field label="Road permit no."><TextInput value={form.road_permit_no} onChange={(v) => set({ road_permit_no: v })} /></Field>
              <Field label="Total cases"><TextInput type="number" align="right" value={form.total_cases || ''} placeholder="0" onChange={(v) => set({ total_cases: Number(v) || 0 })} /></Field>
              <Field label="Rel. no."><TextInput value={form.rel_no} onChange={(v) => set({ rel_no: v })} /></Field>
              <Field label="Transporter"><TextInput value={form.transporter} onChange={(v) => set({ transporter: v })} /></Field>
              <Field label="Vehicle no."><TextInput value={form.vehicle_no} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} /></Field>
              <Field label="Job work type"><Select value={form.job_work_type ?? ''} placeholder="Not said" onChange={(v) => set({ job_work_type: v as Form['job_work_type'] })}
                options={[{ value: 'N', label: 'Normal job work' }, { value: 'C', label: 'Capital job work' }]} /></Field>
              <Field label="Job work (process)"><TextInput value={form.job_work} placeholder="e.g. Anodizing" onChange={(v) => set({ job_work: v })} /></Field>
            </FormGrid>
          </details>
        </Card>}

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
                        <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">₹{money(lineValue(l))}</span>
                      </span>
                      <span className="truncate text-paragraph-sm text-text-sub-600">{l.item_name}</span>
                      <CardFigures items={[
                        ['On challan', `${qty(l.challan_qty)} ${l.uom ?? ''}`],
                        ['Received', <span key="v" className={short ? 'text-warning-base' : ''}>{qty(l.received_qty)}</span>],
                        ['Store', `${locations.data?.results.find((x) => x.id === l.location)?.code ?? l.location_code ?? '–'}${l.rack ? ` / ${l.rack}` : ''}`],
                      ]} />
                      {(l.receive_type === 'R' || (!isNew && l.inspection_display)) && (
                        <span className="text-paragraph-xs text-text-sub-600">{[l.receive_type === 'R' && 'Rework', !isNew && l.inspection_display].filter(Boolean).join(' · ')}</span>
                      )}
                    </span>
                  )
                }} />
              <p className="mt-3 flex justify-between px-1 text-label-md text-text-strong-950"><span>Total value</span><span className="tabular-nums">₹{money(totalValue)}</span></p>
              <ReceiptLineSheet line={openLine != null ? form.lines[openLine] : undefined} locations={locations.data?.results ?? []}
                value={openLine != null && form.lines[openLine] ? lineValue(form.lines[openLine]) : 0}
                racks={openLine != null ? racksOf(form.lines[openLine]?.location ?? null) : []}
                onChange={(patch) => openLine != null && setLine(openLine, patch)} onClose={() => setOpenLine(null)} />
            </div>
          ) : (
            <Table dense>
              <thead><tr><Th>Item code</Th><Th>Item name</Th><Th>Unit</Th><Th align="right">Chl. qty</Th><Th align="right">Rec. qty</Th><Th align="right">Rejected</Th><Th align="right">Accepted</Th><Th align="right">Rate</Th><Th align="right">Value</Th><Th>Type</Th><Th>Store</Th><Th>Rack</Th>{!isNew && <Th>Inspection</Th>}</tr></thead>
              <tbody>
                {form.lines.map((l, i) => (
                  <Tr key={l.gate_line}>
                    <Td strong>{l.item_code}</Td><Td>{l.item_name}</Td><Td muted>{l.uom}</Td>
                    <Td align="right" className="tabular-nums">{qty(l.challan_qty)}</Td>
                    <Td align="right" className="tabular-nums">{editable ? <TextInput aria-label={`Received quantity for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-24" type="number" step="any" value={l.received_qty} onChange={(v) => setLine(i, { received_qty: v })} /> : qty(l.received_qty)}</Td>
                    <Td align="right" className="tabular-nums">{editable ? <TextInput aria-label={`Rejected quantity for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-20" type="number" step="any" value={l.rejected_qty} onChange={(v) => setLine(i, { rejected_qty: v })} /> : qty(l.rejected_qty)}</Td>
                    <Td align="right" className="tabular-nums">{qty(String(Number(l.received_qty || 0) - Number(l.rejected_qty || 0)))}</Td>
                    <Td align="right" className="tabular-nums">{editable ? <TextInput aria-label={`Rate for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-24" type="number" step="any" value={l.rate} onChange={(v) => setLine(i, { rate: v })} /> : money(l.rate)}</Td>
                    <Td align="right" strong className="tabular-nums">{editable ? <TextInput aria-label={`Value for ${l.item_code}`} size="xsmall" align="right" className="ml-auto w-24" type="number" step="any" value={l.value ?? ''} onChange={(v) => setLine(i, { value: v })} /> : money(lineValue(l))}</Td>
                    <Td>{editable ? (
                      <Select aria-label={`Receive type for ${l.item_code}`} size="xsmall" className="w-24" value={l.receive_type ?? 'N'} onChange={(v) => setLine(i, { receive_type: v as ReceiptLine['receive_type'] })}
                        options={[{ value: 'N', label: 'Normal' }, { value: 'R', label: 'Rework' }]} />
                    ) : l.receive_type_display}</Td>
                    <Td>{editable ? (
                      <Select aria-label={`Location for ${l.item_code}`} size="xsmall" className="w-28" value={l.location ?? ''} placeholder="Select" onChange={(v) => setLine(i, { location: v ? Number(v) : null, rack: '' })}
                        options={(locations.data?.results ?? []).map((loc) => ({ value: loc.id, label: loc.code }))} />
                    ) : l.location_code}</Td>
                    <Td>{editable ? (racksOf(l.location).length ? (
                      <Select aria-label={`Rack for ${l.item_code}`} size="xsmall" className="w-24" value={l.rack} placeholder="Pick" onChange={(v) => setLine(i, { rack: v })}
                        options={racksOf(l.location).map((r) => ({ value: r.code, label: r.code }))} />
                    ) : <TextInput aria-label={`Rack for ${l.item_code}`} size="xsmall" className="w-24" value={l.rack} onChange={(v) => setLine(i, { rack: v })} />) : l.rack}</Td>
                    {!isNew && <Td muted>{l.inspection_display}</Td>}
                  </Tr>
                ))}
              </tbody>
              <tfoot><tr><Tf colSpan={8} align="right" className="font-normal text-text-sub-600">Total value</Tf><Tf align="right" className="tabular-nums">{money(totalValue)}</Tf><Tf colSpan={isNew ? 3 : 4} /></tr></tfoot>
            </Table>
          )}
        </Card>
      </div>
      {reopening && (
        <Modal title="Edit this receipt?" icon={RiEditLine} onClose={() => setReopening(false)} footer={<>
          <Button onClick={() => setReopening(false)}>Keep as it is</Button>
          <Button tone="primary" disabled={action.isPending} onClick={() => action.mutate({ verb: 'unauthorise' })}>{action.isPending ? 'Opening…' : 'Open for changes'}</Button>
        </>}>
          <div className="flex flex-col gap-2 text-paragraph-sm text-text-sub-600">
            <p>The receipt goes back to awaiting authorisation: its material is taken back out of stock and gate entry {r?.gate_entry_number} waits for it again.</p>
            <p>Save it when done. If every item arrived in full it is authorised again straight away; otherwise authorise it.</p>
            <p>Not possible once parts from this challan have been sent back on an invoice, the material has been used, or the date is locked.</p>
          </div>
        </Modal>
      )}
      {cancelling && <ReasonDialog title="Cancel this receipt?" busy={action.isPending} onClose={() => setCancelling(false)} onSubmit={(reason) => action.mutate({ verb: 'cancel', body: { reason } })} />}
    </div>
  )
}

/** One received item on a phone: how many came in good, how many rejected, value or rate, type, and where it is stored. */
function ReceiptLineSheet({ line: l, value, locations, racks, onChange, onClose }: {
  line?: ReceiptLine; value: number; locations: Location[]; racks: { code: string }[]
  onChange: (patch: Partial<ReceiptLine>) => void; onClose: () => void
}) {
  const off = l ? Number(l.challan_qty) - Number(l.received_qty || 0) - Number(l.rejected_qty || 0) : 0
  return (
    <Sheet open={Boolean(l)} onClose={onClose} icon={RiInboxArchiveLine} title={l?.item_code ?? ''}
      footer={l && <Button tone="primary" onClick={onClose}>Done</Button>}>
      {l && (
        <div className="flex flex-col gap-4 pb-2">
          <p className="m-0 text-paragraph-md text-text-sub-600">{l.item_name}<br />On the challan: {qty(l.challan_qty)} {l.uom}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Received">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.received_qty} onChange={(v) => onChange({ received_qty: v })} />
            </Field>
            <Field label="Rejected">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rejected_qty} onChange={(v) => onChange({ rejected_qty: v })} />
            </Field>
            <Field label="Value (₹)" hint="From the challan">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.value ?? ''} onChange={(v) => onChange({ value: v })} />
            </Field>
            <Field label="Rate (₹)">
              <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rate} onChange={(v) => onChange({ rate: v })} />
            </Field>
          </div>
          <Field label="Type">
            <Select value={l.receive_type ?? 'N'} onChange={(v) => onChange({ receive_type: v as ReceiptLine['receive_type'] })}
              options={[{ value: 'N', label: 'Normal' }, { value: 'R', label: 'Rework' }]} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Store">
              <Select value={l.location ?? ''} placeholder="Select" onChange={(v) => onChange({ location: v ? Number(v) : null, rack: '' })}
                options={locations.map((loc) => ({ value: loc.id, label: loc.code }))} />
            </Field>
            <Field label="Rack">
              {racks.length ? (
                <Select value={l.rack} placeholder="Pick" onChange={(v) => onChange({ rack: v })} options={racks.map((r) => ({ value: r.code, label: r.code }))} />
              ) : <TextInput size="medium" value={l.rack} onChange={(v) => onChange({ rack: v })} />}
            </Field>
          </div>
          {off !== 0 && (
            <p className="m-0 text-paragraph-md text-warning-base">
              {off > 0 ? `${qty(off)} fewer than the challan.` : `${qty(-off)} more than the challan.`} Check the count before saving.
            </p>
          )}
          <p className="m-0 flex justify-between rounded-2xl bg-bg-white-0 p-4 text-label-md text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
            <span className="text-text-sub-600">Accepted {qty(String(Number(l.received_qty || 0) - Number(l.rejected_qty || 0)))}</span><span className="tabular-nums">₹{money(value)}</span>
          </p>
        </div>
      )}
    </Sheet>
  )
}

/** A saved receipt that isn't being changed: the facts at a glance instead of a grid of greyed-out boxes. */
function ReceiptSummary({ r, lines, totalValue }: { r: JobWorkReceipt; lines: ReceiptLine[]; totalValue: number }) {
  const sum = (f: (l: ReceiptLine) => string | number | null | undefined) => lines.reduce((s, l) => s + Number(f(l) || 0), 0)
  const received = sum((l) => l.received_qty)
  const rejected = sum((l) => l.rejected_qty)
  const rework = lines.filter((l) => l.receive_type === 'R').length
  const more: [string, string][] = ([
    ['RRGR', [r.rrgr_no, date(r.rrgr_date)].filter(Boolean).join(' · ')],
    ['Road permit no.', r.road_permit_no],
    ['Total cases', r.total_cases ? String(r.total_cases) : ''],
    ['Rel. no.', r.rel_no],
    ['Transporter', r.transporter],
    ['Vehicle no.', r.vehicle_no],
    ['Job work type', r.job_work_type === 'C' ? 'Capital job work' : r.job_work_type === 'N' ? 'Normal job work' : ''],
    ['Job work (process)', r.job_work],
  ] as [string, string | null | undefined][]).filter((x): x is [string, string] => Boolean(x[1]))
  return (
    <>
      <ProcessChain kind="jw_receipt" id={r.id} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatCard icon={RiBuilding2Line} label="Supplier (principal)" value={<span className="text-label-lg">{r.party_name}</span>} sub={r.party_code} />
        <StatCard icon={RiFileTextLine} tone="feature" label="Party challan" value={<span className="text-label-lg">{r.challan_no || '—'}</span>}
          sub={[date(r.challan_date), r.f57_no && `F57 ${r.f57_no}${r.f57_date && r.f57_date !== r.challan_date ? ` (${date(r.f57_date)})` : ''}`].filter(Boolean).join(' · ')} />
        <StatCard icon={RiCalendarLine} tone="information" label="Receipt date" value={<span className="text-label-lg">{date(r.date)}</span>} sub={r.remarks || 'No remarks'} />
      </div>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard icon={RiStackLine} label="Items" value={lines.length} sub={rework ? `${rework} on rework` : 'All normal'} />
        <StatCard icon={RiCheckboxCircleLine} tone="success" label="Accepted qty" value={qty(String(received - rejected))} sub={`of ${qty(String(received))} received`} />
        <StatCard icon={RiCloseLine} tone={rejected ? 'error' : 'primary'} label="Rejected qty" value={qty(String(rejected))} sub={rejected ? 'Kept out of stock' : 'Nothing rejected'} />
        <StatCard icon={RiMoneyRupeeCircleLine} tone="warning" label="Value" value={money(totalValue)} sub="Job work value of the parts" />
      </div>
      {more.length > 0 && (
        <Card title="Receipt details" icon={RiFileList3Line}>
          <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
            {more.map(([k, v]) => (
              <div key={k} className={k === 'Remarks' ? 'sm:col-span-2 xl:col-span-4' : undefined}>
                <dt className="text-label-xs uppercase tracking-wide text-text-soft-400">{k}</dt>
                <dd className="m-0 mt-1 break-words text-paragraph-sm text-text-strong-950">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
    </>
  )
}
