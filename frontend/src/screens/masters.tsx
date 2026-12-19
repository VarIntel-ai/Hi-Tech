import type { Department, GroupSettings, Hsn, HsnCatalogEntry, HsnRate, Item, ItemGroup, Location, NumberSeries, Party, PartyAddress, Plant, Rack, Transporter, Uom, Vehicle } from '../api/types'
import { MasterScreen, useStates, YES_NO, type MasterConfig } from '../components/MasterScreen'
import { RiAddLine, RiDeleteBinLine, RiSearchLine } from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, qs } from '../api/client'
import { useSession } from '../auth/session'
import { Button, Checkbox, ErrorBanner, Field, fieldError, HintText, IconButton, Notice, Select, StatusBadge, Table, Td, TextInput, Th, Tr, useDebounced } from '../components/ui'
import { PincodeWarning } from '../components/PincodeWarning'
import { AddressBox } from '../components/AddressBox'
import { date, money, today } from '../format'
import { NextYearCard } from './NextYear'

const code = (r: { code: string; name: string }) => `${r.code} - ${r.name}`

const REGISTRATION = [
  { value: 'REG', label: 'Registered (regular)' },
  { value: 'COM', label: 'Composition' },
  { value: 'URP', label: 'Unregistered' },
  { value: 'SEZ', label: 'SEZ unit / developer' },
  { value: 'OVS', label: 'Overseas' },
]

/** SYS-07: a new party's code is numbered from its account group (prefix + digits, legacy AGROUP.PRE_CODE / PRE_NO)
 *  when left blank. Shows the code it would get. */
function NextPartyCode({ form, set }: { form: Record<string, any>; set: (patch: Record<string, unknown>) => void }) {
  const isNew = !form.id
  const next = useQuery({
    queryKey: ['/masters/parties/next-code', form.party_type],
    queryFn: () => api<{ code: string; group: string }>(`/masters/parties/next-code/${qs({ party_type: form.party_type || 'C' })}`),
    enabled: isNew,
  })
  if (!isNew || !next.data?.code || form.code) return null
  return (
    <Notice tone="information">
      Leave the code blank and it is numbered from {next.data.group}: the next code is <b>{next.data.code}</b>.{' '}
      <button type="button" className="font-medium text-primary-base underline" onClick={() => set({ code: next.data!.code })}>Use it now</button>
    </Notice>
  )
}

/** Delivery (ship-to) addresses, each laid out like the customer's own address. */
function AddressGrid({ rows, onChange, error, party }: { rows: PartyAddress[]; onChange: (rows: PartyAddress[]) => void; error: unknown; party: Record<string, any> }) {
  const states = useStates()
  const set = (i: number, patch: Partial<PartyAddress>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const err = fieldError(error, 'addresses')
  // Errors per address come back as "Line N: field: message"; show each under its own address.
  const errFor = (i: number) => (err ?? '').split(/(?=Line \d+:)/).find((m) => m.startsWith(`Line ${i + 1}:`))?.replace(/^Line \d+:\s*/, '')
  const add = () => onChange([...rows, {
    // A new delivery address starts with the customer's name, GSTIN and state: the usual case is another plant of theirs.
    name: party.name ?? '', gstin: party.gstin ?? '', address1: '', address2: '', city: '', state: party.state ?? null, pincode: '',
  }])
  return (
    <div className="mt-6 border-t border-stroke-soft-200 pt-5">
      <h3 className="m-0 text-label-xs uppercase tracking-wide text-text-soft-400">Delivery addresses (ship to)</h3>
      <HintText>Plants or godowns of this customer where goods are delivered. Pick one in "Ship to" on the bill; without one, goods go to the address above.</HintText>
      {err && !rows.some((_, i) => errFor(i)) && <p className="mb-2 text-paragraph-xs text-error-base">{err}</p>}
      <div className="mt-3 flex flex-col gap-3">
        {rows.map((r, i) => {
          const e = errFor(i)
          return (
            <div key={r.id ?? `new-${i}`} className="rounded-xl p-4 ring-1 ring-inset ring-stroke-soft-200">
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-label-sm text-text-strong-950">Delivery address {i + 1}</span>
                <IconButton icon={RiDeleteBinLine} tone="danger" label={`Remove delivery address ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
              </div>
              {e && <p className="mb-2 text-paragraph-xs text-error-base">{e}</p>}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Name" wide><TextInput value={r.name} onChange={(v) => set(i, { name: v })} /></Field>
                <Field label="GSTIN" hint="Same as the customer's when in the same state"><TextInput value={r.gstin} maxLength={15} onChange={(v) => set(i, { gstin: v.toUpperCase() })} /></Field>
                <div className="hidden sm:block" />
                <Field label="Address" wide>
                  <AddressBox address1={r.address1} address2={r.address2} onChange={(lines) => set(i, lines)} />
                </Field>
                <Field label="City"><TextInput value={r.city} maxLength={60} onChange={(v) => set(i, { city: v })} /></Field>
                <Field label="State">
                  <Select value={r.state ?? ''} placeholder="Select state" onChange={(v) => set(i, { state: v ? Number(v) : null })}
                    options={(states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))} />
                </Field>
                <Field label="PIN code"><TextInput value={r.pincode} maxLength={6} inputMode="numeric" onChange={(v) => set(i, { pincode: v.replace(/\D/g, '') })} /></Field>
              </div>
            </div>
          )
        })}
        <button type="button" onClick={add}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stroke-sub-300 py-2.5 text-label-sm text-text-sub-600 transition hover:border-primary-base hover:text-primary-base">
          <RiAddLine className="size-4" /> Add delivery address
        </button>
      </div>
    </div>
  )
}

/** A GSTIN carries the state code (first 2 characters) and the PAN (next 10). */
function fromGstin(value: string, record: Record<string, any>, states: { id: number; code: string }[]) {
  const g = String(value ?? '').toUpperCase()
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$/.test(g)) return { gstin: g }
  const state = states.find((s) => s.code === g.slice(0, 2))
  return { gstin: g, pan: g.slice(2, 12), ...(state && !record.state ? { state: state.id } : {}) }
}

const parties: MasterConfig<Party> = {
  title: 'Parties',
  code: 'S1014',
  endpoint: '/masters/parties/',
  perm: 'masters.party',
  columns: [
    { key: 'code', label: 'Code', width: 110, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 260, filter: 'text', render: (r) => r.name },
    { key: 'gstin', label: 'GSTIN', width: 170, filter: 'text', text: (r) => r.gstin || r.registration_display,
      render: (r) => r.gstin || <span className="text-text-soft-400">{r.registration_display}</span> },
    { key: 'city', label: 'City', width: 140, filter: 'text', render: (r) => r.city },
    { key: 'state', label: 'State', width: 150, filter: 'text', render: (r) => r.state_name },
    { key: 'credit_days', label: 'Credit days', width: 110, filter: 'number', render: (r) => r.credit_days, align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 20, section: 'Customer', hint: 'Blank = next number of the account group (e.g. SD011113)' },
    { name: 'party_type', label: 'Type', type: 'select', options: [{ value: 'C', label: 'Customer' }, { value: 'S', label: 'Supplier' }, { value: 'B', label: 'Both' }] },
    { name: 'name', label: 'Name', wide: true },
    { name: 'print_name', label: 'Name on prints', wide: true, maxLength: 200, hint: 'Printed on purchase orders and bills instead of the name; empty = the name' },
    { name: 'registration', label: 'GST registration', type: 'select', options: REGISTRATION, section: 'GST' },
    { name: 'gstin', label: 'GSTIN', maxLength: 15, hint: 'PAN and state fill in from the GSTIN', derive: fromGstin },
    { name: 'pan', label: 'PAN', maxLength: 10 },
    { name: 'cin', label: 'CIN', maxLength: 21, hint: 'Corporate identity number (companies)' },
    { name: 'iec', label: 'IEC', maxLength: 10, hint: 'Import export code' },
    { name: 'gst_registered_on', label: 'GST registration date', type: 'date' },
    { name: 'address1', label: 'Address', type: 'address', section: 'Billing address (as registered for GST)' },
    { name: 'city', label: 'City' },
    { name: 'district', label: 'District', maxLength: 60 },
    { name: 'state', label: 'State', type: 'state' },
    { name: 'pincode', label: 'PIN code', maxLength: 6 },
    { name: 'contact_person', label: 'Contact person', section: 'Contact' },
    { name: 'phone', label: 'Phone' },
    { name: 'email', label: 'Email', hint: 'Invoices are emailed here automatically' },
    { name: 'contact3_name', label: 'Other contact', maxLength: 100 },
    { name: 'contact3_phone', label: 'Other contact phone', maxLength: 30 },
    { name: 'contact3_email', label: 'Other contact email' },
    { name: 'fax', label: 'Fax / other phone', maxLength: 30 },
    { name: 'bank_micr', label: 'Bank MICR', maxLength: 9, hint: '9 digits, from the cheque' },
    { name: 'vendor_code', label: 'Our vendor code', hint: "Printed on invoices", section: 'Billing terms' },
    { name: 'credit_days', label: 'Credit days', type: 'number' },
    { name: 'credit_limit', label: 'Credit limit (₹)', type: 'number', hint: '0 = no limit' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { party_type: 'C', registration: 'REG', credit_days: 30, credit_limit: '0', is_active: true, addresses: [], state: null },
  card: (r) => ({
    title: r.name,
    subtitle: [r.code, r.party_type_display].filter(Boolean).join(' · '),
    meta: [r.gstin || r.registration_display, [r.city, r.state_name].filter(Boolean).join(', '), `${r.credit_days ?? 0} days credit`].filter(Boolean).join(' · '),
    status: r.is_active === false ? <StatusBadge status="X" label="inactive" /> : undefined,
  }),
  extra: (form, set, error) => <>
    <NextPartyCode form={form} set={set} />
    <AddressGrid rows={form.addresses ?? []} onChange={(addresses) => set({ addresses })} error={error} party={form} />
  </>,
  notice: (form) => <PincodeWarning pincode={form.pincode} state={form.state} />,
}

const ITEM_TYPES = [
  { value: 'FG', label: 'Finished goods' }, { value: 'SFG', label: 'Semi-finished' }, { value: 'RM', label: 'Raw material' },
  { value: 'CON', label: 'Consumable' }, { value: 'SCR', label: 'Scrap' }, { value: 'SRV', label: 'Service' },
]

/** A new item of a group: shows the code it will get, and starts it with the group's inspection and stock settings. */
function ItemGroupDefaults({ form, set }: { form: Record<string, any>; set: (patch: Record<string, unknown>) => void }) {
  const group = form.id ? null : (form.group as number | null)
  const name = useDebounced(String(form.name ?? '').trim(), 300)
  const info = useQuery({
    queryKey: ['/masters/item-groups/', group, 'next-code', name],
    queryFn: () => api<{ code: string; prefix: string; name_letter: boolean; needs_inspection: boolean; is_stocked: boolean }>(
      `/masters/item-groups/${group}/next-code/${qs({ name })}`),
    enabled: Boolean(group),
  })
  const applied = useRef<number | null>(null)
  useEffect(() => {
    if (!group || !info.data || applied.current === group) return
    applied.current = group
    set({ needs_inspection: info.data.needs_inspection, is_stocked: info.data.is_stocked })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group, info.data])
  if (!group || !info.data?.prefix) return null
  return (
    <Notice tone="information" className="mb-0">
      {info.data.code
        ? <>Leave the code empty and it is numbered <b>{info.data.code}</b> (the next of the group).</>
        : <>This group numbers its items {info.data.prefix} + the first letter of the name + a number: type the name, and leave the code empty.</>}
    </Notice>
  )
}

const items: MasterConfig<Item> = {
  title: 'Items',
  code: 'S1009',
  endpoint: '/masters/items/',
  perm: 'masters.item',
  columns: [
    { key: 'code', label: 'Code', width: 140, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 280, filter: 'text', render: (r) => r.name },
    { key: 'type', label: 'Type', width: 140, filter: { options: ITEM_TYPES }, render: (r) => r.item_type_display },
    { key: 'group', label: 'Group', width: 110, filter: 'text', render: (r) => r.group_code ?? '' },
    { key: 'unit', label: 'Unit', width: 90, filter: 'text', render: (r) => r.uom_code },
    { key: 'hsn', label: 'HSN', width: 110, filter: 'text', render: (r) => r.hsn_code },
    { key: 'sale_rate', label: 'Sale rate', width: 120, filter: 'number', text: (r) => r.sale_rate, render: (r) => money(r.sale_rate), align: 'right' },
    { key: 'approval', label: 'Authorised', width: 120, filter: { options: [{ value: 'P', label: 'Waiting' }, { value: 'A', label: 'Approved' }] },
      text: (r) => (r.approval_status === 'P' ? 'Waiting' : 'Approved'), render: (r) => (r.approval_status === 'P' ? 'Waiting' : 'Approved') },
  ],
  extra: (form) => (form.id && form.approval_status === 'P' ? <ItemApproval id={form.id} /> : null),
  fields: [
    { name: 'group', label: 'Group', type: 'lookup', endpoint: '/masters/item-groups/', display: (g: ItemGroup) => `${g.code} - ${g.name}`,
      hint: 'A group with a code prefix numbers its new items' },
    { name: 'code', label: 'Code', maxLength: 30, hint: 'Empty = the next number of the group (if it has a prefix)' },
    { name: 'name', label: 'Name', wide: true },
    {
      name: 'item_type', label: 'Type', type: 'select',
      options: ITEM_TYPES,
    },
    { name: 'uom', label: 'Unit', type: 'lookup', endpoint: '/masters/uoms/', display: code },
    { name: 'hsn', label: 'HSN / SAC', type: 'lookup', endpoint: '/masters/hsn/', display: (h: Hsn) => `${h.code} - ${h.description} (${h.current_rate ?? '?'}%)` },
    { name: 'goods_hsn', label: 'Goods HSN (job work part)', maxLength: 8, hint: "The part's own HSN, for e-way bills of job work; empty when the HSN above is goods" },
    { name: 'drawing_no', label: 'Drawing no.' },
    { name: 'model_no', label: 'Model', maxLength: 60 },
    { name: 'mrp', label: 'MRP (₹)', type: 'number', hint: 'Maximum retail price; 0 = not set' },
    { name: 'sale_rate', label: 'Default sale rate (₹)', type: 'number' },
    { name: 'weight_kg', label: 'Weight per unit (kg)', type: 'number' },
    { name: 'pack_qty', label: 'Standard qty per packet / box', type: 'number' },
    { name: 'is_stocked', label: 'Maintain stock', type: 'checkbox' },
    { name: 'reorder_level', label: 'Reorder level (home screen warns below this)', type: 'number', hint: '0 = no warning' },
    { name: 'needs_inspection', label: 'Production needs QC inspection', type: 'checkbox' },
    { name: 'store_location', label: 'Store on receipt', type: 'lookup', endpoint: '/masters/locations/', display: (l: Location) => `${l.code} - ${l.name}`,
      hint: 'Job work receipts put this item here by default' },
    { name: 'store_rack', label: 'Rack on receipt', type: 'lookup', endpoint: '/masters/racks/', display: (r: Rack) => `${r.location_code} / ${r.code}`,
      hint: 'A rack of that store' },
    { name: 'department', label: 'Department', type: 'lookup', endpoint: '/masters/departments/', display: (d: Department) => `${d.code} - ${d.name}`,
      hint: 'The department that owns this item' },
    { name: 'is_fixed_asset', label: 'Fixed asset (machine, tool, furniture)', type: 'checkbox' },
    { name: 'remarks', label: 'Remarks', wide: true, maxLength: 200 },
    { name: 'plating_type', label: 'Plating type', maxLength: 60, hint: 'Printed on the PDI sheet, e.g. Zinc alkaline' },
    { name: 'colour', label: 'Colour', maxLength: 40, hint: 'Printed on the PDI sheet, e.g. Yellow passivation' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  card: (r) => ({
    title: r.code,
    right: Number(r.sale_rate) ? `₹${money(r.sale_rate)}` : undefined,
    subtitle: r.name,
    meta: [r.item_type_display, r.uom_code, r.hsn_code && `HSN ${r.hsn_code}`].filter(Boolean).join(' · '),
    status: r.is_active === false ? <StatusBadge status="X" label="inactive" /> : undefined,
  }),
  blank: { item_type: 'FG', sale_rate: '0', weight_kg: '0', pack_qty: '0', is_stocked: true, reorder_level: '0', needs_inspection: false, plating_type: '', colour: '', is_active: true, mrp: '0', is_fixed_asset: false, model_no: '', remarks: '', uom: null, hsn: null, store_location: null, store_rack: null, group: null, department: null, code: '' },
  notice: (form, set) => <ItemGroupDefaults form={form} set={set} />,
}

const itemGroups: MasterConfig<ItemGroup> = {
  title: 'Item groups',
  code: 'S1009G',
  endpoint: '/masters/item-groups/',
  perm: 'masters.itemgroup',
  columns: [
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code, strong: true },
    { key: 'name', label: 'Name', width: 240, filter: 'text', render: (r) => r.name },
    { key: 'parent', label: 'Main group', width: 160, filter: 'text', text: (r) => r.parent_code,
      render: (r) => (r.parent_code ? `${r.parent_code} - ${r.parent_name}` : <span className="text-text-soft-400">Main group</span>) },
    { key: 'prefix', label: 'Item codes', width: 150, filter: 'text', text: (r) => r.code_prefix,
      render: (r) => (r.code_prefix ? `${r.code_prefix}${r.prefix_name_letter ? '+letter' : ''} + ${r.prefix_digits} digits` : <span className="text-text-soft-400">Typed</span>) },
    { key: 'inspection', label: 'QC inspection', width: 120, filter: YES_NO, render: (r) => (r.needs_inspection ? 'Yes' : 'No') },
    { key: 'items', label: 'Items', width: 90, render: (r) => r.item_count ?? '', align: 'right' },
    { key: 'active', label: 'Active', width: 90, filter: YES_NO, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10, section: 'Group' },
    { name: 'name', label: 'Name', maxLength: 80 },
    { name: 'parent', label: 'Main group', type: 'lookup', endpoint: '/masters/item-groups/', display: (g: ItemGroup) => `${g.code} - ${g.name}`,
      hint: 'Empty for a main group' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
    { name: 'code_prefix', label: 'Code prefix', maxLength: 10, section: 'Numbering new items', hint: 'E.g. CON; empty = codes are typed' },
    { name: 'prefix_digits', label: 'Digits of the number', type: 'number', hint: 'CON + 4 digits = CON0001' },
    { name: 'prefix_name_letter', label: "Add the first letter of the item's name (F&FD001)", type: 'checkbox' },
    { name: 'needs_inspection', label: 'New items need QC inspection', type: 'checkbox', section: 'New items start with' },
    { name: 'is_stocked', label: 'New items keep stock', type: 'checkbox' },
  ],
  blank: { is_active: true, parent: null, code_prefix: '', prefix_digits: 4, prefix_name_letter: false, needs_inspection: false, is_stocked: true },
  notice: (form) => (form.next_code ? <HintText>The next item of this group is numbered <b>{form.next_code}</b>.</HintText> : null),
}

/** A new item waiting for authorisation (CMC S1061 Item Authorization): whoever may authorise items approves it here. */
function ItemApproval({ id }: { id: number }) {
  const { can } = useSession()
  const qc = useQueryClient()
  const approve = useMutation({
    mutationFn: () => api(`/masters/items/${id}/approve/`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['/masters/items/'] }),
  })
  return (
    <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-stroke-soft-200 pt-5">
      <p className="flex-1 text-paragraph-sm text-text-sub-600">
        {approve.isSuccess ? 'Authorised.' : 'This item is waiting for authorisation.'}
      </p>
      <ErrorBanner error={approve.error} />
      {!approve.isSuccess && can('masters.approve_item') && (
        <Button tone="primary" disabled={approve.isPending} onClick={() => approve.mutate()}>Authorise item</Button>
      )}
    </div>
  )
}

function RateGrid({ rows, onChange, error }: { rows: HsnRate[]; onChange: (rows: HsnRate[]) => void; error: unknown }) {
  const set = (i: number, patch: Partial<HsnRate>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const err = fieldError(error, 'rates')
  return (
    <div className="mt-6 border-t border-stroke-soft-200 pt-5">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h3 className="text-label-md text-text-strong-950">GST rates by date</h3>
        <Button size="xsmall" tone="soft" icon={RiAddLine} onClick={() => onChange([...rows, { effective_from: '', gst_rate: '18', cess_rate: '0' }])}>Add rate</Button>
      </div>
      <HintText className="mb-3">When the government revises a rate, add a new row with the date it applies from. Older invoices keep the old rate.</HintText>
      {err && <p className="mb-2 text-paragraph-xs text-error-base">{err}</p>}
      <Table dense>
        <thead><tr><Th>Effective from</Th><Th>GST %</Th><Th>Cess %</Th><Th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <Tr key={r.id ?? `new-${i}`}>
              <Td><TextInput size="xsmall" aria-label="Effective from" type="date" value={r.effective_from} onChange={(v) => set(i, { effective_from: v })} /></Td>
              <Td>
                <Select size="xsmall" aria-label="GST rate" value={String(Number(r.gst_rate))} onChange={(v) => set(i, { gst_rate: v })}
                  options={['0', '0.1', '0.25', '1.5', '3', '5', '6', '12', '18', '28', '40'].map((x) => ({ value: x, label: `${x}%` }))} />
              </Td>
              <Td><TextInput size="xsmall" align="right" aria-label="Cess rate" type="number" step="any" value={r.cess_rate} onChange={(v) => set(i, { cess_rate: v })} /></Td>
              <Td><IconButton icon={RiDeleteBinLine} tone="danger" label="Remove rate" onClick={() => onChange(rows.filter((_, j) => j !== i))} /></Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

/** Search the official HSN / SAC list and fill the code and description from it. */
function HsnFinder({ set }: { set: (patch: Record<string, unknown>) => void }) {
  const [text, setText] = useState('')
  const search = useDebounced(text.trim(), 300)
  const found = useQuery({
    queryKey: ['/masters/hsn-catalog/', search],
    queryFn: () => api<HsnCatalogEntry[]>(`/masters/hsn-catalog/${qs({ search })}`),
    enabled: search.length >= 2,
  })
  return (
    <div className="rounded-xl p-4 ring-1 ring-inset ring-stroke-soft-200">
      <Field label="Find in the official HSN / SAC list" hint="Type the first digits of the code, or words of the description; pick one to fill the code and description">
        <TextInput value={text} onChange={setText} placeholder="e.g. 7616 or aluminium articles" icon={RiSearchLine} />
      </Field>
      {search.length >= 2 && found.data && (
        found.data.length === 0
          ? <HintText className="mt-2">Nothing found.</HintText>
          : (
            <ul className="mt-2 flex max-h-64 flex-col gap-1 overflow-y-auto">
              {found.data.map((h) => (
                <li key={h.id}>
                  <button type="button" onClick={() => { set({ code: h.code, description: h.description.slice(0, 200), is_service: h.is_service }); setText('') }}
                    className="flex w-full gap-3 rounded-lg px-2 py-1.5 text-left text-paragraph-xs transition hover:bg-bg-weak-50">
                    <span className="w-20 shrink-0 font-mono text-text-strong-950">{h.code}</span>
                    <span className="min-w-0 flex-1 text-text-sub-600">{h.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          )
      )}
    </div>
  )
}

const hsn: MasterConfig<Hsn> = {
  title: 'HSN / SAC codes',
  code: 'S1070',
  endpoint: '/masters/hsn/',
  perm: 'masters.hsn',
  columns: [
    { key: 'code', label: 'Code', width: 110, filter: 'text', render: (r) => r.code },
    { key: 'description', label: 'Description', width: 360, filter: 'text', render: (r) => r.description },
    { key: 'service', label: 'Kind', width: 130, filter: { options: [{ value: 'no', label: 'HSN (goods)' }, { value: 'yes', label: 'SAC (service)' }] },
      render: (r) => (r.is_service ? 'SAC (service)' : 'HSN (goods)') },
    { key: 'rate', label: 'GST % today', width: 110, text: (r) => r.current_rate ?? '', render: (r) => (r.current_rate ? `${Number(r.current_rate)}%` : '—'), align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'HSN / SAC code', maxLength: 8, hint: '4, 6 or 8 digits' },
    { name: 'description', label: 'Description', wide: true, hint: 'Empty = the official description of the code' },
    { name: 'is_service', label: 'Service (SAC)', type: 'checkbox' },
  ],
  blank: { is_service: false, rates: [{ effective_from: '2017-07-01', gst_rate: '18', cess_rate: '0' }] },
  notice: (form, set) => (form.id ? null : <HsnFinder set={set} />),
  extra: (form, set, error) => <RateGrid rows={form.rates ?? []} onChange={(rates) => set({ rates })} error={error} />,
}

const rateList: MasterConfig<any> = {
  title: 'Customer rate list',
  code: 'S5020',
  endpoint: '/masters/party-items/',
  perm: 'masters.partyitem',
  columns: [
    { key: 'customer', label: 'Customer', width: 240, filter: 'text', render: (r) => r.party_name },
    { key: 'item', label: 'Item', width: 280, filter: 'text', render: (r) => `${r.item_code} - ${r.item_name}` },
    { key: 'part_no', label: 'Customer part no.', width: 150, filter: 'text', render: (r) => r.customer_item_code },
    { key: 'rate', label: 'Rate', width: 110, filter: 'number', text: (r) => r.rate, render: (r) => money(r.rate), align: 'right' },
    { key: 'discount', label: 'Disc. %', width: 90, filter: 'number', render: (r) => Number(r.discount_pct), align: 'right' },
    { key: 'valid_from', label: 'Valid from', width: 120, filter: 'date', render: (r) => date(r.valid_from) },
  ],
  fields: [
    { name: 'party', label: 'Customer', type: 'lookup', endpoint: '/masters/parties/', display: code, wide: true },
    { name: 'item', label: 'Item', type: 'lookup', endpoint: '/masters/items/', display: code, wide: true },
    { name: 'customer_item_code', label: 'Customer part no.' },
    { name: 'customer_item_name', label: 'Customer part name' },
    { name: 'rate', label: 'Rate (₹)', type: 'number' },
    { name: 'discount_pct', label: 'Discount %', type: 'number' },
    { name: 'valid_from', label: 'Valid from', type: 'date' },
  ],
  // A new rate applies from today unless changed (a getter, so the date is fresh each time the form opens).
  get blank() { return { party: null, item: null, discount_pct: '0', rate: '0', valid_from: today() } },
  card: (r) => ({
    title: `${r.item_code} - ${r.item_name}`,
    right: `₹${money(r.rate)}`,
    subtitle: r.party_name,
    meta: [r.customer_item_code && `their part ${r.customer_item_code}`, Number(r.discount_pct) ? `${Number(r.discount_pct)}% off` : '', r.valid_from && `from ${date(r.valid_from)}`].filter(Boolean).join(' · ') || undefined,
  }),
}

// GST unit quantity codes (same list as the backend's masters.models.GST_UQC)
const GST_UQC = [{ value: 'BAG', label: 'BAG – Bags' }, { value: 'BAL', label: 'BAL – Bale' }, { value: 'BDL', label: 'BDL – Bundles' }, { value: 'BKL', label: 'BKL – Buckles' }, { value: 'BOU', label: 'BOU – Billion of units' }, { value: 'BOX', label: 'BOX – Box' }, { value: 'BTL', label: 'BTL – Bottles' }, { value: 'BUN', label: 'BUN – Bunches' }, { value: 'CAN', label: 'CAN – Cans' }, { value: 'CBM', label: 'CBM – Cubic meters' }, { value: 'CCM', label: 'CCM – Cubic centimeters' }, { value: 'CMS', label: 'CMS – Centimeters' }, { value: 'CTN', label: 'CTN – Cartons' }, { value: 'DOZ', label: 'DOZ – Dozens' }, { value: 'DRM', label: 'DRM – Drums' }, { value: 'GGK', label: 'GGK – Great gross' }, { value: 'GMS', label: 'GMS – Grammes' }, { value: 'GRS', label: 'GRS – Gross' }, { value: 'GYD', label: 'GYD – Gross yards' }, { value: 'KGS', label: 'KGS – Kilograms' }, { value: 'KLR', label: 'KLR – Kilolitre' }, { value: 'KME', label: 'KME – Kilometre' }, { value: 'LTR', label: 'LTR – Litres' }, { value: 'MLT', label: 'MLT – Millilitre' }, { value: 'MTR', label: 'MTR – Meters' }, { value: 'MTS', label: 'MTS – Metric ton' }, { value: 'NOS', label: 'NOS – Numbers' }, { value: 'OTH', label: 'OTH – Others' }, { value: 'PAC', label: 'PAC – Packs' }, { value: 'PCS', label: 'PCS – Pieces' }, { value: 'PRS', label: 'PRS – Pairs' }, { value: 'QTL', label: 'QTL – Quintal' }, { value: 'ROL', label: 'ROL – Rolls' }, { value: 'SET', label: 'SET – Sets' }, { value: 'SQF', label: 'SQF – Square feet' }, { value: 'SQM', label: 'SQM – Square meters' }, { value: 'SQY', label: 'SQY – Square yards' }, { value: 'TBS', label: 'TBS – Tablets' }, { value: 'TGM', label: 'TGM – Ten gross' }, { value: 'THD', label: 'THD – Thousands' }, { value: 'TON', label: 'TON – Tonnes' }, { value: 'TUB', label: 'TUB – Tubes' }, { value: 'UGS', label: 'UGS – US gallons' }, { value: 'UNT', label: 'UNT – Units' }, { value: 'YDS', label: 'YDS – Yards' }]

const uoms: MasterConfig<Uom> = {
  title: 'Units of measure',
  code: 'S1001',
  endpoint: '/masters/uoms/',
  perm: 'masters.uom',
  columns: [
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 220, filter: 'text', render: (r) => r.name },
    { key: 'uqc', label: 'GST UQC', width: 110, filter: { options: GST_UQC }, render: (r) => r.gst_uqc },
    { key: 'decimals', label: 'Decimals', width: 100, filter: 'number', render: (r) => r.decimals, align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10 },
    { name: 'name', label: 'Name' },
    { name: 'gst_uqc', label: 'GST unit code (UQC)', type: 'select', options: GST_UQC, hint: 'Printed on e-invoices and e-way bills' },
    { name: 'decimals', label: 'Decimals', type: 'number' },
  ],
  blank: { gst_uqc: 'NOS', decimals: 0 },
}

const plants: MasterConfig<Plant> = {
  title: 'Plant Master',
  code: 'S1002',
  endpoint: '/masters/plants/',
  perm: 'masters.plant',
  columns: [
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code, strong: true },
    { key: 'name', label: 'Name', width: 240, filter: 'text', render: (r) => r.name },
    { key: 'city', label: 'City', width: 140, filter: 'text', render: (r) => r.city },
    { key: 'state', label: 'State', width: 150, filter: 'text', render: (r) => r.state_name },
    { key: 'gstin', label: 'GSTIN', width: 170, filter: 'text', text: (r) => r.gstin || "Company's",
      render: (r) => r.gstin ? <span className="font-mono text-paragraph-xs">{r.gstin}</span> : <span className="text-text-soft-400">Company's</span> },
    { key: 'active', label: 'Active', width: 90, filter: YES_NO, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10, section: 'Plant' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
    { name: 'name', label: 'Name', wide: true },
    { name: 'gstin', label: 'GSTIN (only if this plant is registered separately)', maxLength: 15, section: 'GST',
      hint: "Leave empty when the plant works under the company's GSTIN. A plant in another state needs its own.",
      derive: (v: string, r, states) => fromGstin(v, r, states) },
    { name: 'legal_name', label: 'Legal name on its bills', hint: "Empty = the company's legal name" },
    { name: 'address1', label: 'Address', type: 'address', section: 'Address (goods leave from here)' },
    { name: 'city', label: 'City', maxLength: 60 },
    { name: 'state', label: 'State', type: 'state' },
    { name: 'pincode', label: 'PIN code', maxLength: 6, hint: 'The e-way bill portal works out distance from this' },
    { name: 'phone', label: 'Phone', maxLength: 20 },
  ],
  blank: { is_active: true, gstin: '', legal_name: '', address1: '', address2: '', state: null },
  notice: (form) => <PincodeWarning pincode={form.pincode} state={form.state} />,
}

const departments: MasterConfig<Department> = {
  title: 'Department Master',
  code: 'S1003D',
  endpoint: '/masters/departments/',
  perm: 'masters.department',
  columns: [
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 260, filter: 'text', render: (r) => r.name },
    { key: 'active', label: 'Active', width: 90, filter: YES_NO, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10, hint: 'e.g. ST01' },
    { name: 'name', label: 'Name', maxLength: 60, hint: 'e.g. STORE DEPARTMENT' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { is_active: true },
}

const locations: MasterConfig<Location> = {
  title: 'Store / Location Master',
  code: 'S1003',
  endpoint: '/masters/locations/',
  perm: 'masters.location',
  columns: [
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 240, filter: 'text', render: (r) => r.name },
    { key: 'plant', label: 'Plant', width: 150, filter: 'text', text: (r) => r.plant_code || 'Registered office',
      render: (r) => r.plant_code || <span className="text-text-soft-400">Registered office</span> },
    { key: 'active', label: 'Active', width: 90, filter: YES_NO, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10 },
    { name: 'name', label: 'Name' },
    { name: 'plant', label: 'Plant', type: 'lookup', endpoint: '/masters/plants/', display: (p: Plant) => `${p.code} - ${p.name}`,
      hint: 'Bills from this store take the plant\'s address (and its GSTIN, if it has one)' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
    { name: 'address1', label: 'Own dispatch address (only if different from the plant)', wide: true, maxLength: 100, section: 'Store address (optional)' },
    { name: 'city', label: 'City', maxLength: 60 },
    { name: 'state', label: 'State', type: 'state' },
    { name: 'pincode', label: 'PIN code', maxLength: 6 },
  ],
  blank: { is_active: true, plant: null },
  notice: (form) => <PincodeWarning pincode={form.pincode} state={form.state} />,
}

const racks: MasterConfig<Rack> = {
  title: 'Rack Master',
  code: 'S1003R',
  endpoint: '/masters/racks/',
  perm: 'masters.rack',
  columns: [
    { key: 'store', label: 'Store', width: 110, render: (r) => r.location_code },
    { key: 'code', label: 'Rack', width: 120, render: (r) => r.code },
    { key: 'name', label: 'Name', width: 260, render: (r) => r.name },
    { key: 'active', label: 'Active', width: 90, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'location', label: 'Store', type: 'lookup', endpoint: '/masters/locations/', display: (l: Location) => `${l.code} - ${l.name}`,
      hint: 'Once a store has racks, receipts into it must pick one' },
    { name: 'code', label: 'Rack code', maxLength: 20 },
    { name: 'name', label: 'Name' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { is_active: true, location: null, name: '' },
}

// Ledgers the program posts to by itself (accounts.models.LedgerAccount.SystemKey).
const SYSTEM_KEYS = ['SALES', 'SALES_RETURN', 'OUTPUT_CGST', 'OUTPUT_SGST', 'OUTPUT_IGST', 'OUTPUT_CESS', 'TCS_PAYABLE', 'FREIGHT', 'ROUND_OFF', 'CASH',
  'PURCHASE', 'PURCHASE_IGST', 'INPUT_CGST', 'INPUT_SGST', 'INPUT_IGST', 'INPUT_CESS', 'FREIGHT_INWARD', 'TDS_PAYABLE', 'TCS_RECEIVABLE']

const ledgers: MasterConfig<any> = {
  title: 'Ledger accounts',
  code: 'S1014L',
  endpoint: '/accounts/ledgers/',
  perm: 'accounts.ledgeraccount',
  columns: [
    { key: 'code', label: 'Code', width: 110, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 260, filter: 'text', render: (r) => r.name },
    { key: 'group', label: 'Group', width: 200, filter: 'text', render: (r) => r.group_name },
    { key: 'system', label: 'System', width: 130, filter: { options: SYSTEM_KEYS.map((k) => ({ value: k, label: k })) }, render: (r) => r.system_key || '' },
    { key: 'opening', label: 'Opening (Dr +)', width: 140, filter: 'number', text: (r) => r.opening_balance, render: (r) => money(r.opening_balance), align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 20 },
    { name: 'name', label: 'Name', wide: true },
    { name: 'group', label: 'Group', type: 'lookup', endpoint: '/accounts/account-groups/', display: (g: { name: string }) => g.name },
    { name: 'opening_balance', label: 'Opening balance (debit positive)', type: 'number' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
    { name: 'billwise', label: 'Keep bill by bill (in outstanding and ageing; payments set against bills)', type: 'checkbox', wide: true,
      section: 'Bills and depreciation' },
    { name: 'depreciable', label: 'Fixed asset: depreciate at the year end', type: 'checkbox' },
    { name: 'depreciation_rate', label: 'Depreciation rate % (written-down value)', type: 'number',
      hint: 'Half the rate on additions in use less than 180 days of the year' },
  ],
  blank: { opening_balance: '0', is_active: true, group: null, billwise: true, depreciable: false, depreciation_rate: '0' },
}

const NATURES = [{ value: 'A', label: 'Asset' }, { value: 'L', label: 'Liability' }, { value: 'I', label: 'Income' }, { value: 'E', label: 'Expense' }]

const accountGroups: MasterConfig<any> = {
  title: 'Account groups',
  code: 'S1014G',
  endpoint: '/accounts/account-groups/',
  perm: 'accounts.accountgroup',
  paginated: false,
  columns: [
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 240, filter: 'text', render: (r) => r.name },
    { key: 'nature', label: 'Nature', width: 110, render: (r) => r.nature_display },
    { key: 'schedule', label: 'Balance-sheet schedule', width: 240, render: (r) => r.schedule },
    { key: 'numbering', label: 'Party codes', width: 170,
      render: (r) => (r.code_typed ? 'Typed by hand' : r.code_digits && r.code_prefix ? `${r.code_prefix}${'0'.repeat(Math.max(r.code_digits - 1, 0))}1 …` : '—') },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10, hint: 'e.g. SD01 (CMC group code)' },
    { name: 'name', label: 'Name', readOnlyOnEdit: true },
    { name: 'nature', label: 'Nature', type: 'select', options: NATURES, readOnlyOnEdit: true },
    { name: 'schedule', label: 'Balance-sheet schedule line', maxLength: 60, wide: true, section: 'Balance sheet',
      hint: 'Groups with the same line are added together on the balance sheet, e.g. "Trade receivables"' },
    { name: 'schedule_order', label: 'Order on the balance sheet', type: 'number' },
    { name: 'code_prefix', label: 'Party code prefix', maxLength: 10, section: 'Numbering of party codes', hint: 'e.g. SD01 or SC' },
    { name: 'code_digits', label: 'Digits after the prefix', type: 'number', hint: '0 = no automatic codes' },
    { name: 'code_typed', label: 'Codes are typed by hand', type: 'checkbox' },
  ],
  blank: { nature: 'A', code: '', schedule: '', schedule_order: null, code_prefix: '', code_digits: 0, code_typed: false },
}

const DOC_TYPES = [
  { value: 'SO', label: 'Customer order' },
  { value: 'SI', label: 'Sales invoice' },
  { value: 'CN', label: 'Credit note' },
  { value: 'DN', label: 'Debit note' },
  { value: 'GE', label: 'Gate inward entry' },
  { value: 'JR', label: 'Job work receipt' },
  { value: 'PO', label: 'Purchase / job order' },
  { value: 'MR', label: 'Material receipt (MRN)' },
  { value: 'PB', label: 'Purchase bill' },
  { value: 'PK', label: 'Packing list' },
  { value: 'CV', label: 'Cash voucher' },
  { value: 'BV', label: 'Bank voucher' },
  { value: 'JV', label: 'Journal voucher' },
  { value: 'WO', label: 'Work order / production plan' },
  { value: 'PE', label: 'Production entry' },
]

const series: MasterConfig<NumberSeries> = {
  title: 'Number series',
  code: 'S1027',
  endpoint: '/number-series/',
  perm: 'core.numberseries',
  paginated: false,
  columns: [
    { key: 'document', label: 'Document', width: 190, filter: { options: DOC_TYPES }, render: (r) => r.doc_type_display },
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code },
    { key: 'name', label: 'Name', width: 200, filter: 'text', render: (r) => r.name },
    { key: 'year', label: 'Year', width: 100, filter: 'text', render: (r) => r.financial_year_name },
    { key: 'reset', label: 'Restarts', width: 120, render: (r) => r.reset_period_display ?? '' },
    { key: 'next', label: 'Next number', width: 150, text: (r) => r.preview, render: (r) => <code className="font-mono text-paragraph-xs">{r.preview}</code> },
    { key: 'default', label: 'Default', width: 90, filter: YES_NO, render: (r) => (r.is_default ? 'Yes' : '') },
  ],
  fields: [
    { name: 'doc_type', label: 'Document type', type: 'select', options: DOC_TYPES, readOnlyOnEdit: true },
    { name: 'financial_year', label: 'Financial year', type: 'lookup', endpoint: '/financial-years/', display: (f: { name: string }) => f.name, readOnlyOnEdit: true },
    { name: 'code', label: 'Code', maxLength: 10 },
    { name: 'name', label: 'Name' },
    { name: 'prefix', label: 'Prefix', hint: 'Letters, digits, / and - only; total number at most 16 characters', maxLength: 12 },
    { name: 'next_number', label: 'Next number', type: 'number' },
    { name: 'padding', label: 'Digits', type: 'number' },
    {
      name: 'reset_period', label: 'Numbering starts again', type: 'select',
      options: [{ value: 'Y', label: 'Every financial year' }, { value: 'M', label: 'Every month' }, { value: 'D', label: 'Every day' }],
      hint: 'Monthly adds the month after the prefix (P4/06/0001), daily the day and month (P3/1705/0001), so numbers never repeat in the year',
    },
    { name: 'gstin', label: 'Only for GSTIN', maxLength: 15, hint: "Empty = any. Set it when a plant has its own GSTIN: GST wants a separate number run per GSTIN" },
    { name: 'book_ledger', label: 'Fixed cash / bank ledger', type: 'lookup', endpoint: '/accounts/ledgers/',
      display: (l: { code: string; name: string }) => `${l.code} - ${l.name}`,
      hint: 'Vouchers of this series always use this account (CMC: B1 = SBI current account)' },
    { name: 'entry_mode', label: 'Voucher entry', type: 'select',
      options: [{ value: 'S', label: 'Single entry (cash / bank line added by itself)' }, { value: 'D', label: 'Double entry (both sides shown)' }] },
    { name: 'default_location', label: 'Default store', type: 'lookup', endpoint: '/masters/locations/', display: (l: Location) => `${l.code} - ${l.name}`,
      hint: 'Filled in on new documents of this series (e.g. the store a debit note takes goods into)' },
    { name: 'default_rack', label: 'Default rack', type: 'lookup', endpoint: '/masters/racks/', display: (r: Rack) => `${r.location_code} / ${r.code}`,
      hint: 'A rack of the default store' },
    { name: 'default_department', label: 'Default department', type: 'lookup', endpoint: '/masters/departments/', display: (d: Department) => `${d.code} - ${d.name}` },
    { name: 'approver', label: 'Only this user authorises', type: 'lookup', endpoint: '/users/', display: (u: { username: string; first_name?: string; last_name?: string }) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username,
      hint: 'Empty = anyone with the right to authorise' },
    { name: 'is_default', label: 'Default for this document type', type: 'checkbox' },
    { name: 'no_back_date', label: "No back dates: a new document can't be dated before the latest one", type: 'checkbox' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { gstin: '', book_ledger: null, entry_mode: 'S', default_location: null, default_rack: null, default_department: null, approver: null, doc_type: 'SI', reset_period: 'Y', next_number: 1, padding: 4, is_default: false, is_active: true, prefix: '', financial_year: null },
}

const years: MasterConfig<any> = {
  title: 'Financial years & date locking',
  code: 'S9020',
  endpoint: '/financial-years/',
  perm: 'core.financialyear',
  paginated: false,
  columns: [
    { key: 'name', label: 'Year', width: 110, filter: 'text', render: (r) => r.name },
    { key: 'start', label: 'From', width: 120, filter: 'date', render: (r) => date(r.start_date) },
    { key: 'end', label: 'To', width: 120, filter: 'date', render: (r) => date(r.end_date) },
    { key: 'locked', label: 'Locked up to', width: 130, filter: 'date', render: (r) => date(r.locked_until) || '—' },
    { key: 'closed', label: 'Closed', width: 90, filter: YES_NO, render: (r) => (r.is_closed ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'name', label: 'Name', hint: 'e.g. 2027-28', maxLength: 9 },
    { name: 'start_date', label: 'Start date', type: 'date' },
    { name: 'end_date', label: 'End date', type: 'date' },
    { name: 'locked_until', label: 'Lock entries up to', type: 'date', hint: 'No document dated on or before this can be created or changed' },
    { name: 'is_closed', label: 'Year closed', type: 'checkbox' },
  ],
  blank: { is_closed: false, locked_until: null },
}

export const PartiesScreen = () => <MasterScreen config={parties} />
export function useGroupSettings() {
  return useQuery({ queryKey: ['/group-settings'], queryFn: () => api<GroupSettings>('/group-settings/'), staleTime: 60_000 })
}

/** The unit ticks of an item when the organisation shares one item list (STK-04). This unit is always ticked (to take
 * the item off this unit, delete it here); units the user does not work in show their tick but can't be changed. */
function UnitTicks({ form, set, settings }: { form: Record<string, any>; set: (patch: Record<string, unknown>) => void; settings: GroupSettings }) {
  const { company } = useSession()
  const ticked: number[] = form.units ?? (company ? [company.id] : [])
  const toggle = (id: number, on: boolean) => set({ units: on ? [...new Set([...ticked, id])] : ticked.filter((u) => u !== id) })
  return (
    <div className="mt-6 border-t border-stroke-soft-200 pt-5">
      <h3 className="m-0 mb-1 text-label-md text-text-strong-950">Used in units</h3>
      <HintText className="mb-3">
        One item list for the group. Ticking a unit adds the item to its list; unticking takes it off (only while that unit
        has no entries for it). Name, unit, HSN, rate and the other details stay the same in every unit; store, rack,
        department, reorder level and active are each unit&apos;s own.
      </HintText>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {settings.units.map((u) => (
          <Checkbox key={u.id} label={`${u.code} - ${u.name}`} checked={u.id === company?.id || ticked.includes(u.id)}
            disabled={u.id === company?.id || !u.may_use} onChange={(on) => toggle(u.id, on)} />
        ))}
      </div>
    </div>
  )
}

export function ItemsScreen() {
  const settings = useGroupSettings()
  const shared = settings.data?.shared_item_list ? settings.data : null
  const config = useMemo<MasterConfig<Item>>(() => {
    if (!shared) return items
    const code = (id: number) => shared.units.find((u) => u.id === id)?.code ?? String(id)
    const options = shared.units.flatMap((u) => [
      { value: String(u.id), label: `Ticked for ${u.code}` }, { value: `!${u.id}`, label: `Not ticked for ${u.code}` }])
    return {
      ...items,
      columns: [...items.columns, {
        key: 'units', label: 'Units', width: 130, filter: { options },
        text: (r: Item) => (r.units ?? []).map(code).join(', '), render: (r: Item) => (r.units ?? []).map(code).join(', '),
      }],
      extra: (form, set, error) => (
        <>
          {items.extra?.(form, set, error)}
          <UnitTicks form={form} set={set} settings={shared} />
        </>
      ),
    }
  }, [shared])
  return <MasterScreen config={config} />
}
export const ItemGroupScreen = () => <MasterScreen config={itemGroups} />
export const HsnScreen = () => <MasterScreen config={hsn} />
export const RateListScreen = () => <MasterScreen config={rateList} />
export const UomScreen = () => <MasterScreen config={uoms} />
export const LocationScreen = () => <MasterScreen config={locations} />
export const DepartmentScreen = () => <MasterScreen config={departments} />
export const RackScreen = () => <MasterScreen config={racks} />
export const PlantScreen = () => <MasterScreen config={plants} />

const transporters: MasterConfig<Transporter> = {
  title: 'Transporter Master',
  code: 'S1004',
  endpoint: '/masters/transporters/',
  perm: 'masters.transporter',
  columns: [
    { key: 'code', label: 'Code', width: 100, filter: 'text', render: (r) => r.code, strong: true },
    { key: 'name', label: 'Name', width: 240, filter: 'text', render: (r) => r.name },
    { key: 'transporter_id', label: 'GSTIN / ID', width: 170, filter: 'text', text: (r) => r.transporter_id,
      render: (r) => <span className="font-mono text-paragraph-xs">{r.transporter_id}</span> },
    { key: 'phone', label: 'Phone', width: 130, filter: 'text', render: (r) => r.phone },
    { key: 'active', label: 'Active', width: 90, filter: YES_NO, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 10 },
    { name: 'name', label: 'Name' },
    { name: 'transporter_id', label: 'GSTIN / transporter ID', maxLength: 15, hint: '15 letters and digits. Goes on the e-way bill so the transporter can add the vehicle' },
    { name: 'phone', label: 'Phone', maxLength: 20 },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { is_active: true, transporter_id: '', phone: '' },
}

const vehicles: MasterConfig<Vehicle> = {
  title: 'Vehicle Master',
  code: 'S1005',
  endpoint: '/masters/vehicles/',
  perm: 'masters.vehicle',
  columns: [
    { key: 'vehicle_no', label: 'Vehicle no.', width: 140, filter: 'text', text: (r) => r.vehicle_no, render: (r) => <span className="font-mono">{r.vehicle_no}</span>, strong: true },
    { key: 'transporter', label: 'Transporter', width: 220, filter: 'text', text: (r) => r.transporter_name || 'Own vehicle',
      render: (r) => r.transporter_name || <span className="text-text-soft-400">Own vehicle</span> },
    { key: 'transporter_id', label: 'Transporter GSTIN / ID', width: 180, filter: 'text', text: (r) => r.transporter_gstin,
      render: (r) => <span className="font-mono text-paragraph-xs">{r.transporter_gstin}</span> },
    { key: 'driver', label: 'Driver', width: 200, filter: 'text', render: (r) => [r.driver_name, r.driver_mobile].filter(Boolean).join(' · ') },
    { key: 'type', label: 'Type', width: 140, filter: { options: [{ value: 'R', label: 'Regular' }, { value: 'O', label: 'Over dimensional' }] },
      render: (r) => (r.vehicle_type === 'O' ? 'Over dimensional' : 'Regular') },
    { key: 'active', label: 'Active', width: 90, filter: YES_NO, render: (r) => (r.is_active ? 'Yes' : 'No') },
  ],
  fields: [
    { name: 'vehicle_no', label: 'Vehicle no.', maxLength: 15, hint: 'e.g. HR55AB1234. On a bill, typing the last digits finds it' },
    { name: 'vehicle_type', label: 'Type', type: 'select', options: [{ value: 'R', label: 'Regular' }, { value: 'O', label: 'Over dimensional cargo' }] },
    { name: 'transporter', label: 'Transporter', type: 'lookup', endpoint: '/masters/transporters/', display: (t: Transporter) => `${t.code} - ${t.name}`, hint: 'Empty for our own vehicle' },
    { name: 'driver_name', label: 'Driver name', maxLength: 100 },
    { name: 'driver_mobile', label: 'Driver mobile', maxLength: 10 },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { is_active: true, vehicle_type: 'R', transporter: null, driver_name: '', driver_mobile: '' },
}

export const TransporterScreen = () => <MasterScreen config={transporters} />
export const VehicleScreen = () => <MasterScreen config={vehicles} />
export const LedgerScreen = () => <MasterScreen config={ledgers} />
export const AccountGroupScreen = () => <MasterScreen config={accountGroups} />
export const SeriesScreen = () => <MasterScreen config={series} />
export const YearsScreen = () => <><MasterScreen config={years} /><NextYearCard /></>
