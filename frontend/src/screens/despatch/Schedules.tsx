import {
  RiAddLine, RiArrowLeftLine, RiCalendarEventLine, RiCalendarScheduleLine, RiDeleteBinLine, RiFileExcel2Line, RiFileCopyLine,
  RiSaveLine, RiUser3Line,
} from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { DeliveryInstruction, DiLine, Item, MonthlySchedule, Party, ScheduleLine } from '../../api/types'
import { useSession } from '../../auth/session'
import { Lookup } from '../../components/Lookup'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, IconButton, InlineField, Loading, Notice,
  PageHeader, Select, Table, Td, TextInput, Tf, Th, Tr } from '../../components/ui'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { date, dateTime, firstOfMonth, localInput, qty, today } from '../../format'
import { UnitTag } from '../../components/UnitTag'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const daysIn = (y: number, m: number) => new Date(y, m, 0).getDate()
const sumDays = (d: Record<string, string>) => Object.values(d).reduce((s, v) => s + Number(v || 0), 0)

// ---------------------------------------------------------------- DI schedule (S5004)

const DI_COLUMNS: GridColumn<DeliveryInstruction>[] = [
  { key: 'date', label: 'Date', width: 110, fixed: true, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="font-medium text-text-strong-950">{date(r.date)}</span> },
  { key: 'party', label: 'Customer', width: 260, filter: 'text', text: (r) => `${r.party_name} ${r.party_code}`,
    cell: (r) => <span title={r.party_name}>{r.party_name} <span className="text-text-sub-600">{r.party_code}</span><UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'di_numbers', label: 'DI numbers', width: 280, filter: 'text', sortable: false, text: (r) => r.di_numbers.join(', '),
    cell: (r) => <span className="text-text-sub-600">{r.di_numbers.slice(0, 6).join(', ')}{r.di_numbers.length > 6 ? ` +${r.di_numbers.length - 6}` : ''}</span> },
  { key: 'lines', label: 'Lines', width: 80, align: 'right', filter: 'number', cell: (r) => r.lines.length },
  { key: 'qty', label: 'Total qty', width: 110, align: 'right', filter: 'number', text: (r) => r.total_qty, cell: (r) => qty(r.total_qty) },
]

export function DiList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(DI_COLUMNS, { from: firstOfMonth(), to: '' })
  const { f, page, size } = grid
  const { from, to } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<DeliveryInstruction>>(`/despatch/delivery-instructions/${qs({ ...grid.params, from: undefined, to: undefined, date_from: from, date_to: to, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/despatch/delivery-instructions', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('despatch.add_deliveryinstruction')
    ? [{ label: 'New DI', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/despatch/di/new') }] : []
  return (
    <div>
      <PageHeader title="DI schedule" code="S5004" icon={RiCalendarEventLine}
        description="Customers' delivery instructions: what to deliver, when. One entry per customer per day." />
      <DataGrid listKey="despatch-di" title="DI schedule" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/despatch/di/${r.id}`)} actions={actions} noun="DI entries"
        onRefresh={() => void list.refetch()}
        summary={from || to ? <>Period <b className="font-medium text-text-strong-950">{from ? date(from) : 'start'} – {to ? date(to) : 'onwards'}</b></> : 'All dates'}
        empty="No DI match. Widen the period or clear a filter."
        toolbar={<>
          <InlineField label="Period"><TextInput type="date" className="w-36" aria-label="From" value={f.draft.from} onChange={f.set('from')} /></InlineField>
          <InlineField label="to"><TextInput type="date" className="w-36" aria-label="To" value={f.draft.to} onChange={f.set('to')} /></InlineField>
        </>} />
    </div>
  )
}

const blankDi = (): DiLine => ({ item: null, di_no: '', qty: '', tentative_qty: '0', unload_time: '', removal_at: null, unload_location: '', batch_no: '' })

export function DiEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const fileInput = useRef<HTMLInputElement>(null)
  const [form, setForm] = useState<{ party?: number; date: string; remarks: string; lines: DiLine[] }>({ date: today(), remarks: '', lines: [blankDi()] })
  const [notice, setNotice] = useState('')
  const [fileError, setFileError] = useState<unknown>(null)
  const di = useQuery({ queryKey: ['/despatch/delivery-instructions', id], queryFn: () => api<DeliveryInstruction>(`/despatch/delivery-instructions/${id}/`), enabled: !isNew })
  useEffect(() => { if (di.data) setForm({ party: di.data.party, date: di.data.date, remarks: di.data.remarks, lines: di.data.lines }) }, [di.data])
  const editable = isNew ? can('despatch.add_deliveryinstruction') : can('despatch.change_deliveryinstruction')
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<DiLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  const body = () => ({ ...form, lines: form.lines.filter((l) => l.item && l.di_no).map((l) => ({ ...l, qty: l.qty || '0', tentative_qty: l.tentative_qty || '0', removal_at: l.removal_at || null })) })
  const save = useMutation({
    mutationFn: () => (isNew
      ? api<DeliveryInstruction>('/despatch/delivery-instructions/', { method: 'POST', json: body() })
      : api<DeliveryInstruction>(`/despatch/delivery-instructions/${id}/`, { method: 'PUT', json: body() })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/despatch/delivery-instructions', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/despatch/delivery-instructions'] })
      setNotice('DI saved. It now shows in despatch planning and can be picked on packing lists.')
      if (isNew) navigate(`/despatch/di/${saved.id}`, { replace: true })
    },
  })
  const remove = useMutation({
    mutationFn: () => api(`/despatch/delivery-instructions/${id}/`, { method: 'DELETE' }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['/despatch/delivery-instructions'] }); navigate('/despatch/di') },
  })
  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('party', String(form.party))
      fd.append('date', form.date)
      return api<{ lines: DiLine[] }>('/despatch/delivery-instructions/import/', { method: 'POST', body: fd })
    },
    onSuccess: (res) => {
      set({ lines: [...form.lines.filter((l) => l.item && l.di_no), ...res.lines.map((l) => ({ ...blankDi(), ...l }))] })
      setNotice(`${res.lines.length} line(s) read from the sheet. Check them and save.`)
    },
    onError: setFileError,
  })

  if (!isNew && di.isLoading) return <Loading />
  const err = save.error ?? remove.error
  const uploadErrors = (fileError as { fields?: Record<string, string[]> } | null)?.fields?.errors
  const anyPacked = form.lines.some((l) => Number(l.packed_qty ?? 0) > 0)

  return (
    <div>
      <PageHeader title={isNew ? 'New DI' : `DI · ${di.data?.party_name} · ${date(di.data?.date)}`} code="S5004" icon={RiCalendarEventLine}
        description="Enter each DI number the customer sent for this day. Lines already packed cannot be removed or reduced below the packed quantity.">
        <ButtonLink icon={RiArrowLeftLine} to="/despatch/di">List</ButtonLink>
        {editable && <Button icon={RiFileExcel2Line} disabled={!form.party || upload.isPending} onClick={() => fileInput.current?.click()}>Import Excel</Button>}
        {!isNew && !anyPacked && can('despatch.delete_deliveryinstruction') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => remove.mutate()}>Delete</Button>}
        {editable && <Button tone="primary" icon={RiSaveLine} disabled={save.isPending} onClick={() => { setNotice(''); setFileError(null); save.mutate() }}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
      </PageHeader>
      <input ref={fileInput} type="file" accept=".xlsx,.xls" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; setFileError(null); if (f) upload.mutate(f) }} />
      <ErrorBanner error={err} />
      {uploadErrors ? <Notice tone="error"><b>The sheet has problems:</b><ul className="m-0 list-disc pl-4">{uploadErrors.map((e) => <li key={e}>{e}</li>)}</ul></Notice> : <ErrorBanner error={fileError} />}
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      <div className="flex flex-col gap-6">
        <Card title="Customer & date" icon={RiUser3Line}>
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Customer" error={fieldError(err, 'party')} wide>
              <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} disabled={anyPacked} display={(x) => `${x.code} - ${x.name}`} onChange={(pid) => set({ party: pid ?? undefined })} aria-label="Customer" />
            </Field>
            <Field label="DI date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} disabled={anyPacked} onChange={(v) => set({ date: v })} /></Field>
            <Field label="Remarks"><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
          <p className="mt-3 text-paragraph-xs text-text-sub-600">Excel import: first sheet with columns <b>Date, Item, Qty, DI No, Rem date</b> (Item can be our code or the customer's part no.). Only rows for this DI date are taken.</p>
        </Card>
        <Card title="Delivery instructions" icon={RiCalendarEventLine} bodyClassName="p-3">
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          <Table dense>
            <thead><tr>
              <Th className="w-8">#</Th><Th className="min-w-[220px]">Item</Th><Th>DI no.</Th><Th align="right">Qty</Th><Th align="right">Tentative</Th>
              <Th>Unload time</Th><Th>Despatch by</Th><Th>Dock / remark</Th><Th align="right">Packed</Th><Th align="right">Invoiced</Th>{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => {
                const packed = Number(l.packed_qty ?? 0) > 0
                return (
                  <Tr key={l.id ?? `n${i}`}>
                    <Td muted>{i + 1}</Td>
                    <Td>{editable && !packed ? (
                      <Lookup<Item> endpoint="/masters/items/" size="xsmall" value={l.item} display={(r) => `${r.code} - ${r.name}`} aria-label={`Item for line ${i + 1}`}
                        onChange={(iid, rec) => setLine(i, { item: iid, item_code: rec?.code, item_name: rec?.name })} />
                    ) : <span><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></span>}</Td>
                    <Td>{editable && !packed ? <TextInput size="xsmall" className="w-32" aria-label={`DI number for line ${i + 1}`} value={l.di_no} onChange={(v) => setLine(i, { di_no: v })} /> : l.di_no}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-24" type="number" step="any" aria-label={`Quantity for line ${i + 1}`} value={l.qty} onChange={(v) => setLine(i, { qty: v })} /> : qty(l.qty)}</Td>
                    <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-20" type="number" step="any" aria-label={`Tentative quantity for line ${i + 1}`} value={l.tentative_qty} onChange={(v) => setLine(i, { tentative_qty: v })} /> : Number(l.tentative_qty) ? qty(l.tentative_qty) : ''}</Td>
                    <Td>{editable ? <TextInput size="xsmall" className="w-24" type="time" aria-label={`Unloading time for line ${i + 1}`} value={l.unload_time} onChange={(v) => setLine(i, { unload_time: v })} /> : l.unload_time}</Td>
                    <Td>{editable ? <TextInput size="xsmall" className="w-48" type="datetime-local" aria-label={`Despatch by for line ${i + 1}`} value={localInput(l.removal_at)} onChange={(v) => setLine(i, { removal_at: v || null })} /> : dateTime(l.removal_at)}</Td>
                    <Td>{editable ? <TextInput size="xsmall" className="w-28" aria-label={`Dock for line ${i + 1}`} value={l.unload_location} onChange={(v) => setLine(i, { unload_location: v })} /> : l.unload_location}</Td>
                    <Td align="right" className="tabular-nums">{qty(l.packed_qty ?? 0)}</Td>
                    <Td align="right" className="tabular-nums">{qty(l.invoiced_qty ?? 0)}</Td>
                    {editable && <Td>{!packed && <IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} />}</Td>}
                  </Tr>
                )
              })}
            </tbody>
            <tfoot><tr>
              <Tf colSpan={3} align="right" className="font-normal text-text-sub-600">Total</Tf>
              <Tf align="right" className="tabular-nums">{qty(form.lines.reduce((s, l) => s + Number(l.qty || 0), 0))}</Tf>
              <Tf colSpan={editable ? 7 : 6} />
            </tr></tfoot>
          </Table>
          {editable && <Button size="xsmall" tone="soft" icon={RiAddLine} className="mt-3" onClick={() => set({ lines: [...form.lines, blankDi()] })}>Add line</Button>}
        </Card>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- monthly schedule (S5033)

const MONTH_OPTIONS = MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))

const SCHEDULE_COLUMNS: GridColumn<MonthlySchedule>[] = [
  { key: 'party', label: 'Customer', width: 280, fixed: true, filter: 'text', text: (r) => `${r.party_name} ${r.party_code}`,
    cell: (r) => <span title={r.party_name} className="font-medium text-text-strong-950">{r.party_name} <span className="font-normal text-text-sub-600">{r.party_code}</span><UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'month', label: 'Month', width: 150, filter: false, text: (r) => `${MONTHS[r.month - 1]} ${r.year}`, cell: (r) => `${MONTHS[r.month - 1]} ${r.year}` },
  { key: 'schedule_date', label: 'Schedule date', width: 130, filter: 'date', text: (r) => date(r.schedule_date), cell: (r) => <span className="text-text-sub-600">{date(r.schedule_date)}</span> },
  { key: 'items', label: 'Items', width: 80, align: 'right', filter: 'number', cell: (r) => r.lines.length },
  { key: 'qty', label: 'Total qty', width: 110, align: 'right', filter: false, sortable: false, text: (r) => r.total_qty, cell: (r) => qty(r.total_qty) },
]

export function ScheduleList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const now = new Date()
  const grid = useGrid(SCHEDULE_COLUMNS, { year: String(now.getFullYear()), month: String(now.getMonth() + 1) })
  const { f, page, size } = grid
  const year = f.applied.year
  const month = f.applied.month
  const fetchPage = (p: number, n: number) =>
    api<Page<MonthlySchedule>>(`/despatch/schedules/${qs({ ...grid.params, year, month, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/despatch/schedules', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('despatch.add_monthlyschedule')
    ? [{ label: 'New schedule', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/despatch/schedules/new') }] : []
  return (
    <div>
      <PageHeader title="Monthly schedules" code="S5033" icon={RiCalendarScheduleLine}
        description="Each customer's schedule for the month, item by item and day by day, with the next two months as tentative." />
      <DataGrid listKey="despatch-schedules" title="Monthly schedules" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/despatch/schedules/${r.id}`)} actions={actions} noun="schedules"
        onRefresh={() => void list.refetch()}
        summary={<b className="font-medium text-text-strong-950">{month ? MONTHS[Number(month) - 1] : 'Every month'} {year || 'of every year'}</b>}
        empty="No schedules match. Pick another month or clear a filter."
        toolbar={<>
          <Select aria-label="Month" className="w-40" value={f.draft.month} placeholder="Every month" onChange={(v) => f.apply({ month: v })} options={MONTH_OPTIONS} />
          <TextInput aria-label="Year" type="number" className="w-28" value={f.draft.year} onChange={f.set('year')} />
        </>} />
    </div>
  )
}

const blankSch = (): ScheduleLine => ({ item: null, days: {}, tentative_1: '0', tentative_2: '0', remarks: '' })

export function ScheduleEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const now = new Date()
  const [form, setForm] = useState<{ party?: number; year: number; month: number; schedule_date: string; remarks: string; lines: ScheduleLine[] }>(
    { year: now.getFullYear(), month: now.getMonth() + 1, schedule_date: today(), remarks: '', lines: [] })
  const [notice, setNotice] = useState('')
  const [showAll, setShowAll] = useState(false)
  const sch = useQuery({ queryKey: ['/despatch/schedules', id], queryFn: () => api<MonthlySchedule>(`/despatch/schedules/${id}/`), enabled: !isNew })
  useEffect(() => { if (sch.data) { const { lines, ...rest } = sch.data; setForm({ ...rest, lines }) } }, [sch.data])
  const editable = isNew ? can('despatch.add_monthlyschedule') : can('despatch.change_monthlyschedule')
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<ScheduleLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const setDay = (i: number, day: number, v: string) => {
    const days = { ...form.lines[i].days }
    if (v && Number(v)) days[String(day)] = v
    else delete days[String(day)]
    setLine(i, { days })
  }
  const nDays = daysIn(form.year, form.month)
  const used = new Set(form.lines.flatMap((l) => Object.keys(l.days).map(Number)))
  const selectedDay = Number(form.schedule_date.slice(0, 7) === `${form.year}-${String(form.month).padStart(2, '0')}` ? form.schedule_date.slice(8, 10) : 1)
  const visible = Array.from({ length: nDays }, (_, k) => k + 1).filter((d) => showAll || used.has(d) || d === selectedDay)

  const copy = useMutation({
    mutationFn: () => api<{ item: number; item_code: string; item_name: string; uom: string }[]>(`/despatch/schedules/copy-items/${qs({ party: form.party })}`),
    onSuccess: (items) => {
      const have = new Set(form.lines.map((l) => l.item))
      set({ lines: [...form.lines.filter((l) => l.item), ...items.filter((i) => !have.has(i.item)).map((i) => ({ ...blankSch(), ...i }))] })
    },
  })
  const body = () => ({ ...form, lines: form.lines.filter((l) => l.item).map((l) => ({ id: l.id, item: l.item, days: l.days, tentative_1: l.tentative_1 || '0', tentative_2: l.tentative_2 || '0', remarks: l.remarks })) })
  const save = useMutation({
    mutationFn: () => (isNew
      ? api<MonthlySchedule>('/despatch/schedules/', { method: 'POST', json: body() })
      : api<MonthlySchedule>(`/despatch/schedules/${id}/`, { method: 'PUT', json: body() })),
    onSuccess: (saved) => {
      queryClient.setQueryData(['/despatch/schedules', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/despatch/schedules'] })
      setNotice('Schedule saved. Rows with no quantity were left out.')
      if (isNew) navigate(`/despatch/schedules/${saved.id}`, { replace: true })
    },
  })
  if (!isNew && sch.isLoading) return <Loading />
  const err = save.error

  return (
    <div>
      <PageHeader title={isNew ? 'New monthly schedule' : `Schedule · ${sch.data?.party_name} · ${MONTHS[form.month - 1]} ${form.year}`} code="S5033" icon={RiCalendarScheduleLine}
        description="Quantity per day for each item. Day columns with quantities are shown; tick “Show all days” to fill any day.">
        <ButtonLink icon={RiArrowLeftLine} to="/despatch/schedules">List</ButtonLink>
        {editable && <Button icon={RiFileCopyLine} disabled={!form.party || copy.isPending} onClick={() => copy.mutate()}>Load items</Button>}
        {editable && <Button tone="primary" icon={RiSaveLine} disabled={save.isPending} onClick={() => { setNotice(''); save.mutate() }}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
      </PageHeader>
      <ErrorBanner error={err ?? copy.error} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      <div className="flex flex-col gap-6">
        <Card title="Customer & month" icon={RiUser3Line}>
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Customer" error={fieldError(err, 'party')} wide>
              <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} disabled={!isNew} display={(x) => `${x.code} - ${x.name}`} onChange={(pid) => set({ party: pid ?? undefined })} aria-label="Customer" />
            </Field>
            <Field label="Month"><Select value={form.month} disabled={!isNew} onChange={(v) => set({ month: Number(v) })} options={MONTHS.map((m, i) => ({ value: i + 1, label: m }))} /></Field>
            <Field label="Year"><TextInput type="number" value={String(form.year)} disabled={!isNew} onChange={(v) => set({ year: Number(v) || form.year })} /></Field>
            <Field label="Schedule date" hint="Date the customer sent or revised it"><TextInput type="date" value={form.schedule_date} onChange={(v) => set({ schedule_date: v })} /></Field>
            <Field label="Remarks"><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
        </Card>
        <Card title="Items" icon={RiCalendarScheduleLine} bodyClassName="p-3"
          actions={<label className="flex items-center gap-2 text-paragraph-sm text-text-sub-600"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />Show all days</label>}>
          {fieldError(err, 'lines') && <p className="mb-3 px-2 text-paragraph-xs text-error-base">{fieldError(err, 'lines')}</p>}
          <Table dense>
            <thead><tr>
              <Th className="min-w-[220px]">Item</Th>
              {visible.map((d) => <Th key={d} align="right" className="min-w-[64px]">{d}</Th>)}
              <Th align="right">Month total</Th><Th align="right">{MONTHS[form.month % 12].slice(0, 3)} (tent.)</Th><Th align="right">{MONTHS[(form.month + 1) % 12].slice(0, 3)} (tent.)</Th>{editable && <Th />}
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => (
                <Tr key={l.id ?? `n${i}`}>
                  <Td>{editable && !l.id ? (
                    <Lookup<Item> endpoint="/masters/items/" size="xsmall" value={l.item} display={(r) => `${r.code} - ${r.name}`} aria-label={`Item for row ${i + 1}`}
                      onChange={(iid, rec) => setLine(i, { item: iid, item_code: rec?.code, item_name: rec?.name })} />
                  ) : <span><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></span>}</Td>
                  {visible.map((d) => (
                    <Td key={d} align="right">{editable
                      ? <TextInput size="xsmall" align="right" className="w-16" type="number" step="any" aria-label={`${l.item_code ?? 'Item'} day ${d}`} value={l.days[String(d)] ?? ''} onChange={(v) => setDay(i, d, v)} />
                      : l.days[String(d)] ? qty(l.days[String(d)]) : ''}</Td>
                  ))}
                  <Td align="right" strong className="tabular-nums">{qty(sumDays(l.days))}</Td>
                  <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-20" type="number" step="any" aria-label="Tentative next month" value={l.tentative_1} onChange={(v) => setLine(i, { tentative_1: v })} /> : qty(l.tentative_1)}</Td>
                  <Td align="right">{editable ? <TextInput size="xsmall" align="right" className="w-20" type="number" step="any" aria-label="Tentative month after" value={l.tentative_2} onChange={(v) => setLine(i, { tentative_2: v })} /> : qty(l.tentative_2)}</Td>
                  {editable && <Td><IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove row ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} /></Td>}
                </Tr>
              ))}
              {form.lines.length === 0 && <EmptyRow colSpan={visible.length + 5} icon={RiCalendarScheduleLine}>Pick the customer and click “Load items” (last schedule + open orders), or add rows.</EmptyRow>}
            </tbody>
            {form.lines.length > 0 && (
              <tfoot><tr>
                <Tf align="right" className="font-normal text-text-sub-600">Day total</Tf>
                {visible.map((d) => <Tf key={d} align="right" className="tabular-nums">{qty(form.lines.reduce((s, l) => s + Number(l.days[String(d)] || 0), 0)) || ''}</Tf>)}
                <Tf align="right" className="tabular-nums">{qty(form.lines.reduce((s, l) => s + sumDays(l.days), 0))}</Tf>
                <Tf colSpan={editable ? 3 : 2} />
              </tr></tfoot>
            )}
          </Table>
          {editable && <Button size="xsmall" tone="soft" icon={RiAddLine} className="mt-3" onClick={() => set({ lines: [...form.lines, blankSch()] })}>Add row</Button>}
        </Card>
      </div>
    </div>
  )
}
