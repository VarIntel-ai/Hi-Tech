import { RiAddLine, RiBuilding2Line, RiCheckLine, RiErrorWarningLine, RiHashtag, RiShieldKeyholeLine } from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../../api/client'
import type { Company } from '../../api/types'
import { useSession } from '../../auth/session'
import { useStates } from '../../components/MasterScreen'
import {
  Button, Card, cn, ErrorBanner, Field, fieldError, FormGrid, HintText, Modal, Notice, Select, Table, Td, TextInput, Th, Tr,
} from '../../components/ui'

/* The customer's account on the Varintel platform: how many companies, plants and users its plan allows, adding a
   company within that, and whether each GSTIN can reach the e-invoice portal. */

interface Count { used: number; limit: number }
interface Usage { note: string; companies: Count; plants: Count; users: Count; licence?: { state: string; valid_until: string | null; grace_until: string | null } }

const KINDS = [
  { key: 'companies', field: 'max_companies', label: 'Companies', hint: 'One per PAN' },
  { key: 'plants', field: 'max_plants', label: 'Plants', hint: 'Across all companies' },
  { key: 'users', field: 'max_users', label: 'Users', hint: 'Active logins' },
] as const

const full = (c: Count) => c.limit > 0 && c.used >= c.limit

function useUsage() {
  return useQuery({ queryKey: ['/companies/limits'], queryFn: () => api<Usage>('/companies/limits/') })
}

/** Plan usage, with "Add company". Varintel's super administrators can change the limits here. */
export function PlanCard() {
  const { user, can } = useSession()
  const usage = useUsage()
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState(false)
  const u = usage.data
  const canAdd = can('core.add_company')
  return (
    <Card title="Your plan" description="Companies, plants and users Varintel has set up for you" icon={RiShieldKeyholeLine}
      actions={
        <div className="flex gap-2">
          {user?.is_superuser && <Button size="xsmall" onClick={() => setEditing(true)}>Change limits</Button>}
          {canAdd && <Button size="xsmall" tone="primary" icon={RiAddLine} disabled={!u || full(u.companies)} onClick={() => setAdding(true)}>Add company</Button>}
        </div>
      }>
      <ErrorBanner error={usage.error} />
      {u && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {KINDS.map((k) => {
              const c = u[k.key]
              return (
                <div key={k.key} className="rounded-xl bg-bg-weak-50 p-3">
                  <div className="text-label-sm text-text-sub-600">{k.label}</div>
                  <div className="text-title-h5 text-text-strong-950">
                    {c.used}<span className="text-paragraph-sm text-text-sub-600"> / {c.limit || 'no limit'}</span>
                  </div>
                  <HintText className={full(c) ? 'text-state-warning-base' : ''}>{full(c) ? 'All in use. Ask Varintel to raise the limit.' : k.hint}</HintText>
                </div>
              )
            })}
          </div>
          {u.note && <HintText className="mt-2">{u.note}</HintText>}
          {u.licence && (u.licence.valid_until || u.licence.grace_until) && (
            <HintText className={cn('mt-2', u.licence.state !== 'ok' && 'text-state-warning-base')}>
              Subscription paid up to {u.licence.valid_until ?? 'no end date'}
              {u.licence.grace_until ? `; read-only after ${u.licence.grace_until}` : ''}
              {u.licence.state === 'expired' ? ' (ended: renew before the grace date)' : u.licence.state === 'read_only' ? ' (ended: the app is read-only)' : ''}.
            </HintText>
          )}
          <HintText className="mt-2">
            A new place with a different PAN is a new company. The same PAN in another state (its own GSTIN), or another address
            under the same GSTIN, is a plant: add it in the Plant Master.
          </HintText>
        </>
      )}
      {adding && <AddCompanyDialog onClose={() => setAdding(false)} />}
      {editing && u && <LimitsDialog usage={u} onClose={() => setEditing(false)} />}
    </Card>
  )
}

function LimitsDialog({ usage, onClose }: { usage: Usage; onClose: () => void }) {
  const qc = useQueryClient()
  const [form, setForm] = useState<Record<string, string>>({
    max_companies: String(usage.companies.limit), max_plants: String(usage.plants.limit), max_users: String(usage.users.limit), note: usage.note,
    valid_until: usage.licence?.valid_until ?? '', grace_until: usage.licence?.grace_until ?? '',
  })
  const save = useMutation({
    mutationFn: () => api<Usage>('/companies/limits/', { method: 'PUT', json: form }),
    onSuccess: (data) => { qc.setQueryData(['/companies/limits'], data); onClose() },
  })
  return (
    <Modal title="Plan limits" description="Varintel only. 0 means no limit. Lowering a limit never removes anything; it only stops new additions."
      icon={RiShieldKeyholeLine} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button tone="primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
      <ErrorBanner error={save.error} />
      <FormGrid>
        {KINDS.map((k) => (
          <Field key={k.field} label={`Most ${k.label.toLowerCase()}`} error={fieldError(save.error, k.field)} hint={`${usage[k.key].used} in use`}>
            <TextInput inputMode="numeric" value={form[k.field]} onChange={(v) => setForm((f) => ({ ...f, [k.field]: v }))} />
          </Field>
        ))}
        <Field label="Plan / note" wide>
          <TextInput value={form.note} maxLength={200} onChange={(v) => setForm((f) => ({ ...f, note: v }))} />
        </Field>
        <Field label="Paid up to" error={fieldError(save.error, 'valid_until')} hint="After this date administrators are warned; empty = no end">
          <TextInput type="date" value={form.valid_until} onChange={(v) => setForm((f) => ({ ...f, valid_until: v }))} />
        </Field>
        <Field label="Read-only after" error={fieldError(save.error, 'grace_until')} hint="Grace period end: after it only Varintel can change anything">
          <TextInput type="date" value={form.grace_until} onChange={(v) => setForm((f) => ({ ...f, grace_until: v }))} />
        </Field>
      </FormGrid>
    </Modal>
  )
}

interface Starter { year: string; series: number; units: number; hsn: number; stores: number }

function AddCompanyDialog({ onClose }: { onClose: () => void }) {
  const { company, companies, refresh, switchCompany } = useSession()
  const qc = useQueryClient()
  const states = useStates()
  const [form, setForm] = useState({ code: '', name: '', legal_name: '', pan: '', gstin: '', address1: '', city: '', state: '', pincode: '' })
  const [copyFrom, setCopyFrom] = useState<string>(company ? String(company.id) : '')
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const save = useMutation({
    mutationFn: () => api<Company & { starter_data: Starter | null }>('/companies/', {
      method: 'POST',
      json: { ...form, state: form.state ? Number(form.state) : null, copy_from: copyFrom ? Number(copyFrom) : null, is_active: true },
    }),
    onSuccess: () => { void refresh(); void qc.invalidateQueries({ queryKey: ['/companies/limits'] }) },
  })
  const text = (name: keyof typeof form, label: string, extra: { wide?: boolean; hint?: string; maxLength?: number; upper?: boolean } = {}) => (
    <Field label={label} error={fieldError(save.error, name)} wide={extra.wide} hint={extra.hint}>
      <TextInput value={form[name]} maxLength={extra.maxLength} onChange={(v) => set({ [name]: extra.upper ? v.toUpperCase() : v })} />
    </Field>
  )

  if (save.data) {
    const made = save.data.starter_data
    return (
      <Modal title="Company added" icon={RiCheckLine} onClose={onClose}
        footer={<><Button onClick={onClose}>Stay here</Button><Button tone="primary" onClick={() => { switchCompany(save.data.id); onClose() }}>Open {save.data.code}</Button></>}>
        <Notice tone="success">{save.data.code} - {save.data.name} is set up and you have access to it.</Notice>
        {made ? (
          <HintText>
            Copied: financial year {made.year || '-'}, {made.series} number series (starting at 1), {made.units} units, {made.hsn} HSN codes
            with their GST rates and {made.stores} stores. Next: fill in the address and bank details in Company Setup, add its
            customers, suppliers and items, and give users access in Users &amp; Rights.
          </HintText>
        ) : (
          <HintText>Nothing was copied. Set up its financial year, number series, units, HSN codes and stores before the first bill.</HintText>
        )}
        {save.data.gstin && save.data.einvoice_login === 'missing' && (
          <Notice tone="warning" className="mb-0 mt-3">
            Its e-invoice portal login is not set up yet. Ask Varintel to add it before making e-invoices for {save.data.gstin}.
          </Notice>
        )}
      </Modal>
    )
  }

  return (
    <Modal wide title="Add company" description="A separate business with its own PAN. Counts towards your plan's companies." icon={RiBuilding2Line} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button tone="primary" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Adding…' : 'Add company'}</Button></>}>
      <ErrorBanner error={save.error && !['code', 'name', 'pan', 'gstin', 'state', 'legal_name', 'address1', 'city', 'pincode'].some((f) => fieldError(save.error, f)) ? save.error : null} />
      <FormGrid>
        {text('code', 'Code', { maxLength: 10, upper: true, hint: 'Short, unique, e.g. HT3' })}
        {text('name', 'Trade name', { wide: true })}
        {text('legal_name', 'Legal name', { wide: true, hint: 'As registered for GST' })}
        {text('pan', 'PAN', { maxLength: 10, upper: true })}
        {text('gstin', 'GSTIN', { maxLength: 15, upper: true, hint: 'Leave empty if not registered' })}
        <Field label="State" error={fieldError(save.error, 'state')}>
          <Select value={form.state} placeholder="Pick" onChange={(v) => set({ state: String(v) })}
            options={(states.data ?? []).map((s) => ({ value: String(s.id), label: `${s.code} - ${s.name}` }))} />
        </Field>
        {text('address1', 'Address', { wide: true, hint: 'Registered office; the rest goes in Company Setup' })}
        {text('city', 'City')}
        {text('pincode', 'PIN code', { maxLength: 6 })}
        <Field label="Start with the setup of" wide error={fieldError(save.error, 'copy_from')}
          hint="Copies this year, number series (from 1), units, HSN codes and stores. Not its customers, items or stock.">
          <Select value={copyFrom} placeholder="Nothing, set up from scratch" onChange={(v) => setCopyFrom(String(v ?? ''))}
            options={companies.map((c) => ({ value: String(c.id), label: `${c.code} - ${c.name}` }))} />
        </Field>
      </FormGrid>
    </Modal>
  )
}

interface GstinRow { gstin: string; name: string; plant: string | null; status: 'own' | 'main' | 'missing' | 'not_needed'; message: string }

const STATUS: Record<GstinRow['status'], string> = {
  own: 'Own login set up',
  main: 'Uses the main login',
  missing: 'Login missing',
  not_needed: 'Test mode (no portal)',
}

/** Each GSTIN of the company (its own and its plants'), whether e-invoices can reach the portal for it, and number
 *  series for a plant that bills under its own GSTIN. */
export function GstinCard() {
  const { company, can } = useSession()
  const qc = useQueryClient()
  const logins = useQuery({
    queryKey: ['/masters/plants/einvoice-logins', company?.id],
    queryFn: () => api<{ einvoice_enabled: boolean; gstins: GstinRow[] }>('/masters/plants/einvoice-logins/'),
    enabled: can('masters.view_plant'),
  })
  const plants = useQuery({
    queryKey: ['/masters/plants', 'gstin', company?.id],
    queryFn: () => api<{ results: { id: number; code: string; gstin: string }[] }>('/masters/plants/?page_size=200&is_active=true'),
    enabled: can('masters.view_plant'),
  })
  const series = useMutation({
    mutationFn: (plantId: number) => api<{ made: string[]; skipped: string[] }>(`/masters/plants/${plantId}/make-series/`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['/number-series'] }),
  })
  const rows = logins.data?.gstins ?? []
  if (!can('masters.view_plant') || rows.length === 0) return null
  return (
    <Card title="GSTINs and e-invoice logins" icon={RiHashtag}
      description="Every GSTIN needs its own e-invoice portal login, which Varintel keeps on the server">
      <ErrorBanner error={logins.error || series.error} />
      {series.data && (
        <Notice tone={series.data.made.length ? 'success' : 'information'}>
          {series.data.made.length ? `Series made: ${series.data.made.join(', ')}.` : 'This GSTIN already has its series.'}
          {series.data.skipped.length > 0 && ` Not made (number would be too long or the code is taken): ${series.data.skipped.join(', ')}. Add them in the Series Master.`}
        </Notice>
      )}
      <Table>
        <thead><tr><Th>GSTIN</Th><Th>Of</Th><Th>E-invoice login</Th><Th /></tr></thead>
        <tbody>
          {rows.map((r) => {
            const plant = r.plant ? plants.data?.results.find((p) => p.code === r.plant) : undefined
            return (
              <Tr key={r.gstin}>
                <Td strong className="font-mono">{r.gstin}</Td>
                <Td>{r.plant ? `Plant ${r.plant} - ${r.name}` : r.name}</Td>
                <Td>
                  <span className={r.status === 'missing' ? 'inline-flex items-center gap-1 text-state-warning-base' : 'text-text-sub-600'} title={r.message || undefined}>
                    {r.status === 'missing' && <RiErrorWarningLine className="size-4" />}
                    {STATUS[r.status]}
                  </span>
                </Td>
                <Td className="text-right">
                  {plant && can('core.add_numberseries') && (
                    <Button size="xsmall" disabled={series.isPending} onClick={() => series.mutate(plant.id)}>Make its series</Button>
                  )}
                </Td>
              </Tr>
            )
          })}
        </tbody>
      </Table>
      {rows.some((r) => r.status === 'missing') && logins.data?.einvoice_enabled && (
        <HintText className="mt-2">
          IRNs can't be made for a GSTIN whose login is missing. Create an API user for it on the e-invoice portal (GSP:
          Quicko/Sandbox) and send it to Varintel. Bills can still be saved and posted meanwhile.
        </HintText>
      )}
    </Card>
  )
}
