import { RiAddLine, RiArrowLeftLine, RiCheckLine, RiCloseCircleLine, RiDeleteBinLine, RiFileList3Line, RiLogoutBoxRLine, RiSaveLine, RiTimeLine } from '@remixicon/react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, qs, type Page } from '../../api/client'
import type { Department, Item, Location, NumberSeries, Party } from '../../api/types'
import { useSession } from '../../auth/session'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { Lookup } from '../../components/Lookup'
import { ShareMenu } from '../../components/ShareMenu'
import {
  Button, ButtonLink, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, HintText, IconButton, Loading, Notice, PageHeader,
  ReasonDialog, StatusBadge, Table, Td, TextInput, Tf, Th, Tr,
} from '../../components/ui'
import { UnitTag } from '../../components/UnitTag'
import { date, money, qty, today } from '../../format'
import { defaultSeriesId } from '../../series'
import { TotalsList } from '../purchase/common'
import { asForm } from './returnableForm'

/** Returnable issue / RGP out (CMC series A0): goods sent to a supplier to be worked on and brought back. */

const STATUS = [{ value: 'D', label: 'Draft' }, { value: 'P', label: 'Posted' }, { value: 'X', label: 'Cancelled' }]

interface RgLine {
  id?: number; item: number | null; item_code?: string; item_name?: string; uom?: string; location: number | null; location_code?: string
  indent_line: number | null; indent_number?: string; qty: string; rate: string; value: string; hsn_code?: string; gst_rate: string | null
  cgst_amount?: string; sgst_amount?: string; igst_amount?: string; returned_qty?: string; remarks: string
}
interface Rg {
  id: number; series: number | null; number: string; date: string; party: number | null; party_code: string; party_name: string
  department: number | null; department_name: string; out_location: number | null; out_location_code: string; vehicle_no: string
  expected_return_date: string | null; purpose: string; remarks: string; taxable_value: string; cgst_amount: string; sgst_amount: string
  igst_amount: string; grand_total: string; status: string; status_display: string; cancel_reason: string; total_qty: string
  return_status: string; lines: RgLine[]
}
interface PendingRequisitionLine {
  indent_line: number; indent: number; number: string; date: string; department: number; department_name: string; location: number | null
  item: number; item_code: string; item_name: string; uom: string; qty: string; balance_qty: string; rate: string; purpose: string
}
interface PendingReturn {
  issue_line: number; issue: number; number: string; date: string; party_code: string; party_name: string; item_code: string; item_name: string
  uom: string; qty: string; returned_qty: string; balance_qty: string; balance_value: string; purpose: string; expected_return_date: string | null
  days_out: number; overdue: boolean
}

const BASE = '/inventory/returnable-issues'
const PATH = '/gate/returnable-issues'

const COLUMNS: GridColumn<Rg>[] = [
  { key: 'number', label: 'Number', width: 140, fixed: true, filter: 'text',
    text: (r) => r.number, cell: (r) => <span className="font-medium text-text-strong-950">{r.number}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (r) => date(r.date), cell: (r) => <span className="text-text-sub-600">{date(r.date)}</span> },
  { key: 'party', label: 'Sent to', width: 240, filter: 'text', text: (r) => r.party_name,
    cell: (r) => <span title={r.party_name}>{r.party_name} <span className="text-paragraph-xs text-text-sub-600">{r.party_code}</span></span> },
  { key: 'purpose', label: 'Purpose', width: 170, filter: 'text', text: (r) => r.purpose, cell: (r) => r.purpose },
  { key: 'qty', label: 'Quantity', width: 110, align: 'right', filter: 'number', text: (r) => r.total_qty, cell: (r) => qty(r.total_qty) },
  { key: 'value', label: 'Value with GST', width: 140, align: 'right', filter: 'number', text: (r) => r.grand_total, cell: (r) => money(r.grand_total) },
  { key: 'expected', label: 'Expected back', width: 120, filter: 'date', text: (r) => date(r.expected_return_date), cell: (r) => date(r.expected_return_date) },
  { key: 'status', label: 'Status', width: 170, filter: { options: STATUS }, text: (r) => `${r.status_display}${r.return_status ? ` · ${r.return_status}` : ''}`,
    cell: (r) => <span className="inline-flex items-center gap-1.5"><StatusBadge status={r.status} label={r.status_display.toLowerCase()} />
      {r.return_status && <span className="text-paragraph-xs text-text-sub-600">{r.return_status.toLowerCase()}</span>}</span> },
]

export function ReturnableIssueList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(COLUMNS, {})
  const { page, size } = grid
  const fetchPage = (p: number, n: number) => api<Page<Rg>>(`${BASE}/${qs({ ...grid.params, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({ queryKey: [BASE, grid.params, page, size], queryFn: () => fetchPage(page, size), placeholderData: keepPreviousData })
  const actions: GridAction[] = [
    { label: 'Pending returns', icon: RiTimeLine, onClick: () => navigate('/gate/pending-returns') },
    ...(can('inventory.add_returnableissue') ? [{ label: 'New returnable issue', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate(`${PATH}/new`) }] : []),
  ]
  return (
    <div>
      <PageHeader title="Returnable issue (RGP out)" code="A0" icon={RiLogoutBoxRLine}
        description="Goods sent to a supplier to be worked on and brought back (sandblasting, repair). The delivery challan goes with them; a returnable material receipt brings them back." />
      <DataGrid listKey="returnable-issues" title="Returnable issues" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`${PATH}/${r.id}`)} actions={actions} noun="issues"
        onRefresh={() => void list.refetch()} empty="No returnable issues match. Clear a filter." />
    </div>
  )
}

const blankLine = (): RgLine => ({ item: null, location: null, indent_line: null, qty: '', rate: '0', value: '', gst_rate: null, remarks: '' })

export function ReturnableIssueEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const [params] = useSearchParams()
  const fromIndent = Number(params.get('indent')) || null
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const series = useQuery({ queryKey: ['/number-series', 'RG'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=RG&is_active=true') })
  const [form, setForm] = useState<Partial<Rg>>({ date: today(), party: null, department: null, vehicle_no: '', expected_return_date: null, purpose: '', remarks: '', lines: [] })
  const [cancelling, setCancelling] = useState(false)
  const [fileError, setFileError] = useState<unknown>(null)
  const doc = useQuery({ queryKey: [BASE, id], queryFn: () => api<Rg>(`${BASE}/${id}/`), enabled: !isNew })
  useEffect(() => { if (doc.data) setForm(asForm(doc.data)) }, [doc.data])
  const status = isNew ? 'D' : doc.data?.status ?? 'D'
  const editable = status === 'D' && can(isNew ? 'inventory.add_returnableissue' : 'inventory.change_returnableissue')
  const requisitions = useQuery({ queryKey: [BASE, 'pending-requisitions'], queryFn: () => api<PendingRequisitionLine[]>(`${BASE}/pending-requisitions/`), enabled: editable })

  const lines = form.lines ?? []
  const set = (patch: Partial<Rg>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<RgLine>) => set({ lines: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  // Opened from an approved requisition ("Make returnable issue"): take all its open lines.
  useEffect(() => {
    if (!isNew || !fromIndent || !requisitions.data || lines.length) return
    const mine = requisitions.data.filter((r) => r.indent === fromIndent)
    if (mine.length) set({ department: mine[0].department, purpose: mine[0].purpose, lines: mine.map(pickLine) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requisitions.data])

  function pickLine(r: PendingRequisitionLine): RgLine {
    return { item: r.item, item_code: r.item_code, item_name: r.item_name, uom: r.uom, location: r.location, indent_line: r.indent_line,
      indent_number: r.number, qty: r.balance_qty, rate: r.rate, value: '', gst_rate: null, remarks: r.purpose }
  }

  const done = (d: Rg) => { void queryClient.invalidateQueries({ queryKey: [BASE] }); queryClient.setQueryData([BASE, String(d.id)], d); setForm(asForm(d)) }
  const body = () => ({
    series: form.series ?? defaultSeriesId(series.data, form.date) ?? null, date: form.date, party: form.party, department: form.department ?? null,
    vehicle_no: form.vehicle_no, expected_return_date: form.expected_return_date || null, purpose: form.purpose, remarks: form.remarks,
    lines: lines.filter((l) => l.item).map((l) => ({
      item: l.item, location: l.location, indent_line: l.indent_line, qty: l.qty || '0', rate: l.rate || '0', value: l.value || '0',
      gst_rate: l.gst_rate === '' ? null : l.gst_rate, remarks: l.remarks,
    })),
  })
  const save = useMutation({
    mutationFn: () => api<Rg>(isNew ? `${BASE}/` : `${BASE}/${id}/`, { method: isNew ? 'POST' : 'PATCH', json: body() }),
    onSuccess: (d) => { done(d); if (isNew) navigate(`${PATH}/${d.id}`, { replace: true }) },
  })
  const act = useMutation({
    mutationFn: ({ action, json }: { action: string; json?: unknown }) => api<Rg>(`${BASE}/${id}/${action}/`, { method: 'POST', json: json ?? {} }),
    onSuccess: (d) => { done(d); setCancelling(false); void queryClient.invalidateQueries({ queryKey: ['/purchase/indents'] }) },
  })
  const remove = useMutation({ mutationFn: () => api(`${BASE}/${id}/`, { method: 'DELETE' }), onSuccess: () => { void queryClient.invalidateQueries({ queryKey: [BASE] }); navigate(PATH) } })

  if (!isNew && doc.isLoading) return <Loading />
  const error = save.error ?? act.error ?? remove.error ?? doc.error ?? fileError
  const err = (name: string) => fieldError(save.error, name)
  const usedReq = new Set(lines.map((l) => l.indent_line))
  const openReq = (requisitions.data ?? []).filter((r) => !usedReq.has(r.indent_line))
  const lineValue = (l: RgLine) => Number(l.value || 0) || Number(l.qty || 0) * Number(l.rate || 0)
  const draftTotal = lines.reduce((s, l) => s + lineValue(l), 0)
  const inter = Number(form.igst_amount || 0) > 0

  return (
    <div>
      <PageHeader title={isNew ? 'New returnable issue' : `Returnable issue ${form.number ?? ''}`} code="A0" icon={RiLogoutBoxRLine}
        badge={!isNew && <StatusBadge status={status} label={(form.status_display ?? '').toLowerCase()} />}>
        <ButtonLink icon={RiArrowLeftLine} to={PATH}>Back</ButtonLink>
        {!isNew && <ShareMenu pdf={`${BASE}/${id}/pdf/`} fileName={`Delivery challan ${form.number || id}`} onError={setFileError} label="Print challan" />}
        {editable && <Button icon={RiSaveLine} tone={isNew ? 'primary' : 'neutral'} disabled={save.isPending} onClick={() => save.mutate()}>Save</Button>}
        {!isNew && status === 'D' && can('inventory.post_returnableissue') && (
          <Button tone="primary" icon={RiCheckLine} disabled={act.isPending || save.isPending}
            onClick={async () => { if (editable) await save.mutateAsync(); act.mutate({ action: 'post' }) }}>Post (send out)</Button>
        )}
        {!isNew && status === 'D' && can('inventory.delete_returnableissue') && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => confirm('Delete this draft?') && remove.mutate()}>Delete</Button>}
        {status === 'P' && can('inventory.cancel_returnableissue') && <Button tone="danger" icon={RiCloseCircleLine} onClick={() => setCancelling(true)}>Cancel</Button>}
      </PageHeader>
      <ErrorBanner error={error} />
      {status === 'X' && <Notice tone="error" className="mb-4">Cancelled: {form.cancel_reason}. The goods were put back in the store.</Notice>}
      {status === 'P' && <Notice tone="success" className="mb-4">Posted: the goods moved from the store to {form.out_location_code} (sent out) and stay counted as ours. {form.return_status && `Return: ${form.return_status.toLowerCase()}.`}{' '}
        Bring them back with a <Link to="/purchase/receipts/new">material receipt</Link> of type "Returnable".</Notice>}
      <Card title="Returnable issue">
        <FormGrid as="fieldset" disabled={!editable}>
          <Field label="Date" required error={err('date')}><TextInput type="date" value={form.date ?? ''} onChange={(v) => set({ date: v })} /></Field>
          <Field label="Sent to (supplier)" required wide error={err('party')}>
            <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => set({ party: pid })} disabled={!editable} />
          </Field>
          <Field label="Department" error={err('department')}>
            <Lookup<Department> endpoint="/masters/departments/" value={form.department ?? null} display={(x) => `${x.code} - ${x.name}`} onChange={(v) => set({ department: v })} disabled={!editable} />
          </Field>
          <Field label="Purpose" hint="e.g. for sandblasting, for repairing" error={err('purpose')}><TextInput value={form.purpose ?? ''} onChange={(v) => set({ purpose: v })} maxLength={200} /></Field>
          <Field label="Expected back by" error={err('expected_return_date')}><TextInput type="date" value={form.expected_return_date ?? ''} onChange={(v) => set({ expected_return_date: v || null })} /></Field>
          <Field label="Vehicle no."><TextInput value={form.vehicle_no ?? ''} onChange={(v) => set({ vehicle_no: v.toUpperCase() })} maxLength={15} /></Field>
          <Field label="Remarks" wide><TextInput value={form.remarks ?? ''} onChange={(v) => set({ remarks: v })} maxLength={300} /></Field>
        </FormGrid>
      </Card>

      {editable && openReq.length > 0 && (
        <Card title="Approved issue requisitions" icon={RiFileList3Line} className="mt-4" description="Click Add to send a requisition line out on this issue." bodyClassName="p-3">
          <Table dense>
            <thead><tr><Th>Requisition</Th><Th>Date</Th><Th>Department</Th><Th>Item</Th><Th align="right">Asked</Th><Th align="right">To issue</Th><Th>Purpose</Th><Th /></tr></thead>
            <tbody>
              {openReq.map((r) => (
                <Tr key={r.indent_line}>
                  <Td strong><Link to={`/purchase/indents/${r.indent}`}>{r.number}</Link></Td><Td>{date(r.date)}</Td><Td muted>{r.department_name}</Td>
                  <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                  <Td align="right">{qty(r.qty)}</Td><Td align="right" strong>{qty(r.balance_qty)} {r.uom}</Td><Td muted>{r.purpose}</Td>
                  <Td><Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => set({ lines: [...lines.filter((l) => l.item), pickLine(r)], department: form.department ?? r.department })}>Add</Button></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      <Card title="Items" className="mt-4" flush actions={editable && <Button icon={RiAddLine} onClick={() => set({ lines: [...lines, blankLine()] })}>Add item</Button>}>
        <div className="p-2">
          {err('lines') && <Notice tone="error" className="m-2">{err('lines')}</Notice>}
          <Table dense>
            <thead><tr>
              <Th>Item</Th><Th>From store</Th><Th align="right">Quantity</Th><Th align="right">Rate</Th><Th align="right" title="Typed value; quantity x rate when left empty">Value</Th>
              <Th align="right" title="Leave empty for the item's HSN rate">GST %</Th>
              {!editable && (inter ? <Th align="right">IGST</Th> : <><Th align="right">CGST</Th><Th align="right">SGST</Th></>)}
              {status === 'P' && <Th align="right">Back</Th>}<Th>Remarks</Th><Th />
            </tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.id ?? i}>
                  <Td className="min-w-64">
                    <Lookup<Item> endpoint="/masters/items/" value={l.item} display={(it) => `${it.code} - ${it.name}`} onChange={(v) => setLine(i, { item: v, indent_line: null, indent_number: '', gst_rate: null })} disabled={!editable || !!l.indent_line} aria-label="Item" />
                    {l.indent_number && <div className="mt-0.5 text-paragraph-xs text-text-sub-600">Requisition {l.indent_number}</div>}
                  </Td>
                  <Td className="min-w-36"><Lookup<Location> endpoint="/masters/locations/" value={l.location} display={(x) => `${x.code} - ${x.name}`} onChange={(v) => setLine(i, { location: v })} disabled={!editable} aria-label="Store" /></Td>
                  <Td align="right"><TextInput className="w-24" align="right" inputMode="decimal" value={l.qty} onChange={(v) => setLine(i, { qty: v })} disabled={!editable} aria-label="Quantity" suffix={l.uom} /></Td>
                  <Td align="right"><TextInput className="w-24" align="right" inputMode="decimal" value={l.rate} onChange={(v) => setLine(i, { rate: v })} disabled={!editable} aria-label="Rate" /></Td>
                  <Td align="right"><TextInput className="w-28" align="right" inputMode="decimal" value={editable ? l.value === '0.00' ? '' : l.value : money(l.value)} placeholder={money(lineValue(l))}
                    onChange={(v) => setLine(i, { value: v })} disabled={!editable} aria-label="Value" /></Td>
                  <Td align="right"><TextInput className="w-16" align="right" inputMode="decimal" value={l.gst_rate ?? ''} onChange={(v) => setLine(i, { gst_rate: v })} disabled={!editable} aria-label="GST rate" /></Td>
                  {!editable && (inter ? <Td align="right">{money(l.igst_amount)}</Td> : <><Td align="right">{money(l.cgst_amount)}</Td><Td align="right">{money(l.sgst_amount)}</Td></>)}
                  {status === 'P' && <Td align="right" className="tabular-nums">{qty(l.returned_qty)}</Td>}
                  <Td><TextInput value={l.remarks} onChange={(v) => setLine(i, { remarks: v })} disabled={!editable} aria-label="Remarks" maxLength={200} /></Td>
                  <Td>{editable && <IconButton icon={RiDeleteBinLine} label="Remove line" onClick={() => set({ lines: lines.filter((_, j) => j !== i) })} />}</Td>
                </tr>
              ))}
              {lines.length === 0 && <EmptyRow colSpan={10} icon={RiLogoutBoxRLine}>Add an item, or a line of an approved issue requisition above.</EmptyRow>}
            </tbody>
            {editable && lines.length > 0 && <tfoot><tr><Tf colSpan={4} align="right" className="font-normal text-text-sub-600">Value (GST is worked out on saving)</Tf><Tf align="right">{money(draftTotal)}</Tf><Tf colSpan={3} /></tr></tfoot>}
          </Table>
        </div>
      </Card>
      {!isNew && (
        <Card title="Totals" className="mt-4">
          <TotalsList rows={[
            ['Value', form.taxable_value],
            ...(inter ? [['IGST', form.igst_amount] as [string, string | undefined]] : [['CGST', form.cgst_amount] as [string, string | undefined], ['SGST', form.sgst_amount] as [string, string | undefined]]),
            ['Total with GST', form.grand_total, true],
          ]} />
        </Card>
      )}
      <HintText className="mt-3">GST on each line = value x rate, rounded to paise (CGST + SGST for a supplier in our state, IGST otherwise); the challan shows it for valuation, nothing is charged.</HintText>
      {cancelling && <ReasonDialog title={`Cancel returnable issue ${form.number}`} busy={act.isPending} onClose={() => setCancelling(false)}
        onSubmit={(reason) => act.mutate({ action: 'cancel', json: { reason } })} />}
    </div>
  )
}

/** Goods out on returnable issues and not yet back (CMC pending RGP). */
export function PendingReturns() {
  const [overdue, setOverdue] = useState(false)
  const list = useQuery({
    queryKey: [BASE, 'pending-returns', overdue],
    queryFn: () => api<PendingReturn[]>(`${BASE}/pending-returns/${qs({ overdue: overdue ? '1' : undefined })}`, { allUnits: true }),
  })
  const rows = list.data ?? []
  const total = rows.reduce((s, r) => s + Number(r.balance_value || 0), 0)
  return (
    <div>
      <PageHeader title="Pending returnable goods" code="A0P" icon={RiTimeLine}
        description="What is out with suppliers on returnable issues and has not come back yet, oldest first." >
        <ButtonLink icon={RiArrowLeftLine} to={PATH}>Returnable issues</ButtonLink>
      </PageHeader>
      <ErrorBanner error={list.error} />
      <Card flush actions={<Checkbox label="Only past the expected date" checked={overdue} onChange={setOverdue} />}>
        <div className="p-2">
          <Table dense>
            <thead><tr><Th>Issue</Th><Th>Date</Th><Th>Sent to</Th><Th>Item</Th><Th align="right">Sent</Th><Th align="right">Back</Th><Th align="right">Still out</Th>
              <Th align="right">Value</Th><Th>Purpose</Th><Th>Expected back</Th><Th align="right">Days out</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.issue_line}>
                  <Td strong><Link to={`${PATH}/${r.issue}`}>{r.number}</Link><UnitTag row={r} className="ml-1.5" /></Td><Td>{date(r.date)}</Td>
                  <Td>{r.party_name} <span className="text-paragraph-xs text-text-sub-600">{r.party_code}</span></Td>
                  <Td><span className="font-medium">{r.item_code}</span> <span className="text-text-sub-600">{r.item_name}</span></Td>
                  <Td align="right">{qty(r.qty)}</Td><Td align="right">{qty(r.returned_qty)}</Td><Td align="right" strong>{qty(r.balance_qty)} {r.uom}</Td>
                  <Td align="right">{money(r.balance_value)}</Td><Td muted>{r.purpose}</Td>
                  <Td>{r.expected_return_date ? <span className={r.overdue ? 'font-medium text-error-base' : ''}>{date(r.expected_return_date)}</span> : ''}</Td>
                  <Td align="right" className="tabular-nums">{r.days_out}</Td>
                </Tr>
              ))}
              {!list.isLoading && rows.length === 0 && <EmptyRow colSpan={11} icon={RiTimeLine}>Nothing is out on a returnable issue.</EmptyRow>}
            </tbody>
            {rows.length > 0 && <tfoot><tr><Tf colSpan={7} align="right" className="font-normal text-text-sub-600">Value still out</Tf><Tf align="right">{money(total)}</Tf><Tf colSpan={3} /></tr></tfoot>}
          </Table>
        </div>
      </Card>
    </div>
  )
}

