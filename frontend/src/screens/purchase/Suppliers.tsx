import {
  RiAddLine, RiArrowLeftLine, RiBankLine, RiBuilding2Line, RiCheckboxCircleLine, RiCloseCircleLine, RiContactsLine, RiDeleteBinLine,
  RiDownload2Line, RiEyeLine, RiFileExcel2Line, RiFileList3Line, RiForbidLine, RiMapPinLine, RiPercentLine, RiSaveLine, RiUpload2Line,
} from '@remixicon/react'
import { PincodeWarning } from '../../components/PincodeWarning'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, downloadFile, openFile, qs, type Page } from '../../api/client'
import type { NamedRow, Party, TdsSection } from '../../api/types'
import { useSession } from '../../auth/session'
import { CardList, ListCard, useLoadMore } from '../../components/CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn } from '../../components/DataGrid'
import { useStates } from '../../components/MasterScreen'
import { useIsPhone } from '../../platform/screen'
import {
  Button, ButtonLink, Card, Checkbox, ErrorBanner, Facts, Field, fieldError, FormGrid, IconButton, Loading, Modal,
  Notice, PageHeader, Select, StatusBadge, Table, Td, TextArea, TextInput, Th, Tr, useDebounced,
} from '../../components/ui'
import { dateTime } from '../../format'
import { PhoneFilters } from './common'
import { UnitTag } from '../../components/UnitTag'

const ORG_TYPES = [
  { value: 'PUB', label: 'Public Ltd.' }, { value: 'PVT', label: 'Pvt. Ltd.' }, { value: 'PART', label: 'Partnership' },
  { value: 'LLP', label: 'LLP' }, { value: 'PROP', label: 'Proprietorship' }, { value: 'OTH', label: 'Other' },
]
const SUPPLIER_TYPES = [
  { value: 'MFR', label: 'Manufacturer' }, { value: 'TRD', label: 'Trader' }, { value: 'D1', label: '1st stage dealer' },
  { value: 'D2', label: '2nd stage dealer' }, { value: 'SRV', label: 'Service provider' }, { value: 'CNS', label: 'Consignee' },
  { value: 'OTH', label: 'Others' },
]
const MSME = [{ value: 'MICRO', label: 'Micro' }, { value: 'SMALL', label: 'Small' }, { value: 'MEDIUM', label: 'Medium' }]
const REGISTRATION = [
  { value: 'REG', label: 'Registered (regular)' }, { value: 'COM', label: 'Composition' }, { value: 'URP', label: 'Unregistered' },
  { value: 'SEZ', label: 'SEZ unit / developer' }, { value: 'OVS', label: 'Overseas' },
]
const APPROVAL = [
  { value: 'P', label: 'Pending approval' }, { value: 'A', label: 'Approved' }, { value: 'R', label: 'Not approved' }, { value: 'B', label: 'Blocked' },
]
const DOC_KINDS = [
  { value: 'FORM', label: 'Vendor registration form' }, { value: 'CHQ', label: 'Cancelled cheque' }, { value: 'GST', label: 'GST certificate' },
  { value: 'PAN', label: 'PAN card' }, { value: 'MSME', label: 'MSME / Udyam certificate' }, { value: 'QC', label: 'Quality certificate' },
  { value: 'AGR', label: 'Agreement' }, { value: 'OTH', label: 'Other' },
]
/** Approval status → badge colour key. */
const BADGE: Record<string, string> = { P: 'PENDING', A: 'A', R: 'FAILED', B: 'X' }
const IMPORT_KEY = 'supplier-import'

function useLists() {
  const groups = useQuery({ queryKey: ['/masters/supplier-groups'], queryFn: () => api<NamedRow[]>('/masters/supplier-groups/?is_active=true') })
  const categories = useQuery({ queryKey: ['/masters/party-categories'], queryFn: () => api<NamedRow[]>('/masters/party-categories/?is_active=true') })
  return {
    groups: (groups.data ?? []).map((g) => ({ value: g.id, label: g.name })),
    categories: (categories.data ?? []).map((c) => ({ value: c.id, label: c.name })),
  }
}

/** Read a filled PUR-F-01 and open a new supplier with its details: a hidden file box the grid's Import action clicks. */
function useImport() {
  const navigate = useNavigate()
  const input = useRef<HTMLInputElement>(null)
  const read = useMutation({
    mutationFn: (file: File) => {
      const data = new FormData()
      data.append('file', file)
      return api<{ fields: Partial<Party>; warnings: string[] }>('/masters/parties/import-vendor-form/', { method: 'POST', body: data })
    },
    onSuccess: (res, file) => {
      sessionStorage.setItem(IMPORT_KEY, JSON.stringify({ ...res, filename: file.name }))
      navigate('/purchase/suppliers/new?import=1')
    },
  })
  const box = <input ref={input} type="file" accept=".xlsx" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) read.mutate(f); e.target.value = '' }} />
  return { box, read, pick: () => input.current?.click() }
}

const MSME_OPTIONS = [{ value: '=', label: 'Not MSME' }, ...MSME]

const SUPPLIER_COLUMNS: GridColumn<Party>[] = [
  { key: 'code', label: 'Code', width: 120, fixed: true, filter: 'text',
    text: (r) => r.code, cell: (r) => <span className="font-medium text-text-strong-950">{r.code}<UnitTag row={r} className="ml-1.5" /></span> },
  { key: 'name', label: 'Name', width: 260, filter: 'text', text: (r) => r.name, cell: (r) => <span title={r.name}>{r.name}</span> },
  { key: 'group', label: 'Group', width: 180, filter: 'text', text: (r) => r.supplier_group_name, cell: (r) => <span className="text-text-sub-600">{r.supplier_group_name}</span> },
  { key: 'category', label: 'Category', width: 160, filter: 'text', text: (r) => r.category_name, cell: (r) => <span className="text-text-sub-600">{r.category_name}</span> },
  { key: 'gstin', label: 'GSTIN', width: 160, filter: 'text', text: (r) => r.gstin || r.registration_display,
    cell: (r) => <span className="font-mono text-paragraph-xs">{r.gstin || r.registration_display}</span> },
  { key: 'msme', label: 'MSME', width: 100, filter: { options: MSME_OPTIONS }, text: (r) => r.msme ?? '',
    cell: (r) => <span className="capitalize text-text-sub-600">{r.msme?.toLowerCase()}</span> },
  { key: 'credit_days', label: 'Credit days', width: 110, align: 'right', filter: 'number', text: (r) => r.credit_days ?? 0, cell: (r) => r.credit_days || 'Advance' },
  { key: 'approval', label: 'Approval', width: 150, filter: { options: APPROVAL }, text: (r) => r.approval_status_display ?? '',
    cell: (r) => <StatusBadge status={BADGE[r.approval_status ?? 'A']} label={r.approval_status_display} /> },
]

export function SupplierList() {
  return useIsPhone() ? <SupplierListPhone /> : <SupplierListGrid />
}

function SupplierListGrid() {
  const navigate = useNavigate()
  const { can } = useSession()
  const lists = useLists()
  const imp = useImport()
  const grid = useGrid(SUPPLIER_COLUMNS, { group: '' })
  const { f, page, size } = grid
  const { group } = f.applied
  const fetchPage = (p: number, n: number) =>
    api<Page<Party>>(`/masters/parties/${qs({ ...grid.params, group: undefined, supplier: 'true', supplier_group: group, page: p, page_size: n })}`, { allUnits: true })
  const list = useQuery({
    queryKey: ['/masters/parties', 'suppliers', grid.params, page, size],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const actions: GridAction[] = [
    { label: 'Blank vendor form', icon: RiFileExcel2Line, onClick: () => void downloadFile('/masters/parties/vendor-form/', 'Vendor-registration-form.xlsx') },
    ...(can('masters.add_party') ? [
      { label: imp.read.isPending ? 'Reading…' : 'Import filled form', icon: RiUpload2Line, disabled: imp.read.isPending, onClick: imp.pick },
      { label: 'New supplier', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => navigate('/purchase/suppliers/new') },
    ] : []),
  ]
  const groupName = lists.groups.find((g) => String(g.value) === group)?.label
  return (
    <div>
      <PageHeader title="Suppliers" code="S1014S" icon={RiBuilding2Line} description="Vendor master: registration form PUR-F-01, bank details, documents and approval." />
      {imp.box}
      <ErrorBanner error={imp.read.error} />
      <DataGrid listKey="purchase-suppliers" title="Suppliers" grid={grid} fetchPage={fetchPage} data={list.data} loading={list.isFetching} error={list.error}
        rowKey={(r) => r.id} onOpen={(r) => navigate(`/purchase/suppliers/${r.id}`)} actions={actions} noun="suppliers"
        onRefresh={() => void list.refetch()}
        summary={groupName ? <>Group <b className="font-medium text-text-strong-950">{groupName}</b></> : 'All groups'}
        empty="No suppliers found."
        toolbar={<Select aria-label="Group" className="w-80" value={f.draft.group} placeholder="All groups" options={lists.groups} onChange={(v) => f.apply({ group: String(v ?? '') })} />} />
    </div>
  )
}

/** On a phone: the list as cards that load 30 at a time. */
function SupplierListPhone() {
  const navigate = useNavigate()
  const { can } = useSession()
  const lists = useLists()
  const [search, setSearch] = useState('')
  const [approval, setApproval] = useState('')
  const [group, setGroup] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<Party>('/masters/parties/', { supplier: 'true', search: debounced, approval_status: approval, supplier_group: group }, true)
  return (
    <div>
      <PageHeader title="Suppliers" code="S1014S" icon={RiBuilding2Line} description="Vendor master: registration form PUR-F-01, bank details, documents and approval.">
        {can('masters.add_party') && <ButtonLink tone="primary" icon={RiAddLine} to="/purchase/suppliers/new">New supplier</ButtonLink>}
      </PageHeader>
      <PhoneFilters search={search} onSearch={setSearch} placeholder="Code, name, GSTIN, city"
        status={approval} onStatus={setApproval} statuses={APPROVAL} statusPlaceholder="Any approval">
        <Select aria-label="Group" className="w-full" value={group} placeholder="All groups" options={lists.groups} onChange={setGroup} />
      </PhoneFilters>
      <CardList list={cards} noun="suppliers" getKey={(r) => r.id} empty="No suppliers found." onOpen={(r) => navigate(`/purchase/suppliers/${r.id}`)}
        render={(r) => (
          <ListCard title={r.name} subtitle={[r.code, r.supplier_group_name].filter(Boolean).join(' · ')}
            meta={[r.gstin || r.registration_display, r.city, r.credit_days ? `${r.credit_days} days credit` : 'advance'].filter(Boolean).join(' · ')}
            status={<StatusBadge status={BADGE[r.approval_status ?? 'A']} label={r.approval_status_display} />} />
        )} />
    </div>
  )
}

type Form = Partial<Party>

const blank = (): Form => ({
  party_type: 'S', registration: 'REG', credit_days: 30, credit_limit: '0', is_active: true, addresses: [], state: null,
  code: '', name: '', gstin: '', pan: '', address1: '', address2: '', city: '', pincode: '', contact_person: '', phone: '', email: '',
  vendor_code: '', organisation_type: '', organisation_other: '', msme: '', udyam_no: '', landline: '', website: '',
  contact_designation: '', contact2_name: '', contact2_designation: '', contact2_phone: '', contact2_email: '',
  factory_address1: '', factory_address2: '', factory_city: '', factory_state: null, factory_pincode: '', quality_certification: '',
  bank_account_name: '', bank_account_no: '', bank_name: '', bank_branch: '', bank_ifsc: '', supplier_group: null, category: null,
  tds_applicable: false, tds_section: null, tds_rate: null, tds_deductee: '',
  print_name: '', district: '', cin: '', iec: '', contact3_name: '', contact3_phone: '', contact3_email: '',
  supplier_type: '', lead_days: 0, fax: '', bank_micr: '', gst_registered_on: null,
})

const DEDUCTEE = [{ value: 'C', label: 'Company' }, { value: 'N', label: 'Individual / firm / other' }]

/** TDS sections of the working unit (194C, 194J ...), seeded on first use. */
export function useTdsSections() {
  return useQuery({ queryKey: ['/accounts/tds-sections'], queryFn: () => api<TdsSection[]>('/accounts/tds-sections/', { oneUnit: true }), staleTime: 300_000 })
}

export function SupplierEditor() {
  const { id } = useParams()
  const isNew = id === 'new'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const states = useStates()
  const lists = useLists()
  const [form, setForm] = useState<Form>(blank)
  const [notice, setNotice] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const [importFile, setImportFile] = useState('')
  const [approving, setApproving] = useState(false)
  const sections = useTdsSections()

  const party = useQuery({ queryKey: ['/masters/parties', id], queryFn: () => api<Party>(`/masters/parties/${id}/`), enabled: !isNew })
  useEffect(() => { if (party.data) setForm({ ...party.data }) }, [party.data])
  // Details read from an imported vendor form
  useEffect(() => {
    if (!isNew) return
    const raw = sessionStorage.getItem(IMPORT_KEY)
    if (!raw) return
    sessionStorage.removeItem(IMPORT_KEY)
    const data = JSON.parse(raw) as { fields: Form; warnings: string[]; filename: string }
    setForm((f) => ({ ...f, ...data.fields }))
    setWarnings(data.warnings)
    setImportFile(data.filename)
  }, [isNew])

  const editable = isNew ? can('masters.add_party') : can('masters.change_party')
  const set = (patch: Form) => setForm((f) => ({ ...f, ...patch }))
  const stateOptions = (states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))

  const save = useMutation({
    mutationFn: () => {
      const { documents: _d, ...body } = form
      return isNew ? api<Party>('/masters/parties/', { method: 'POST', json: body }) : api<Party>(`/masters/parties/${id}/`, { method: 'PUT', json: body })
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(['/masters/parties', String(saved.id)], saved)
      void queryClient.invalidateQueries({ queryKey: ['/masters/parties'] })
      setNotice(isNew ? `Supplier ${saved.code} saved. It waits for approval by the purchase head.` : 'Saved.')
      setWarnings([])
      if (isNew) navigate(`/purchase/suppliers/${saved.id}`, { replace: true })
    },
  })

  if (!isNew && party.isLoading) return <Loading />
  const err = save.error
  const p = party.data
  const f = (name: keyof Party) => fieldError(err, name)

  return (
    <div>
      <PageHeader title={isNew ? 'New supplier' : `${p?.code} - ${p?.name}`} code="S1014S" icon={RiBuilding2Line}
        description="Details as on the vendor registration form PUR-F-01."
        badge={p ? <StatusBadge status={BADGE[p.approval_status ?? 'A']} label={p.approval_status_display} /> : undefined}>
        <ButtonLink icon={RiArrowLeftLine} to="/purchase/suppliers">List</ButtonLink>
        {p && <Button icon={RiDownload2Line} onClick={() => void downloadFile(`/masters/parties/vendor-form/?party=${p.id}`, `Vendor-registration-${p.code}.xlsx`)}>Download filled form</Button>}
        {p && can('masters.approve_party') && <Button icon={RiCheckboxCircleLine} onClick={() => setApproving(true)}>Approval</Button>}
        {editable && <Button tone="primary" icon={RiSaveLine} onClick={() => { setNotice(''); save.mutate() }} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
      </PageHeader>
      <ErrorBanner error={err} />
      {notice && !err && <Notice tone="success">{notice}</Notice>}
      {importFile && (
        <Notice tone="warning">
          Filled in from {importFile}. Check the details and press Save; then attach the form under Documents.
          {warnings.length > 0 && <ul className="m-0 mt-1 pl-5">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </Notice>
      )}
      {p?.approval_status === 'B' || p?.approval_status === 'R' ? <Notice tone="warning">{p.approval_status_display}: {p.approval_remarks}. Purchase orders to this supplier can't be authorised.</Notice> : null}

      <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
        <Card title="Company" icon={RiBuilding2Line}>
          <FormGrid>
            <Field label="Code" required error={f('code')}><TextInput value={form.code} maxLength={20} onChange={(v) => set({ code: v.toUpperCase() })} /></Field>
            <Field label="Name of supplier" required wide error={f('name')}><TextInput value={form.name} maxLength={200} onChange={(v) => set({ name: v })} /></Field>
            <Field label="Name on prints" wide error={f('print_name')} hint="Printed on purchase orders instead of the name; empty = the name"><TextInput value={form.print_name} maxLength={200} onChange={(v) => set({ print_name: v })} /></Field>
            <Field label="Type"><Select value={form.party_type ?? 'S'} options={[{ value: 'S', label: 'Supplier' }, { value: 'B', label: 'Customer and supplier' }]} onChange={(v) => set({ party_type: v as 'S' | 'B' })} /></Field>
            <Field label="Supplier group" error={f('supplier_group')}><Select value={form.supplier_group ?? ''} placeholder="Choose" options={lists.groups} onChange={(v) => set({ supplier_group: v ? Number(v) : null })} /></Field>
            <Field label="Category" error={f('category')}><Select value={form.category ?? ''} placeholder="Choose" options={lists.categories} onChange={(v) => set({ category: v ? Number(v) : null })} /></Field>
            <Field label="Supplier type" error={f('supplier_type')}><Select value={form.supplier_type ?? ''} placeholder="Choose" options={SUPPLIER_TYPES} onChange={(v) => set({ supplier_type: v as Party['supplier_type'] })} /></Field>
            <Field label="Lead time (days)" error={f('lead_days')} hint="Usual delivery time; 0 = not set"><TextInput type="number" value={String(form.lead_days ?? 0)} onChange={(v) => set({ lead_days: Number(v) || 0 })} /></Field>
            <Field label="Type of organisation"><Select value={form.organisation_type ?? ''} placeholder="Choose" options={ORG_TYPES} onChange={(v) => set({ organisation_type: v as Party['organisation_type'] })} /></Field>
            {form.organisation_type === 'OTH' && <Field label="Other (say what)" error={f('organisation_other')}><TextInput value={form.organisation_other} maxLength={60} onChange={(v) => set({ organisation_other: v })} /></Field>}
            <Field label="GST registration" error={f('registration')}><Select value={form.registration ?? 'REG'} options={REGISTRATION} onChange={(v) => set({ registration: v as Party['registration'] })} /></Field>
            <Field label="GSTIN" error={f('gstin')}><TextInput value={form.gstin} maxLength={15} onChange={(v) => set({ gstin: v.toUpperCase(), pan: form.pan || (v.length === 15 ? v.slice(2, 12).toUpperCase() : '') })} /></Field>
            <Field label="PAN" error={f('pan')}><TextInput value={form.pan} maxLength={10} onChange={(v) => set({ pan: v.toUpperCase() })} /></Field>
            <Field label="CIN" error={f('cin')} hint="Corporate identity number (companies)"><TextInput value={form.cin} maxLength={21} onChange={(v) => set({ cin: v.toUpperCase() })} /></Field>
            <Field label="IEC" error={f('iec')} hint="Import export code"><TextInput value={form.iec} maxLength={10} onChange={(v) => set({ iec: v.toUpperCase() })} /></Field>
            <Field label="GST registration date" error={f('gst_registered_on')}><TextInput type="date" value={form.gst_registered_on ?? ''} onChange={(v) => set({ gst_registered_on: v || null })} /></Field>
            <Field label="MSME"><Select value={form.msme ?? ''} placeholder="Not MSME" options={MSME} onChange={(v) => set({ msme: v as Party['msme'] })} /></Field>
            {form.msme && <Field label="Udyam registration no." error={f('udyam_no')} hint="MSME bills must be paid within 45 days"><TextInput value={form.udyam_no} maxLength={19} onChange={(v) => set({ udyam_no: v.toUpperCase() })} /></Field>}
            <Field label="Payment credit (days)" hint="0 = advance" error={f('credit_days')}><TextInput type="number" align="right" value={form.credit_days || ''} placeholder="0" onChange={(v) => set({ credit_days: Number(v) || 0 })} /></Field>
            <Field label="Quality certification" wide hint="E.g. ISO 9001:2015, IATF 16949"><TextInput value={form.quality_certification} maxLength={200} onChange={(v) => set({ quality_certification: v })} /></Field>
            <Field label="Website"><TextInput value={form.website} maxLength={100} onChange={(v) => set({ website: v })} /></Field>
            <div className="flex items-end pb-1.5"><Checkbox label="Active" checked={Boolean(form.is_active)} onChange={(v) => set({ is_active: v })} /></div>
          </FormGrid>
        </Card>

        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="Communication & billing address" icon={RiMapPinLine}>
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Address line 1" wide required error={f('address1')}><TextInput value={form.address1} maxLength={100} onChange={(v) => set({ address1: v })} /></Field>
              <Field label="Address line 2" wide><TextInput value={form.address2} maxLength={100} onChange={(v) => set({ address2: v })} /></Field>
              <Field label="City" required error={f('city')}><TextInput value={form.city} maxLength={60} onChange={(v) => set({ city: v })} /></Field>
              <Field label="District" error={f('district')}><TextInput value={form.district} maxLength={60} onChange={(v) => set({ district: v })} /></Field>
              <Field label="PIN code" error={f('pincode')}><TextInput value={form.pincode} maxLength={6} onChange={(v) => set({ pincode: v })} /></Field>
              <Field label="State" required error={f('state')}><Select value={form.state ?? ''} placeholder="Choose" options={stateOptions} onChange={(v) => set({ state: v ? Number(v) : null })} /></Field>
              <PincodeWarning pincode={form.pincode} state={form.state} />
              <Field label="Landline"><TextInput value={form.landline} maxLength={20} onChange={(v) => set({ landline: v })} /></Field>
              <Field label="Fax / other phone" error={f('fax')}><TextInput value={form.fax} maxLength={30} onChange={(v) => set({ fax: v })} /></Field>
            </FormGrid>
          </Card>
          <Card title="Factory address" icon={RiMapPinLine} description="Leave blank when it is the same as the billing address">
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Address line 1" wide><TextInput value={form.factory_address1} maxLength={100} onChange={(v) => set({ factory_address1: v })} /></Field>
              <Field label="Address line 2" wide><TextInput value={form.factory_address2} maxLength={100} onChange={(v) => set({ factory_address2: v })} /></Field>
              <Field label="City"><TextInput value={form.factory_city} maxLength={60} onChange={(v) => set({ factory_city: v })} /></Field>
              <Field label="PIN code" error={f('factory_pincode')}><TextInput value={form.factory_pincode} maxLength={6} onChange={(v) => set({ factory_pincode: v })} /></Field>
              <Field label="State"><Select value={form.factory_state ?? ''} placeholder="Same" options={stateOptions} onChange={(v) => set({ factory_state: v ? Number(v) : null })} /></Field>
              <PincodeWarning pincode={form.factory_pincode} state={form.factory_state} />
            </FormGrid>
          </Card>
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="Contact persons" icon={RiContactsLine}>
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Contact 1 name"><TextInput value={form.contact_person} maxLength={100} onChange={(v) => set({ contact_person: v })} /></Field>
              <Field label="Designation"><TextInput value={form.contact_designation} maxLength={60} onChange={(v) => set({ contact_designation: v })} /></Field>
              <Field label="Contact no."><TextInput value={form.phone} maxLength={20} onChange={(v) => set({ phone: v })} /></Field>
              <Field label="Email" error={f('email')}><TextInput value={form.email} onChange={(v) => set({ email: v })} /></Field>
              <Field label="Contact 2 name"><TextInput value={form.contact2_name} maxLength={100} onChange={(v) => set({ contact2_name: v })} /></Field>
              <Field label="Designation"><TextInput value={form.contact2_designation} maxLength={60} onChange={(v) => set({ contact2_designation: v })} /></Field>
              <Field label="Contact no."><TextInput value={form.contact2_phone} maxLength={20} onChange={(v) => set({ contact2_phone: v })} /></Field>
              <Field label="Email" error={f('contact2_email')}><TextInput value={form.contact2_email} onChange={(v) => set({ contact2_email: v })} /></Field>
              <Field label="Contact 3 name"><TextInput value={form.contact3_name} maxLength={100} onChange={(v) => set({ contact3_name: v })} /></Field>
              <Field label="Contact no."><TextInput value={form.contact3_phone} maxLength={30} onChange={(v) => set({ contact3_phone: v })} /></Field>
              <Field label="Email" error={f('contact3_email')}><TextInput value={form.contact3_email} onChange={(v) => set({ contact3_email: v })} /></Field>
            </FormGrid>
          </Card>
          <Card title="TDS" icon={RiPercentLine} description="Fills in the TDS section and rate on this supplier's bills">
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <div className="flex items-end pb-1.5 sm:col-span-2"><Checkbox label="Deduct TDS on this supplier's bills" checked={Boolean(form.tds_applicable)} onChange={(v) => set({ tds_applicable: v })} /></div>
              <Field label="Section" error={f('tds_section')}>
                <Select value={form.tds_section ?? ''} placeholder="No section" onChange={(v) => set({ tds_section: v ? Number(v) : null })}
                  options={(sections.data ?? []).filter((x) => x.is_active || x.id === form.tds_section).map((x) => ({ value: x.id, label: `${x.code} - ${x.name}` }))} />
              </Field>
              <Field label="Deductee" error={f('tds_deductee')}><Select value={form.tds_deductee ?? ''} placeholder="From the PAN" options={DEDUCTEE} onChange={(v) => set({ tds_deductee: v as Party['tds_deductee'] })} /></Field>
              <Field label="Rate %" error={f('tds_rate')} hint="Blank = the section's rate (e.g. 1% individual, 2% company for 194C)">
                <TextInput type="number" step="any" align="right" value={form.tds_rate ?? ''} onChange={(v) => set({ tds_rate: v === '' ? null : v })} />
              </Field>
              {p?.tds_default_rate ? <Field label="New bills start with"><TextInput readOnly value={`${p.tds_section_code} @ ${Number(p.tds_default_rate)}%`} /></Field> : null}
            </FormGrid>
          </Card>
          <Card title="Bank details" icon={RiBankLine} description="Check against the cancelled cheque">
            <FormGrid className="lg:grid-cols-2 xl:grid-cols-2">
              <Field label="Account name" wide><TextInput value={form.bank_account_name} maxLength={100} onChange={(v) => set({ bank_account_name: v })} /></Field>
              <Field label="Account no." error={f('bank_account_no')}><TextInput value={form.bank_account_no} maxLength={20} onChange={(v) => set({ bank_account_no: v.replace(/\s/g, '') })} /></Field>
              <Field label="IFSC" error={f('bank_ifsc')}><TextInput value={form.bank_ifsc} maxLength={11} onChange={(v) => set({ bank_ifsc: v.toUpperCase() })} /></Field>
              <Field label="MICR" error={f('bank_micr')} hint="9 digits"><TextInput value={form.bank_micr} maxLength={9} onChange={(v) => set({ bank_micr: v.replace(/\D/g, '') })} /></Field>
              <Field label="Bank name"><TextInput value={form.bank_name} maxLength={100} onChange={(v) => set({ bank_name: v })} /></Field>
              <Field label="Branch"><TextInput value={form.bank_branch} maxLength={100} onChange={(v) => set({ bank_branch: v })} /></Field>
            </FormGrid>
          </Card>
        </div>
      </fieldset>

      {p && (
        <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
          <Card title="Approval" icon={RiCheckboxCircleLine} description="Page 2 of the vendor form, filled by purchase">
            <Facts items={[
              ['Status', p.approval_status_display],
              ['Registration no.', p.registration_no || '—'],
              ['Items approved', p.approved_items || '—'],
              ['Yearly audit', p.yearly_audit ? 'Required' : 'Not required'],
              ...(p.approval_remarks ? [['Remarks', p.approval_remarks] as [string, string]] : []),
              ...(p.approved_at ? [['Decided', `${p.approved_by_name}, ${dateTime(p.approved_at)}`] as [string, string]] : []),
            ]} />
          </Card>
          <Documents party={p} />
        </div>
      )}
      {approving && p && <ApproveDialog party={p} onClose={() => setApproving(false)} onDone={() => { setApproving(false); void queryClient.invalidateQueries({ queryKey: ['/masters/parties'] }) }} />}
    </div>
  )
}

function ApproveDialog({ party, onClose, onDone }: { party: Party; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    approval_status: party.approval_status === 'P' ? 'A' : party.approval_status ?? 'A', registration_no: party.registration_no ?? '',
    approved_items: party.approved_items ?? '', yearly_audit: Boolean(party.yearly_audit), approval_remarks: party.approval_remarks ?? '',
  })
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p })
  const m = useMutation({ mutationFn: () => api(`/masters/parties/${party.id}/approve/`, { method: 'POST', json: f }), onSuccess: onDone })
  const icon = f.approval_status === 'A' ? RiCheckboxCircleLine : f.approval_status === 'B' ? RiForbidLine : RiCloseCircleLine
  return (
    <Modal title={`Approval of ${party.name}`} icon={icon} onClose={onClose}
      description="Approve after the trial order and audit; block a supplier you must not buy from."
      footer={<><Button onClick={onClose}>Back</Button>
        <Button tone={f.approval_status === 'A' ? 'primary' : 'danger'} disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? 'Saving…' : 'Save decision'}</Button></>}>
      <ErrorBanner error={m.error} />
      <FormGrid>
        <Field label="Decision"><Select value={f.approval_status} options={APPROVAL} onChange={(v) => set({ approval_status: v as 'A' })} /></Field>
        <Field label="Supplier registration no." error={fieldError(m.error, 'registration_no')}><TextInput value={f.registration_no} maxLength={30} onChange={(v) => set({ registration_no: v })} /></Field>
        <Field label="Items approved from supplier" wide><TextArea value={f.approved_items} rows={2} onChange={(v) => set({ approved_items: v })} /></Field>
        <Field label="Remarks / reason" wide error={fieldError(m.error, 'approval_remarks')}><TextInput value={f.approval_remarks} maxLength={200} onChange={(v) => set({ approval_remarks: v })} /></Field>
        <div className="flex items-end pb-1.5"><Checkbox label="Yearly audit required" checked={f.yearly_audit} onChange={(v) => set({ yearly_audit: v })} /></div>
      </FormGrid>
    </Modal>
  )
}

function Documents({ party }: { party: Party }) {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState('FORM')
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['/masters/parties', String(party.id)] })
  const upload = useMutation({
    mutationFn: (file: File) => {
      const data = new FormData()
      data.append('file', file)
      data.append('kind', kind)
      return api(`/masters/parties/${party.id}/documents/`, { method: 'POST', body: data })
    },
    onSuccess: refresh,
  })
  const remove = useMutation({ mutationFn: (doc: number) => api(`/masters/parties/${party.id}/documents/${doc}/`, { method: 'DELETE' }), onSuccess: refresh })
  const docs = party.documents ?? []
  return (
    <Card title="Documents" icon={RiFileList3Line} description="Vendor form, cancelled cheque, GST, PAN, MSME and quality certificates">
      <ErrorBanner error={upload.error ?? remove.error} />
      {docs.length > 0 ? (
        <Table dense>
          <thead><tr><Th>Document</Th><Th>File</Th><Th>Added</Th><Th /></tr></thead>
          <tbody>
            {docs.map((d) => (
              <Tr key={d.id}>
                <Td strong>{d.kind_display}</Td>
                <Td className="max-w-[200px] truncate">{d.original_name}</Td>
                <Td muted className="whitespace-nowrap text-paragraph-xs">{dateTime(d.created_at)}{d.uploaded_by_name && ` · ${d.uploaded_by_name}`}</Td>
                <Td className="whitespace-nowrap">
                  <IconButton icon={RiEyeLine} label="Open" onClick={() => void openFile(`/masters/parties/${party.id}/documents/${d.id}/`)} />
                  {can('masters.delete_party') && <IconButton icon={RiDeleteBinLine} tone="danger" label="Remove" onClick={() => remove.mutate(d.id)} />}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : <p className="py-3 text-paragraph-sm text-text-sub-600">Nothing attached yet.</p>}
      {can('masters.change_party') && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select aria-label="Document type" className="w-64" value={kind} options={DOC_KINDS} onChange={setKind} />
          <input ref={input} type="file" hidden accept=".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.doc,.docx"
            onChange={(e) => { const file = e.target.files?.[0]; if (file) upload.mutate(file); e.target.value = '' }} />
          <Button size="xsmall" icon={RiUpload2Line} onClick={() => input.current?.click()} disabled={upload.isPending}>{upload.isPending ? 'Uploading…' : 'Attach file'}</Button>
        </div>
      )}
    </Card>
  )
}
