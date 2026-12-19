import { RiBuilding2Line, RiHistoryLine, RiSearchLine } from '@remixicon/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, qs, type Page } from '../api/client'
import type { AuditEntry, Company, DocumentRevision, FieldChange } from '../api/types'
import { useSession } from '../auth/session'
import { useStates } from '../components/MasterScreen'
import { PincodeWarning } from '../components/PincodeWarning'
import {
  Button, Card, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, Loading, Modal, Notice, PageHeader, Select, Table, Td, TextArea, TextButton, TextInput, Th, Tr,
  useDebounced,
} from '../components/ui'
import { dateTime } from '../format'
import { CardList, ListCard, useLoadMore } from '../components/CardList'
import { useIsPhone } from '../platform/screen'
import { GstinCard, PlanCard } from './admin/CompanyAccount'
import { BrandingCard } from './admin/Branding'
import { LoginNetworkCard } from './admin/LoginNetwork'

export { Login } from './auth/Login'

export { Dashboard } from './home/Dashboard'

/* -------------------------------------------------------- company settings */

export function CompanySettings() {
  const { company, refresh, can } = useSession()
  const states = useStates()
  const [form, setForm] = useState<Partial<Company>>({})
  useEffect(() => { if (company) setForm(company) }, [company])
  const save = useMutation({
    mutationFn: () => api<Company>(`/companies/${company!.id}/`, { method: 'PATCH', json: { ...form, financial_years: undefined } }),
    onSuccess: () => void refresh(),
  })
  const editable = can('core.change_company')
  const set = (patch: Partial<Company>) => setForm((f) => ({ ...f, ...patch }))
  const text = (name: keyof Company, label: string, extra: { wide?: boolean; hint?: string; maxLength?: number } = {}) => (
    <Field label={label} error={fieldError(save.error, name)} wide={extra.wide} hint={extra.hint}>
      <TextInput value={form[name] as string} maxLength={extra.maxLength} onChange={(v) => set({ [name]: v } as Partial<Company>)} />
    </Field>
  )
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <PageHeader title="Company settings" code="S9001" icon={RiBuilding2Line} description="Printed on invoices and used for GST returns.">
        {editable && <Button tone="primary" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>}
      </PageHeader>
      <ErrorBanner error={save.error} />
      {save.isSuccess && <Notice tone="success">Saved.</Notice>}
      <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
        <BrandingCard />
        <LoginNetworkCard />
        <Card title="Identity" description="Names and registrations">
          <FormGrid>
            {text('code', 'Code', { maxLength: 10 })}
            {text('name', 'Trade name', { wide: true })}
            {text('legal_name', 'Legal name', { wide: true, hint: 'As registered for GST; printed on invoices' })}
            {text('gstin', 'GSTIN', { maxLength: 15 })}
            {text('pan', 'PAN', { maxLength: 10 })}
            {text('cin', 'CIN')}
          </FormGrid>
        </Card>
        <Card title="Address and contact">
          <FormGrid>
            {text('address1', 'Address line 1', { wide: true })}
            {text('address2', 'Address line 2', { wide: true })}
            {text('city', 'City')}
            <Field label="State" error={fieldError(save.error, 'state')}>
              <Select value={form.state ?? ''} onChange={(v) => set({ state: Number(v) })} options={(states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))} />
            </Field>
            {text('pincode', 'PIN code', { maxLength: 6 })}
            <PincodeWarning pincode={form.pincode} state={form.state} />
            {text('phone', 'Phone')}
            {text('email', 'Email')}
          </FormGrid>
        </Card>
        <Card title="Bank details" description="Printed on invoices for payment">
          <FormGrid>
            {text('bank_name', 'Bank name')}
            {text('bank_account_no', 'Bank account no.')}
            {text('bank_ifsc', 'IFSC', { maxLength: 11 })}
            {text('bank_branch', 'Bank branch')}
            {text('bank_micr', 'MICR', { maxLength: 9 })}
          </FormGrid>
        </Card>
        <Card title="Signatory and forms" description="Printed on invoices, notes and purchase orders">
          <FormGrid>
            {text('signatory_name', 'Authorised signatory', { hint: 'Printed under the signature, e.g. HARI OM CHAUHAN' })}
            {text('signatory_designation', 'Designation', { hint: 'e.g. ACCOUNT MANAGER' })}
            {text('po_form_no', 'Purchase order form no.', { hint: 'ISO form no. printed on purchase orders, e.g. FM/PR/01 REV NO. 1' })}
          </FormGrid>
        </Card>
        <Card title="Person responsible" description="For TDS and other returns">
          <FormGrid>
            {(['name', 'designation', 'pan', 'address', 'city', 'state', 'pin'] as const).map((k) => (
              <Field key={k} label={{ name: 'Name', designation: 'Designation', pan: 'PAN', address: 'Address', city: 'City', state: 'State', pin: 'PIN code' }[k]}
                wide={k === 'address'}>
                <TextInput value={form.responsible_person?.[k] ?? ''} maxLength={k === 'pan' ? 10 : k === 'pin' ? 6 : 100}
                  onChange={(v) => set({ responsible_person: { ...(form.responsible_person ?? {}), [k]: k === 'pan' ? v.toUpperCase() : v } })} />
              </Field>
            ))}
          </FormGrid>
        </Card>
        <Card title="Invoicing">
          <FormGrid>
            <Field label="Lines under the company name" full hint="For example: An IATF 16949:2016 certified company, what you do, head office address">
              <TextArea rows={3} value={form.invoice_tagline ?? ''} onChange={(v) => set({ invoice_tagline: v })} />
            </Field>
            <Field label="Invoice terms & conditions" full>
              <TextArea rows={3} value={form.invoice_terms ?? ''} onChange={(v) => set({ invoice_terms: v })} />
            </Field>
          </FormGrid>
        </Card>
      </fieldset>
      <div className="mt-6 flex flex-col gap-6">
        <GstinCard />
        <PlanCard />
      </div>
    </form>
  )
}

/* --------------------------------------------------------------- audit log */

const AUDIT_ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'POST', 'CANCEL', 'AUTHORISE', 'UNAUTHORISE', 'APPROVE', 'UNAPPROVE', 'REJECT', 'REOPEN', 'EINVOICE', 'EMAIL', 'LOGIN']

export function AuditLog() {
  const [open, setOpen] = useState<AuditEntry | null>(null)
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('')
  const debounced = useDebounced(search, 300)
  const isPhone = useIsPhone()
  const cards = useLoadMore<AuditEntry>('/audit-logs/', { search: debounced, action }, isPhone)
  const log = useQuery({ queryKey: ['/audit-logs', debounced, action], queryFn: () => api<Page<AuditEntry>>(`/audit-logs/${qs({ search: debounced, action })}`), enabled: !isPhone })
  const rows = log.data?.results ?? []
  return (
    <div>
      <PageHeader title="Audit log" code="S8016" icon={RiHistoryLine} description="Every change, posting, e-invoice and sign-in, newest first." />
      <ErrorBanner error={log.error} />
      <Card flush>
        <div className="flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 px-5 py-3">
          <TextInput icon={RiSearchLine} className="w-72 max-md:w-full" placeholder="User, record, document no." aria-label="Search" value={search} onChange={setSearch} />
          <Select aria-label="Action" className="w-44" value={action} placeholder="All actions" onChange={setAction}
            options={AUDIT_ACTIONS.map((a) => ({ value: a, label: a[0] + a.slice(1).toLowerCase() }))} />
        </div>
        {isPhone ? (
          <div className="p-2">
            <CardList list={cards} noun="entries" getKey={(e) => e.id} empty="No entries." render={(e) => (
              <ListCard title={e.object_repr || e.model} right={<span className="text-label-sm capitalize text-text-sub-600">{e.action.toLowerCase()}</span>}
                subtitle={`${e.user_name || 'system'} · ${e.model}`}
                meta={[dateTime(e.created_at), e.ip_address].filter(Boolean).join(' · ')} />
            )} />
          </div>
        ) : (
        <div className="p-2">
          <Table>
            <thead><tr><Th>When</Th><Th>User</Th><Th>Action</Th><Th>Record</Th><Th>Details</Th><Th>IP</Th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <Tr key={e.id}>
                  <Td className="whitespace-nowrap" muted>{dateTime(e.created_at)}</Td>
                  <Td strong>{e.user_name || 'system'}</Td>
                  <Td className="capitalize">{e.action.toLowerCase()}</Td>
                  <Td>
                    {e.object_repr} <span className="text-paragraph-xs text-text-soft-400">{e.model}</span>
                    {e.revision != null && (
                      <TextButton className="ml-2" onClick={() => setOpen(e)}>History (rev {e.revision})</TextButton>
                    )}
                  </Td>
                  <Td className="max-w-[420px] truncate font-mono text-paragraph-xs" muted title={Object.keys(e.changes).length ? JSON.stringify(e.changes) : undefined}>
                    {Object.keys(e.changes).length ? JSON.stringify(e.changes) : ''}
                  </Td>
                  <Td muted className="text-paragraph-xs">{e.ip_address}</Td>
                </Tr>
              ))}
              {!log.isLoading && rows.length === 0 && <EmptyRow colSpan={6} icon={RiHistoryLine}>No entries.</EmptyRow>}
            </tbody>
          </Table>
        </div>
        )}
      </Card>
      {open && <DocumentHistory entry={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v))
const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

function ChangeTable({ rows }: { rows: FieldChange[] }) {
  return (
    <Table dense>
      <thead><tr><Th>Field</Th><Th>Was</Th><Th>Now</Th></tr></thead>
      <tbody>
        {rows.map((c) => (
          <Tr key={c.field}>
            <Td muted>{titleCase(c.field)}</Td>
            <Td className="text-state-error-base line-through decoration-1">{show(c.old)}</Td>
            <Td className="text-state-success-base">{show(c.new)}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  )
}

/** Every kept copy of one document (header and lines), newest first, with what changed since the copy before. */
function DocumentHistory({ entry, onClose }: { entry: AuditEntry; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['/audit-logs/history', entry.model, entry.object_id],
    queryFn: () => api<{ kept: boolean; revisions: DocumentRevision[] }>(`/audit-logs/history/${qs({ model: entry.model, object_id: entry.object_id })}`),
  })
  const [full, setFull] = useState<number | null>(null)
  const revisions = [...(q.data?.revisions ?? [])].reverse()
  return (
    <Modal wide icon={RiHistoryLine} title={`History of ${entry.object_repr}`} description="Each revision is a full copy of the document, header and lines, kept after every change. It can't be switched off or edited." onClose={onClose}>
      <ErrorBanner error={q.error} />
      {q.isLoading && <Loading compact />}
      <div className="space-y-4">
        {revisions.map((r) => {
          const lineChanges = Object.entries(r.line_changes ?? {}).filter(([, l]) => l.length)
          const nothing = r.header_changes !== undefined && !r.header_changes.length && !lineChanges.length
          return (
            <div key={r.revision} className="rounded-xl border border-stroke-soft-200 p-3">
              <div className="mb-2 flex flex-wrap items-baseline gap-x-3 text-paragraph-sm">
                <span className="font-semibold">Revision {r.revision}</span>
                <span className="capitalize">{(r.action || (r.baseline ? 'as it was' : '')).toLowerCase()}</span>
                <span className="text-text-sub-600">{r.user_name || (r.baseline ? '' : 'system')}</span>
                {r.at && <span className="text-text-soft-400">{dateTime(r.at)}</span>}
                <TextButton className="ml-auto" tone="gray" onClick={() => setFull(full === r.revision ? null : r.revision)}>
                  {full === r.revision ? 'Hide full copy' : 'Show full copy'}
                </TextButton>
              </div>
              {r.baseline && <Notice className="mb-2">The document as it was before its first change in the app (made before history was kept).</Notice>}
              {r.header_changes === undefined && !r.baseline && <p className="text-paragraph-xs text-text-sub-600">First copy kept.</p>}
              {nothing && <p className="text-paragraph-xs text-text-sub-600">Nothing in the document changed.</p>}
              {!!r.header_changes?.length && <ChangeTable rows={r.header_changes} />}
              {lineChanges.map(([name, changes]) => (
                <div key={name} className="mt-2">
                  <div className="mb-1 text-label-xs text-text-sub-600">{titleCase(name)}</div>
                  {changes.map((c, i) => (
                    <div key={i} className="mb-2">
                      <div className={`text-paragraph-xs font-medium ${c.change === 'added' ? 'text-state-success-base' : c.change === 'removed' ? 'text-state-error-base' : ''}`}>
                        {c.change === 'changed' ? `Line ${c.line} changed` : c.change === 'added' ? 'Line added' : 'Line removed'}
                      </div>
                      <ChangeTable rows={c.fields} />
                    </div>
                  ))}
                </div>
              ))}
              {full === r.revision && (
                <div className="mt-2 space-y-2">
                  <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-paragraph-xs md:grid-cols-3">
                    {r.header.map((h) => <div key={h.field}><span className="text-text-soft-400">{titleCase(h.field)}: </span>{show(h.value)}</div>)}
                  </div>
                  {Object.entries(r.lines).map(([name, rows]) => {
                    const cols = [...new Set(rows.flatMap((row) => Object.keys(row)))]
                    return rows.length ? (
                      <div key={name} className="overflow-x-auto">
                        <div className="mb-1 text-label-xs text-text-sub-600">{titleCase(name)}</div>
                        <Table dense>
                          <thead><tr>{cols.map((c) => <Th key={c}>{titleCase(c)}</Th>)}</tr></thead>
                          <tbody>{rows.map((row, i) => <Tr key={i}>{cols.map((c) => <Td key={c}>{show(row[c])}</Td>)}</Tr>)}</tbody>
                        </Table>
                      </div>
                    ) : null
                  })}
                </div>
              )}
            </div>
          )
        })}
        {q.data && !revisions.length && <p className="text-paragraph-sm text-text-sub-600">No copies of this document are kept yet.</p>}
      </div>
    </Modal>
  )
}
