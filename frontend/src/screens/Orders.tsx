import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAddLine, RiArrowLeftLine, RiCheckDoubleLine, RiDeleteBinLine, RiFileList3Line, RiSaveLine, RiSearchLine, RiShoppingCart2Line,
} from '@remixicon/react'
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, qs, type Page } from '../api/client'
import type { CustomerOrder, Item, NumberSeries, OrderLine, Party } from '../api/types'
import { useSession } from '../auth/session'
import { CardList, Cards, ListCard, useLoadMore } from '../components/CardList'
import { Lookup } from '../components/Lookup'
import { AddLineButton, Sheet, SheetTotal, useLineSheet } from '../components/Sheet'
import { useIsPhone } from '../platform/screen'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Field, fieldError, FilterBar, FormGrid, IconButton, Loading, Notice, PageHeader, Select,
  StatusBadge, Table, Td, TextInput, Tf, Th, Tr, useDebounced,
} from '../components/ui'
import { date, money, qty, today } from '../format'

export function OrderList() {
  const navigate = useNavigate()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('O')
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<CustomerOrder>('/sales/orders/', { search: debounced, status }, isPhone)
  const list = useQuery({
    enabled: !isPhone,
    queryKey: ['/sales/orders', debounced, status],
    queryFn: () => api<Page<CustomerOrder>>(`/sales/orders/${qs({ search: debounced, status })}`),
    placeholderData: keepPreviousData,
  })
  return (
    <div>
      <PageHeader title="Customer orders" code="S5001" icon={RiShoppingCart2Line} description="Open, closed and cancelled customer orders.">
        {can('sales.add_customerorder') && <ButtonLink tone="primary" icon={RiAddLine} to="/sales/orders/new">New order</ButtonLink>}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" placeholder="Order no., party, PO no." aria-label="Search" value={search} onChange={setSearch} />
            <Select aria-label="Status" className="w-full" value={status} placeholder="All" onChange={setStatus}
              options={[{ value: 'O', label: 'Open' }, { value: 'C', label: 'Closed' }, { value: 'X', label: 'Cancelled' }]} />
          </div>
          <CardList list={cards} noun="orders" getKey={(o) => o.id} empty="No orders." onOpen={(o) => navigate(`/sales/orders/${o.id}`)}
            render={(o) => (
              <ListCard title={o.number} right={`${o.lines.length} item${o.lines.length === 1 ? '' : 's'}`} subtitle={o.party_name}
                meta={[date(o.date), o.customer_po_no && `PO ${o.customer_po_no}`].filter(Boolean).join(' · ')}
                status={<StatusBadge status={o.status} label={o.status_display} />} />
            )} />
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" placeholder="Order no., party, PO no." aria-label="Search" value={search} onChange={setSearch} />
          <Select aria-label="Status" className="w-44" value={status} placeholder="All" onChange={setStatus}
            options={[{ value: 'O', label: 'Open' }, { value: 'C', label: 'Closed' }, { value: 'X', label: 'Cancelled' }]} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr><Th>Order</Th><Th>Date</Th><Th>Customer</Th><Th>Customer PO</Th><Th align="right">Lines</Th><Th>Status</Th></tr></thead>
            <tbody>
              {(list.data?.results ?? []).map((o) => (
                <Tr key={o.id} onClick={() => navigate(`/sales/orders/${o.id}`)}>
                  <Td strong>{o.number}</Td>
                  <Td className="whitespace-nowrap" muted>{date(o.date)}</Td>
                  <Td>{o.party_name}</Td>
                  <Td>{o.customer_po_no} {o.customer_po_date && <span className="text-paragraph-xs text-text-sub-600">{date(o.customer_po_date)}</span>}</Td>
                  <Td align="right" className="tabular-nums">{o.lines.length}</Td>
                  <Td><StatusBadge status={o.status} label={o.status_display} /></Td>
                </Tr>
              ))}
              {list.data?.results.length === 0 && <EmptyRow colSpan={6} icon={RiShoppingCart2Line}>No orders.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      )}
    </div>
  )
}

const blankLine = (): OrderLine => ({ item: null, qty: '1', rate: '0', discount_pct: '0', delivery_date: null, pack_qty: '0', remarks: '' })

export function OrderEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [form, setForm] = useState<Partial<CustomerOrder> & { lines: OrderLine[] }>({ date: today(), lines: [blankLine()], customer_po_no: '', remarks: '', ship_to: null })
  const [notice, setNotice] = useState('')
  const isPhone = useIsPhone()
  const order = useQuery({ queryKey: ['/sales/orders', id], queryFn: () => api<CustomerOrder>(`/sales/orders/${id}/`), enabled: !isNew })
  const series = useQuery({ queryKey: ['/number-series', 'SO'], queryFn: () => api<NumberSeries[]>('/number-series/?doc_type=SO&is_active=true') })
  const party = useQuery({ queryKey: ['/masters/parties/', 'one', form.party], queryFn: () => api<Party>(`/masters/parties/${form.party}/`), enabled: Boolean(form.party) })

  useEffect(() => { if (order.data) setForm(order.data) }, [order.data])
  useEffect(() => {
    if (isNew && series.data && !form.series) setForm((f) => ({ ...f, series: series.data.find((s) => s.is_default)?.id ?? series.data[0]?.id }))
  }, [isNew, series.data, form.series])

  const editable = (order.data?.status ?? 'O') === 'O' && (isNew ? can('sales.add_customerorder') : can('sales.change_customerorder'))
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const setLine = (i: number, patch: Partial<OrderLine>) => set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, lines: form.lines.filter((l) => l.item).map(({ id: lid, item, qty, rate, discount_pct, delivery_date, pack_qty, remarks }) => ({ id: lid, item, qty, rate, discount_pct, delivery_date, pack_qty: pack_qty || '0', remarks })) }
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
  const total = form.lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100), 0)
  const err = save.error ?? close.error
  const linesError = fieldError(err, 'lines')

  if (!isNew && order.isLoading) return <Loading />
  return (
    <div>
      <PageHeader
        title={isNew ? 'New customer order' : `Order ${order.data?.number}`}
        code="S5001"
        icon={RiShoppingCart2Line}
        badge={!isNew ? <StatusBadge status={order.data?.status ?? 'O'} label={order.data?.status_display} /> : undefined}
      >
        <ButtonLink icon={RiArrowLeftLine} to="/sales/orders">List</ButtonLink>
        {!isNew && order.data?.status === 'O' && can('sales.change_customerorder') && <Button icon={RiCheckDoubleLine} onClick={() => close.mutate()}>Close order</Button>}
        {editable && <Button tone="primary" icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>Save</Button>}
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
              <Select value={form.series ?? ''} disabled={!isNew} onChange={(v) => set({ series: Number(v) })}
                options={(series.data ?? []).map((s) => ({ value: s.id, label: isNew ? `${s.code} — next ${s.preview}` : s.code }))} />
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
                <Th>Delivery date</Th><Th align="right" title="Quantity per packet for this customer; 0 = item standard">Per packet</Th><Th align="right">Invoiced</Th><Th align="right">Value</Th>{editable && <Th />}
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
                  </Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-24" aria-label="Quantity" type="number" step="any" value={l.qty} onChange={(v) => setLine(i, { qty: v })} /> : Number(l.qty) ? qty(l.qty) : <span className="text-text-sub-600">Open</span>}</Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-28" aria-label="Rate" type="number" step="any" value={l.rate} onChange={(v) => setLine(i, { rate: v })} /> : money(l.rate)}</Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-20" aria-label="Discount" type="number" step="any" value={l.discount_pct} onChange={(v) => setLine(i, { discount_pct: v })} /> : Number(l.discount_pct)}</Td>
                  <Td className="whitespace-nowrap">{editable ? <TextInput size="xsmall" className="w-36" aria-label="Delivery date" type="date" value={l.delivery_date} onChange={(v) => setLine(i, { delivery_date: v || null })} /> : date(l.delivery_date)}</Td>
                  <Td align="right" className="tabular-nums">{editable ? <TextInput size="xsmall" align="right" className="w-20" aria-label="Quantity per packet" type="number" step="any" value={l.pack_qty} onChange={(v) => setLine(i, { pack_qty: v })} /> : Number(l.pack_qty) ? qty(l.pack_qty) : ''}</Td>
                  <Td align="right" muted className="tabular-nums">{qty(l.invoiced_qty ?? 0)}</Td>
                  <Td align="right" strong className="tabular-nums">{money(Number(l.qty || 0) * Number(l.rate || 0) * (1 - Number(l.discount_pct || 0) / 100))}</Td>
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
                <Tf colSpan={8} align="right" className="font-normal text-text-sub-600">Order value before tax</Tf>
                <Tf align="right" className="tabular-nums">{money(total)}</Tf>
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
      </div>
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
