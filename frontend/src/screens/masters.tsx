import type { Hsn, HsnRate, Item, Location, NumberSeries, Party, PartyAddress, Plant, Transporter, Uom, Vehicle } from '../api/types'
import { MasterScreen, useStates, type MasterConfig } from '../components/MasterScreen'
import { RiAddLine, RiDeleteBinLine } from '@remixicon/react'
import { Button, Field, fieldError, HintText, IconButton, Select, StatusBadge, Table, Td, TextInput, Th, Tr } from '../components/ui'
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
    { label: 'Code', render: (r) => r.code },
    { label: 'Name', render: (r) => r.name },
    { label: 'GSTIN', render: (r) => r.gstin || <span className="text-text-soft-400">{r.registration_display}</span> },
    { label: 'City', render: (r) => r.city },
    { label: 'State', render: (r) => r.state_name },
    { label: 'Credit days', render: (r) => r.credit_days, align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 20, section: 'Customer' },
    { name: 'party_type', label: 'Type', type: 'select', options: [{ value: 'C', label: 'Customer' }, { value: 'S', label: 'Supplier' }, { value: 'B', label: 'Both' }] },
    { name: 'name', label: 'Name', wide: true },
    { name: 'registration', label: 'GST registration', type: 'select', options: REGISTRATION, section: 'GST' },
    { name: 'gstin', label: 'GSTIN', maxLength: 15, hint: 'PAN and state fill in from the GSTIN', derive: fromGstin },
    { name: 'pan', label: 'PAN', maxLength: 10 },
    { name: 'address1', label: 'Address', type: 'address', section: 'Billing address (as registered for GST)' },
    { name: 'city', label: 'City' },
    { name: 'state', label: 'State', type: 'state' },
    { name: 'pincode', label: 'PIN code', maxLength: 6 },
    { name: 'contact_person', label: 'Contact person', section: 'Contact' },
    { name: 'phone', label: 'Phone' },
    { name: 'email', label: 'Email', hint: 'Invoices are emailed here automatically' },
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
  extra: (form, set, error) => <AddressGrid rows={form.addresses ?? []} onChange={(addresses) => set({ addresses })} error={error} party={form} />,
}

const items: MasterConfig<Item> = {
  title: 'Items',
  code: 'S1009',
  endpoint: '/masters/items/',
  perm: 'masters.item',
  columns: [
    { label: 'Code', render: (r) => r.code },
    { label: 'Name', render: (r) => r.name },
    { label: 'Type', render: (r) => r.item_type_display },
    { label: 'Unit', render: (r) => r.uom_code },
    { label: 'HSN', render: (r) => r.hsn_code },
    { label: 'Sale rate', render: (r) => money(r.sale_rate), align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 30 },
    { name: 'name', label: 'Name', wide: true },
    {
      name: 'item_type', label: 'Type', type: 'select',
      options: [
        { value: 'FG', label: 'Finished goods' }, { value: 'SFG', label: 'Semi-finished' }, { value: 'RM', label: 'Raw material' },
        { value: 'CON', label: 'Consumable' }, { value: 'SCR', label: 'Scrap' }, { value: 'SRV', label: 'Service' },
      ],
    },
    { name: 'uom', label: 'Unit', type: 'lookup', endpoint: '/masters/uoms/', display: code },
    { name: 'hsn', label: 'HSN / SAC', type: 'lookup', endpoint: '/masters/hsn/', display: (h: Hsn) => `${h.code} - ${h.description} (${h.current_rate ?? '?'}%)` },
    { name: 'drawing_no', label: 'Drawing no.' },
    { name: 'sale_rate', label: 'Default sale rate (₹)', type: 'number' },
    { name: 'weight_kg', label: 'Weight per unit (kg)', type: 'number' },
    { name: 'pack_qty', label: 'Standard qty per packet / box', type: 'number' },
    { name: 'is_stocked', label: 'Maintain stock', type: 'checkbox' },
    { name: 'reorder_level', label: 'Reorder level (home screen warns below this)', type: 'number', hint: '0 = no warning' },
    { name: 'needs_inspection', label: 'Production needs QC inspection', type: 'checkbox' },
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
  blank: { item_type: 'FG', sale_rate: '0', weight_kg: '0', pack_qty: '0', is_stocked: true, reorder_level: '0', needs_inspection: false, plating_type: '', colour: '', is_active: true, uom: null, hsn: null },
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

const hsn: MasterConfig<Hsn> = {
  title: 'HSN / SAC codes',
  code: 'S1070',
  endpoint: '/masters/hsn/',
  perm: 'masters.hsn',
  columns: [
    { label: 'Code', render: (r) => r.code },
    { label: 'Description', render: (r) => r.description },
    { label: 'Kind', render: (r) => (r.is_service ? 'SAC (service)' : 'HSN (goods)') },
    { label: 'GST % today', render: (r) => (r.current_rate ? `${Number(r.current_rate)}%` : '—'), align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'HSN / SAC code', maxLength: 8, hint: '4, 6 or 8 digits' },
    { name: 'description', label: 'Description', wide: true },
    { name: 'is_service', label: 'Service (SAC)', type: 'checkbox' },
  ],
  blank: { is_service: false, rates: [{ effective_from: '2017-07-01', gst_rate: '18', cess_rate: '0' }] },
  extra: (form, set, error) => <RateGrid rows={form.rates ?? []} onChange={(rates) => set({ rates })} error={error} />,
}

const rateList: MasterConfig<any> = {
  title: 'Customer rate list',
  code: 'S5020',
  endpoint: '/masters/party-items/',
  perm: 'masters.partyitem',
  columns: [
    { label: 'Customer', render: (r) => r.party_name },
    { label: 'Item', render: (r) => `${r.item_code} - ${r.item_name}` },
    { label: 'Customer part no.', render: (r) => r.customer_item_code },
    { label: 'Rate', render: (r) => money(r.rate), align: 'right' },
    { label: 'Disc. %', render: (r) => Number(r.discount_pct), align: 'right' },
    { label: 'Valid from', render: (r) => date(r.valid_from) },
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
    { label: 'Code', render: (r) => r.code },
    { label: 'Name', render: (r) => r.name },
    { label: 'GST UQC', render: (r) => r.gst_uqc },
    { label: 'Decimals', render: (r) => r.decimals, align: 'right' },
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
    { label: 'Code', render: (r) => r.code, strong: true },
    { label: 'Name', render: (r) => r.name },
    { label: 'City', render: (r) => r.city },
    { label: 'State', render: (r) => r.state_name },
    { label: 'GSTIN', render: (r) => r.gstin ? <span className="font-mono text-paragraph-xs">{r.gstin}</span> : <span className="text-text-soft-400">Company's</span> },
    { label: 'Active', render: (r) => (r.is_active ? 'Yes' : 'No') },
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
}

const locations: MasterConfig<Location> = {
  title: 'Store / Location Master',
  code: 'S1003',
  endpoint: '/masters/locations/',
  perm: 'masters.location',
  columns: [
    { label: 'Code', render: (r) => r.code },
    { label: 'Name', render: (r) => r.name },
    { label: 'Plant', render: (r) => r.plant_code || <span className="text-text-soft-400">Registered office</span> },
    { label: 'Active', render: (r) => (r.is_active ? 'Yes' : 'No') },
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
}

const ledgers: MasterConfig<any> = {
  title: 'Ledger accounts',
  code: 'S1014L',
  endpoint: '/accounts/ledgers/',
  perm: 'accounts.ledgeraccount',
  columns: [
    { label: 'Code', render: (r) => r.code },
    { label: 'Name', render: (r) => r.name },
    { label: 'Group', render: (r) => r.group_name },
    { label: 'System', render: (r) => r.system_key || '' },
    { label: 'Opening (Dr +)', render: (r) => money(r.opening_balance), align: 'right' },
  ],
  fields: [
    { name: 'code', label: 'Code', maxLength: 20 },
    { name: 'name', label: 'Name', wide: true },
    { name: 'group', label: 'Group', type: 'lookup', endpoint: '/accounts/account-groups/', display: (g: { name: string }) => g.name },
    { name: 'opening_balance', label: 'Opening balance (debit positive)', type: 'number' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { opening_balance: '0', is_active: true, group: null },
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
    { label: 'Document', render: (r) => r.doc_type_display },
    { label: 'Code', render: (r) => r.code },
    { label: 'Name', render: (r) => r.name },
    { label: 'Year', render: (r) => r.financial_year_name },
    { label: 'Next number', render: (r) => <code className="font-mono text-paragraph-xs">{r.preview}</code> },
    { label: 'Default', render: (r) => (r.is_default ? 'Yes' : '') },
  ],
  fields: [
    { name: 'doc_type', label: 'Document type', type: 'select', options: DOC_TYPES, readOnlyOnEdit: true },
    { name: 'financial_year', label: 'Financial year', type: 'lookup', endpoint: '/financial-years/', display: (f: { name: string }) => f.name, readOnlyOnEdit: true },
    { name: 'code', label: 'Code', maxLength: 10 },
    { name: 'name', label: 'Name' },
    { name: 'prefix', label: 'Prefix', hint: 'Letters, digits, / and - only; total number at most 16 characters', maxLength: 12 },
    { name: 'next_number', label: 'Next number', type: 'number' },
    { name: 'padding', label: 'Digits', type: 'number' },
    { name: 'gstin', label: 'Only for GSTIN', maxLength: 15, hint: "Empty = any. Set it when a plant has its own GSTIN: GST wants a separate number run per GSTIN" },
    { name: 'is_default', label: 'Default for this document type', type: 'checkbox' },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
  ],
  blank: { gstin: '', doc_type: 'SI', next_number: 1, padding: 4, is_default: false, is_active: true, prefix: '', financial_year: null },
}

const years: MasterConfig<any> = {
  title: 'Financial years & date locking',
  code: 'S9020',
  endpoint: '/financial-years/',
  perm: 'core.financialyear',
  paginated: false,
  columns: [
    { label: 'Year', render: (r) => r.name },
    { label: 'From', render: (r) => date(r.start_date) },
    { label: 'To', render: (r) => date(r.end_date) },
    { label: 'Locked up to', render: (r) => date(r.locked_until) || '—' },
    { label: 'Closed', render: (r) => (r.is_closed ? 'Yes' : 'No') },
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
export const ItemsScreen = () => <MasterScreen config={items} />
export const HsnScreen = () => <MasterScreen config={hsn} />
export const RateListScreen = () => <MasterScreen config={rateList} />
export const UomScreen = () => <MasterScreen config={uoms} />
export const LocationScreen = () => <MasterScreen config={locations} />
export const PlantScreen = () => <MasterScreen config={plants} />

const transporters: MasterConfig<Transporter> = {
  title: 'Transporter Master',
  code: 'S1004',
  endpoint: '/masters/transporters/',
  perm: 'masters.transporter',
  columns: [
    { label: 'Code', render: (r) => r.code, strong: true },
    { label: 'Name', render: (r) => r.name },
    { label: 'GSTIN / ID', render: (r) => <span className="font-mono text-paragraph-xs">{r.transporter_id}</span> },
    { label: 'Phone', render: (r) => r.phone },
    { label: 'Active', render: (r) => (r.is_active ? 'Yes' : 'No') },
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
    { label: 'Vehicle no.', render: (r) => <span className="font-mono">{r.vehicle_no}</span>, strong: true },
    { label: 'Transporter', render: (r) => r.transporter_name || <span className="text-text-soft-400">Own vehicle</span> },
    { label: 'Transporter GSTIN / ID', render: (r) => <span className="font-mono text-paragraph-xs">{r.transporter_gstin}</span> },
    { label: 'Driver', render: (r) => [r.driver_name, r.driver_mobile].filter(Boolean).join(' · ') },
    { label: 'Type', render: (r) => (r.vehicle_type === 'O' ? 'Over dimensional' : 'Regular') },
    { label: 'Active', render: (r) => (r.is_active ? 'Yes' : 'No') },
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
export const SeriesScreen = () => <MasterScreen config={series} />
export const YearsScreen = () => <><MasterScreen config={years} /><NextYearCard /></>
