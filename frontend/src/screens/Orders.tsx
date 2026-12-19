import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine, RiArrowLeftLine, RiCheckDoubleLine, RiDeleteBinLine, RiEditLine, RiFileList3Line, RiHistoryLine,
  RiLockLine, RiLockUnlockLine, RiSaveLine, RiShoppingCart2Line, RiSearchLine,
} from '@remixicon/react'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { CustomerOrder, Item, NumberSeries, OrderLine, OrderRevision, Party } from '../api/types'
import { useSession } from '../auth/session'
import { CardList, Cards, ListCard, useLoadMore } from '../components/CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../components/DataGrid'
import { YES_NO } from '../components/MasterScreen'
import { Lookup } from '../components/Lookup'
import { AddLineButton, Sheet, SheetTotal, useLineSheet } from '../components/Sheet'
import { UnitTag } from '../components/UnitTag'
import { useIsPhone } from '../platform/screen'
import {
  Button, ButtonLink, Card, ErrorBanner, Field, fieldError, FormGrid, IconButton, Loading, Modal, Notice, PageHeader, Select,
  StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useDebounced,
} from '../components/ui'
import { date, money, qty, today } from '../format'
import { SeriesSelect, useDocSeries } from '../series'

const ORDER_STATUSES = [{ value: 'O', label: 'Open' }, { value: 'C', label: 'Closed' }, { value: 'X', label: 'Cancelled' }]

// The order list's columns; the server knows the same keys (CustomerOrderViewSet.grid_columns).
const ORDER_COLUMNS: GridColumn<CustomerOrder>[] = [
  { key: 'number', label: 'Order', width: 140, fixed: true, filter: 'text', text: (o) => o.number,
    cell: (o) => <span className="font-medium">{o.number}<UnitTag row={o} className="ml-1.5" /></span> },
  { key: 'date', label: 'Date', width: 110, filter: 'date', text: (o) => date(o.date), cell: (o) => <span className="text-text-sub-600">{date(o.date)}</span> },
  { key: 'party', label: 'Customer', width: 240, filter: 'text', text: (o) => o.party_name, cell: (o) => <span title={o.party_name}>{o.party_name}</span> },
  { key: 'po', label: 'Customer PO', width: 200, filter: 'text', text: (o) => o.customer_po_no,
    cell: (o) => <>{o.customer_po_no} {o.customer_po_date && <span className="text-text-sub-600">{date(o.customer_po_date)}</span>}</> },
  { key: 'job_work', label: 'Job work', width: 100, filter: YES_NO, text: (o) => (o.is_job_work ? 'Yes' : ''), cell: (o) => (o.is_job_work ? 'Yes' : '') },
  { key: 'lines', label: 'Lines', width: 80, align: 'right', filter: 'number', cell: (o) => o.lines.length },
  { key: 'status', label: 'Status', width: 120, filter: { options: ORDER_STATUSES }, text: (o) => o.status_display, cell: (o) => <StatusBadge status={o.status} label={o.status_display} /> },
  { key: 'approval', label: 'Authorised', width: 130, filter: { options: [{ value: 'P', label: 'Waiting' }, { value: 'A', label: 'Authorised' }] },
    text: (o) => (o.approval_status === 'P' ? 'Waiting' : 'Authorised'),
    cell: (o) => (o.approval_status === 'P' ? <StatusBadge status="PENDING" label="Waiting" /> : <span className="text-text-sub-600">Authorised</span>) },
]

export function OrderList() {
  return useIsPhone() ? <OrderListPhone /> : <OrderListGrid />
}

function OrderListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const grid = useGrid(ORDER_COLUMNS, { status: 'O' })
  const { f, page, size } = grid
  const { status } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<CustomerOrder>>(`/sales/orders/${qs({ ...grid.params, status, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/sales/orders', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = can('sales.add_customerorder')
    ? [{ label: 'New order', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/sales/orders/new') }]
    : []
  return (
    <div>
      <PageHeader title="Customer orders" code="S5001" icon={RiShoppingCart2Line} description="Open, closed and cancelled customer orders." />
      <DataGrid listKey="sales-orders" title="Customer orders" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(o) => o.id} onOpen={(o) => navigate(`/sales/orders/${o.id}`)} actions={actions} noun="orders" onRefresh={() => void list.refetch()}
        empty="No orders match. Clear a filter."
        summary={<>{status ? <b className="font-medium text-text-strong-950">{ORDER_STATUSES.find((x) => x.value === status)?.label}</b> : 'Every status'}</>}
        toolbar={<Select aria-label="Status" className="w-44" value={f.draft.status} placeholder="All" onChange={(v) => f.apply({ status: v })} options={ORDER_STATUSES} />} />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function OrderListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('O')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<CustomerOrder>('/sales/orders/', { search: debounced, status }, true)
  return (
    <div>
      <PageHeader title="Customer orders" code="S5001" icon={RiShoppingCart2Line} description="Open, closed and cancelled customer orders.">
        {can('sales.add_customerorder') && <ButtonLink tone="primary" icon={RiAddLine} to="/sales/orders/new">New order</ButtonLink>}
      </PageHeader>
      <div className="mb-3 flex flex-col gap-2">
        <TextInput icon={RiSearchLine} className="w-full" placeholder="Order no., party, PO no." aria-label="Search" value={search} onChange={setSearch} />
        <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={setStatus} options={ORDER_STATUSES} />
      </div>
      <CardList list={cards} noun="orders" getKey={(o) => o.id} empty="No orders." onOpen={(o) => navigate(`/sales/orders/${o.id}`)}
        render={(o) => (
          <ListCard title={o.number} right={`${o.lines.length} item${o.lines.length === 1 ? '' : 's'}`} subtitle={o.party_name}
            meta={[date(o.date), o.customer_po_no && `PO ${o.customer_po_no}`].filter(Boolean).join(' · ')}
            status={<StatusBadge status={o.status} label={o.status_display} />} />
        )} />
    </div>
  )
}

const blankLine = (): OrderLine => ({ item: null, qty: '1', rate: '0', discount_pct: '0', delivery_date: null, customer_po_line: '', pack_qty: '0', remarks: '' })

export function OrderEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Partial<CustomerOrder> & { lines: OrderLine[] }>({ date: today(), lines: [blankLine()], customer_po_no: '', is_job_work: false, remarks: '', ship_to: null })
  const [notice, setNotice] = useState('')
  const isPhone = useIsPhone()
  // Amending: the changes are saved as a new revision (CMC REV_NO), the old order kept in the history.
  const [amend, setAmend] = useState<{ date: string; reason: string } | null>(null)
  const [closing, setClosing] = useState<{ line: OrderLine; reason: string } | null>(null)
  const order = useQuery({ queryKey: ['/sales/orders', id], queryFn: () => api<CustomerOrder>(`/sales/orders/${id}/`), enabled: !isNew })
  const series = useQuery({ queryKey: ['/number-series', 'SO'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=SO&is_active=true') })
  const party = useQuery({ queryKey: ['/masters/parties/', 'one', form.party], queryFn: () => api<Party>(`/masters/parties/${form.party}/`), enabled: Boolean(form.party) })

  useEffect(() => { if (order.data) setForm(order.data) }, [order.data])
  const seriesList = useDocSeries(series.data, form.date, form.series, isNew, (id) => setForm((f) => ({ ...f, series: id })))

  const editable = (order.data?.status ?? 'O') === 'O' && (isNew ? can('sales.add_customerorder') : can('sales.change_customerorder'))
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<OrderLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, lines: form.lines.filter((l) => l.item).map(({ id: lid, item, qty, rate, discount_pct, delivery_date, customer_po_line, pack_qty, remarks }) => ({ id: lid, item, qty, rate, discount_pct, delivery_date, customer_po_line: customer_po_line ?? '', pack_qty: pack_qty || '0', remarks: remarks ?? '' })) }
      return isNew ? api<CustomerOrder>('/sales/orders/', { method: 'POST', json: body }) : api<CustomerOrder>(`/sales/orders/${id}/`, { method: 'PUT', json: body })
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ['/sales/orders'] })
      setNotice(`Order ${saved.number} saved.`)
      if (isNew) navigate(`/sales/orders/${saved.id}`, { replace: true })
    },
  })
  const close = useMutation({
    mutationFn: () => api(`/sales/orders/${id}/close/`, { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['/sales/orders'] }),
  })
  const authorise = useMutation({
    mutationFn: () => api<CustomerOrder>(`/sales/orders/${id}/authorise/`, { method: 'POST' }),
    onSuccess: (saved) => {
      setForm(saved)
      void queryClient.invalidateQueries({ queryKey: ['/sales/orders'] })
      setNotice(`Order ${saved.number} authorised.`)
    },
  })
  const amendSave = useMutation({
    mutationFn: (a: { date: string; reason: string }) => {
      const { lines, customer_po_no, customer_po_date, is_job_work, ship_to, remarks, valid_upto } = form
      const body = {
        revision_date: a.date, reason: a.reason, customer_po_no, customer_po_date, is_job_work, ship_to, remarks, valid_upto,
        lines: lines.filter((l) => l.item).map(({ id: lid, item, qty, rate, discount_pct, delivery_date, customer_po_line, pack_qty, remarks }) => ({ id: lid, item, qty, rate, discount_pct, delivery_date, customer_po_line: customer_po_line ?? '', pack_qty: pack_qty || '0', remarks: remarks ?? '' })),
      }
      return api<CustomerOrder>(`/sales/orders/${id}/amend/`, { method: 'POST', json: body })
    },
    onSuccess: (saved) => {
      setAmend(null)
      setForm(saved)
      void queryClient.invalidateQueries({ queryKey: ['/sales/orders'] })
      setNotice(`Order ${saved.number} amended: revision ${saved.revision_no}.`)
    },
  })
  const lineAction = useMutation({
    mutationFn: ({ line, open, reason }: { line: number; open?: boolean; reason?: string }) =>
      api<CustomerOrder>(`/sales/orders/${id}/${open ? 'reopen-line' : 'close-line'}/`, { method: 'POST', json: { line, reason } }),
    onSuccess: (saved) => {
      setClosing(null)
      setForm(saved)
      void queryClient.invalidateQueries({ queryKey: ['/sales/orders'] })
    },
  })
  const canChange = !isNew && order.data?.status !== 'X' && can('sales.change_customerorder')
  const total = form.lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100), 0)
  const err = save.error ?? close.error ?? lineAction.error ?? authorise.error
  const linesError = fieldError(err, 'lines')

  if (!isNew && order.isLoading) return <Loading />
  return (
    <div>
      <PageHeader
        title={isNew ? 'New customer order' : `Order ${order.data?.number}`}
        code="S5001"
        icon={RiShoppingCart2Line}
        badge={!isNew ? (
          <span className="flex items-center gap-1.5">
            <StatusBadge status={order.data?.status ?? 'O'} label={order.data?.status_display} />
            {order.data?.expired && order.data.status === 'O' && <StatusBadge status="PENDING" label={`Expired ${date(order.data.valid_upto)}`} />}
            {order.data?.approval_status === 'P' && <StatusBadge status="PENDING" label="Waiting for authorisation" />}
          </span>
        ) : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/sales/orders">List</ButtonLink>
        {!isNew && order.data?.approval_status === 'P' && order.data.status === 'O' && can('sales.authorise_customerorder') && (
          <Button tone="primary" icon={RiCheckDoubleLine} onClick={() => authorise.mutate()} disabled={authorise.isPending}>Authorise</Button>
        )}
        {!isNew && order.data?.status === 'O' && can('sales.change_customerorder') && <Button icon={RiCheckDoubleLine} onClick={() => close.mutate()}>Close order</Button>}
        {editable && !isNew && <Button icon={RiEditLine} onClick={() => { setNotice(''); setAmend({ date: today(), reason: '' }) }}
          title="Save the changes as a new revision; the order as it is now is kept in the history">Save as amendment</Button>}
        {editable && <Button tone="primary" icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}
          title={isNew ? undefined : 'Correct the order without a new revision'}>Save</Button>}
      </PageHeader>
      <div className="flex flex-col gap-6">
        {(err || notice) && (
          <div>
            <ErrorBanner error={err} />
            {notice && !err && <Notice tone="success" className="mb-0">{notice}</Notice>}
          </div>
        )}
        <Card title="Order details" icon={RiFileList3Line}>
          <FormGrid as="fieldset" disabled={!editable}>
            <Field label="Series" error={fieldError(err, 'series')}>
              <SeriesSelect list={seriesList} value={form.series} disabled={!isNew} onChange={(id) => set({ series: id })} />
            </Field>
            <Field label="Order no."><TextInput readOnly value={form.number ?? '(on saving)'} /></Field>
            <Field label="Date" error={fieldError(err, 'date')}><TextInput type="date" value={form.date} onChange={(v) => set({ date: v })} /></Field>
            <Field label="Customer" error={fieldError(err, 'party')} wide>
              <Lookup<Party> endpoint="/masters/parties/" value={form.party ?? null} display={(p) => `${p.code} - ${p.name}`} onChange={(pid) => set({ party: pid ?? undefined, ship_to: null })} aria-label="Customer" />
            </Field>
            <Field label="Ship to">
              <Select value={form.ship_to ?? ''} placeholder="Same as customer" onChange={(v) => set({ ship_to: v ? Number(v) : null })}
                options={(party.data?.addresses ?? []).map((a) => ({ value: a.id!, label: `${a.name}, ${a.city}` }))} />
            </Field>
            <Field label="Customer PO no."><TextInput value={form.customer_po_no} onChange={(v) => set({ customer_po_no: v })} /></Field>
            <Field label="PO date"><TextInput type="date" value={form.customer_po_date} onChange={(v) => set({ customer_po_date: v || null })} /></Field>
            <Field label="Order type">
              <Select value={form.is_job_work ? 'J' : 'N'} options={[{ value: 'N', label: 'Normal' }, { value: 'J', label: 'Job work' }]}
                onChange={(v) => set({ is_job_work: v === 'J' })} />
            </Field>
            <Field label="Effective from" error={fieldError(err, 'valid_from')} hint={isNew ? 'Empty = the order date' : undefined}>
              <TextInput type="date" value={form.valid_from} onChange={(v) => set({ valid_from: v || null })} />
            </Field>
            <Field label="Valid until" error={fieldError(err, 'valid_upto')} hint={isNew ? 'Empty = the year end' : 'Billing after this date warns but is allowed'}>
              <TextInput type="date" value={form.valid_upto} onChange={(v) => set({ valid_upto: v || null })} />
            </Field>
            {!isNew && <Field label="Revision"><TextInput readOnly value={form.revision_no ? `${form.revision_no} of ${date(form.revision_date)}` : 'Original'} /></Field>}
            <Field label="Remarks" wide><TextInput value={form.remarks} onChange={(v) => set({ remarks: v })} /></Field>
          </FormGrid>
        </Card>
        <Card title="Items" icon={RiShoppingCart2Line} bodyClassName="p-2" description="Quantity 0 = open order (no quantity limit, as in the old system)">
          {linesError && <p className="px-3 pb-2 pt-1 text-paragraph-xs text-error-base">{linesError}</p>}
          {isPhone ? (
            <OrderPhoneLines lines={form.lines} editable={editable} total={total} setLine={setLine}
              removeLine={(i) => setForm((f) => ({ ...f, lines: f.lines.filter((_, j) => j !== i) }))}
              addLine={() => { setForm((f) => ({ ...f, lines: [...f.lines, blankLine()] })); return form.lines.length }} />
          ) : (<>
          <Table dense>
            <thead>
              <tr>
                <Th className="w-8">#</Th><Th className="min-w-[240px]">Item</Th><Th align="right">Qty</Th><Th align="right">Rate</Th><Th align="right">Disc. %</Th>
                <Th>Delivery date</Th><Th title="Line no. on the customer's PO">PO line</Th><Th align="right" title="Quantity per packet for this customer; 0 = item standard">Per packet</Th><Th align="right">Invoiced</Th><Th align="right">Value</Th><Th>Line</Th>{editable && <Th />}
              </tr>
            </thead>
            <tbody>
              {form.lines.map((l, i) => (
                <Tr key={l.id ?? `n${i}`}>
                  <Td muted>{i + 1}</Td>
                  <Td>
                    {editable ? (
                      <Lookup<Item> endpoint="/masters/items/" size="xsmall" value={l.item} display={(r) => `${r.code} - ${r.name}`} aria-label={`Item for line ${i + 1}`}
                        onChange={(iid, rec) => setLine(i, { item: iid, rate: rec?.sale_rate ?? l.rate })} />
                    ) : (
                      <><span className="font-medium">{l.item_code}</span> <span className="text-text-sub-600">{l.item_name}</span></>
                    )}
                    {editable
                      ? <TextInput size="xsmall" className="mt-1" placeholder="Line remarks" aria-label={`Remarks for line ${i + 1}`} maxLength={200} value={l.remarks ?? ''} onChange={(v) => setLine(i, { remarks: v })} />
                      : l.remarks && <div className="text-paragraph-xs text-text-sub-600">{l.remarks}</div>}
                  </Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-24" aria-label="Quantity" type="number" step="any" value={l.qty} onChange={(v) => setLine(i, { qty: v })} /> : Number(l.qty) ? qty(l.qty) : <span className="text-text-sub-600">Open</span>}</Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-28" aria-label="Rate" type="number" step="any" value={l.rate} onChange={(v) => setLine(i, { rate: v })} /> : money(l.rate)}</Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-20" aria-label="Discount" type="number" step="any" value={l.discount_pct} onChange={(v) => setLine(i, { discount_pct: v })} /> : Number(l.discount_pct)}</Td>
                  <Td className="whitespace-nowrap">{editable ? <TextInput size="xsmall" className="w-36" aria-label="Delivery date" type="date" value={l.delivery_date} onChange={(v) => setLine(i, { delivery_date: v || null })} /> : date(l.delivery_date)}</Td>
                  <Td>{editable ? <TextInput size="xsmall" className="w-16" aria-label={`Customer PO line for line ${i + 1}`} maxLength={10} value={l.customer_po_line ?? ''} onChange={(v) => setLine(i, { customer_po_line: v })} /> : l.customer_po_line}</Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-20" aria-label="Quantity per packet" type="number" step="any" value={l.pack_qty} onChange={(v) => setLine(i, { pack_qty: v })} /> : Number(l.pack_qty) ? qty(l.pack_qty) : ''}</Td>
                  <Td align="right" muted className="tabular-nums">{qty(l.invoiced_qty ?? 0)}</Td>
                  <Td align="right" strong className="tabular-nums">{money(Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100))}</Td>
                  <Td className="whitespace-nowrap">
                    {l.closed ? (
                      <span className="flex items-center gap-1" title={[`Closed ${date(l.closed_at)}`, l.closed_by_name && `by ${l.closed_by_name}`, l.close_reason].filter(Boolean).join(' · ')}>
                        <StatusBadge status="C" label="Closed" />
                        {canChange && l.id && <IconButton icon={RiLockUnlockLine} label={`Reopen line ${i + 1}`} disabled={lineAction.isPending} onClick={() => lineAction.mutate({ line: l.id!, open: true })} />}
                      </span>
                    ) : canChange && l.id && order.data?.status === 'O' ? (
                      <Button size="xsmall" tone="soft" icon={RiLockLine} onClick={() => setClosing({ line: l, reason: '' })} title="Short close: bill and pack nothing more on this line; the order stays open">Short close</Button>
                    ) : null}
                  </Td>
                  {editable && (
                    <Td>
                      <IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove line ${i + 1}`} onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })} />
                    </Td>
                  )}
                </Tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <Tf colSpan={9} align="right" className="font-normal text-text-sub-600">Order value before tax</Tf>
                <Tf align="right" className="tabular-nums">{money(total)}</Tf>
                <Tf />
                {editable && <Tf />}
              </tr>
            </tfoot>
          </Table>
          {editable && (
            <Button size="xsmall" tone="soft" icon={RiAddLine} className="m-3" onClick={() => set({ lines: [...form.lines, blankLine()] })}>
              Add line
            </Button>
          )}
          </>)}
        </Card>
        {!isNew && (form.revisions?.length ?? 0) > 0 && <RevisionHistory revisions={form.revisions!} />}
      </div>
      {amend && (
        <Modal title="Save as amendment" icon={RiEditLine} onClose={() => setAmend(null)}
          description={`The order becomes revision ${(form.revision_no ?? 0) + 1}, effective from the amendment date; the order as it is now stays in the history.`}
          footer={<>
            <Button onClick={() => setAmend(null)}>Back</Button>
            <Button tone="primary" icon={RiSaveLine} disabled={amendSave.isPending || !amend.date} onClick={() => amendSave.mutate(amend)}>Save amendment</Button>
          </>}>
          <ErrorBanner error={amendSave.error} />
          <div className="flex flex-col gap-3">
            <Field label="Amendment date" error={fieldError(amendSave.error, 'revision_date')}>
              <TextInput type="date" value={amend.date} onChange={(v) => setAmend({ ...amend, date: v })} />
            </Field>
            <Field label="Reason" hint="e.g. the customer's amended PO, rate revision">
              <TextInput autoFocus value={amend.reason} maxLength={200} onChange={(v) => setAmend({ ...amend, reason: v })} />
            </Field>
          </div>
        </Modal>
      )}
      {closing && (
        <Modal title={`Short close line ${closing.line.line_no}`} icon={RiLockLine} onClose={() => setClosing(null)}
          description={`${closing.line.item_code}: nothing more is billed or packed on this line. The order stays open for its other lines.`}
          footer={<>
            <Button onClick={() => setClosing(null)}>Back</Button>
            <Button tone="primary" icon={RiLockLine} disabled={lineAction.isPending}
              onClick={() => lineAction.mutate({ line: closing.line.id!, reason: closing.reason })}>Short close</Button>
          </>}>
          <ErrorBanner error={lineAction.error} />
          <Field label="Reason"><TextInput autoFocus value={closing.reason} onChange={(v) => setClosing({ ...closing, reason: v })} maxLength={200} /></Field>
        </Modal>
      )}
    </div>
  )
}

const lineValue = (l: OrderLine) => Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100)

/** Order lines on a phone: a card per item; a tap opens its quantity, rate and delivery date in a sheet. */
function OrderPhoneLines({ lines, editable, total, setLine, removeLine, addLine }: {
  lines: OrderLine[]; editable: boolean; total: number
  setLine: (i: number, patch: Partial<OrderLine>) => void; removeLine: (i: number) => void; addLine: () => number
}) {
  const { open, setOpen, close } = useLineSheet((i) => !lines[i]?.item, removeLine)
  const at = open?.i ?? -1
  const l = at >= 0 ? lines[at] : undefined
  const invoiced = Number(l?.invoiced_qty ?? 0) > 0
  return (
    <div className="px-1 pt-1">
      <Cards items={lines.map((x, i) => ({ x, i }))} getKey={({ x, i }) => x.id ?? `n${i}`} empty="No items yet."
        onOpen={editable ? ({ i }) => setOpen({ i, isNew: false }) : undefined}
        render={({ x }) => (
          <ListCard title={x.item ? (x.item_code || 'Item picked') : <span className="text-text-sub-600">Pick an item</span>}
            right={x.item ? `₹${money(lineValue(x))}` : undefined}
            subtitle={x.item ? x.item_name : 'Tap to choose the item'}
            meta={x.item ? [`${Number(x.qty) ? qty(x.qty) : 'Open qty'} × ₹${money(x.rate)}`, Number(x.discount_pct) ? `${Number(x.discount_pct)}% off` : '', x.delivery_date && `by ${date(x.delivery_date)}`].filter(Boolean).join(' · ') : undefined}
            status={Number(x.invoiced_qty ?? 0) > 0 ? <span className="text-label-sm text-text-sub-600">Billed {qty(x.invoiced_qty ?? 0)}</span> : undefined} />
        )} />
      {lines.some((x) => x.item) && <SheetTotal label="Order value before tax" value={`₹${money(total)}`} />}
      {editable && <AddLineButton onClick={() => setOpen({ i: addLine(), isNew: true })} />}
      <Sheet open={Boolean(l)} onClose={close} icon={RiShoppingCart2Line} title={l ? (open?.isNew ? 'New line' : `Line ${at + 1}`) : ''}
        footer={l && (
          <>
            {!invoiced && <Button tone="danger" icon={RiDeleteBinLine} onClick={() => { removeLine(at); setOpen(null) }}>Remove</Button>}
            <Button tone="primary" onClick={close}>Done</Button>
          </>
        )}>
        {l && (
          <div className="flex flex-col gap-4 pb-2">
            <Field label="Item">
              <Lookup<Item> endpoint="/masters/items/" size="medium" value={l.item} display={(r) => `${r.code} - ${r.name}`} aria-label="Item"
                onChange={(iid, rec) => setLine(at, { item: iid, item_code: rec?.code, item_name: rec?.name, rate: rec?.sale_rate ?? l.rate })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Quantity" hint="0 = open order">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.qty} onChange={(v) => setLine(at, { qty: v })} />
              </Field>
              <Field label="Rate (₹)">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.rate} onChange={(v) => setLine(at, { rate: v })} />
              </Field>
              <Field label="Discount %">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.discount_pct} onChange={(v) => setLine(at, { discount_pct: v })} />
              </Field>
              <Field label="Per packet" hint="0 = item standard">
                <TextInput size="medium" align="right" type="number" inputMode="decimal" step="any" value={l.pack_qty} onChange={(v) => setLine(at, { pack_qty: v })} />
              </Field>
            </div>
            <Field label="Delivery date"><TextInput size="medium" type="date" value={l.delivery_date} onChange={(v) => setLine(at, { delivery_date: v || null })} /></Field>
            <p className="m-0 flex justify-between rounded-2xl bg-bg-white-0 p-4 text-label-md text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
              <span className="text-text-sub-600">Value before tax</span><span className="tabular-nums">₹{money(lineValue(l))}</span>
            </p>
            {invoiced && <p className="m-0 text-paragraph-md text-text-sub-600">Billed so far: {qty(l.invoiced_qty ?? 0)}</p>}
          </div>
        )}
      </Sheet>
    </div>
  )
}

const FIELD_LABELS: Record<string, string> = {
  qty: 'Quantity', rate: 'Rate', discount_pct: 'Discount %', delivery_date: 'Delivery date', pack_qty: 'Per packet', remarks: 'Remarks',
  date: 'Order date', customer_po_no: 'Customer PO no.', customer_po_date: 'PO date', valid_from: 'Effective from', valid_upto: 'Valid until',
  added: 'Line added', removed: 'Line removed',
}

/** Each amendment of the order: when, why, by whom and what changed (CMC keeps only the latest revision). */
function RevisionHistory({ revisions }: { revisions: OrderRevision[] }) {
  const show = (v: string | null) => (v === null || v === '' ? '-' : /^\d{4}-\d{2}-\d{2}$/.test(v) ? date(v) : v)
  return (
    <Card title="Amendments" icon={RiHistoryLine} bodyClassName="p-2" description="Each revision and what it changed">
      <Table dense>
        <thead>
          <tr><Th>Rev.</Th><Th>Date</Th><Th>Reason</Th><Th>By</Th><Th>Line</Th><Th>Changed</Th><Th align="right">Was</Th><Th align="right">Now</Th></tr>
        </thead>
        <tbody>
          {[...revisions].reverse().flatMap((r) => {
            const rows = r.changes.length ? r.changes : [null]
            return rows.map((c, k) => (
              <Tr key={`${r.id}-${k}`}>
                <Td strong>{k === 0 ? r.revision_no : ''}</Td>
                <Td className="whitespace-nowrap">{k === 0 ? date(r.revision_date) : ''}</Td>
                <Td muted>{k === 0 ? r.reason : ''}</Td>
                <Td muted>{k === 0 ? r.changed_by_name : ''}</Td>
                <Td>{c ? (c.line ? `${c.line} ${c.item_code}` : 'Order') : ''}</Td>
                <Td>{c ? FIELD_LABELS[c.field] ?? c.field : <span className="text-text-sub-600">No changes</span>}</Td>
                <Td align="right" muted className="tabular-nums">{c ? show(c.old) : ''}</Td>
                <Td align="right" className="tabular-nums">{c ? show(c.new) : ''}</Td>
              </Tr>
            ))
          })}
        </tbody>
      </Table>
    </Card>
  )
}
