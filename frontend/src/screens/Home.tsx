import { RiBuilding2Line, RiHistoryLine, RiSearchLine } from '@remixicon/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, qs, type Page } from '../api/client'
import type { AuditEntry, Company } from '../api/types'
import { useSession } from '../auth/session'
import { useStates } from '../components/MasterScreen'
import {
  Button, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FormGrid, Notice, PageHeader, Select, Table, Td, TextArea, TextInput, Th, Tr,
  useDebounced,
} from '../components/ui'
import { dateTime } from '../format'
import { CardList, ListCard, useLoadMore } from '../components/CardList'
import { useIsPhone } from '../platform/screen'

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
            <div className="col-span-full flex flex-col gap-1">
              <Checkbox label="E-invoicing applies (queue IRN for B2B, SEZ and export invoices)" checked={Boolean(form.einvoice_enabled)} onChange={(v) => set({ einvoice_enabled: v })} />
              <Checkbox label="Round invoice totals to the nearest rupee" checked={Boolean(form.round_off_invoice)} onChange={(v) => set({ round_off_invoice: v })} />
              <Checkbox label="Allow invoicing without enough stock" checked={Boolean(form.allow_negative_stock)} onChange={(v) => set({ allow_negative_stock: v })} />
            </div>
          </FormGrid>
        </Card>
      </fieldset>
    </form>
  )
}

/* --------------------------------------------------------------- audit log */

export function AuditLog() {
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
          <TextInput icon={RiSearchLine} className="w-72 max-md:w-full" placeholder="User, record, model" aria-label="Search" value={search} onChange={setSearch} />
          <Select aria-label="Action" className="w-44" value={action} placeholder="All actions" onChange={setAction}
            options={['CREATE', 'UPDATE', 'DELETE', 'POST', 'CANCEL', 'EINVOICE', 'EMAIL', 'LOGIN'].map((a) => ({ value: a, label: a[0] + a.slice(1).toLowerCase() }))} />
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
                  <Td>{e.object_repr} <span className="text-paragraph-xs text-text-soft-400">{e.model}</span></Td>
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
    </div>
  )
}
