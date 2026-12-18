import { useMutation, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { RiArrowLeftLine, RiDatabase2Line, RiServerLine } from '@remixicon/react'
import * as Button from '@/alignui/button'
import * as Label from '@/alignui/label'
import { cn } from '@/alignui/utils/cn'
import { api, fieldErrors, type Action, type Me, type Org } from '../api'
import ActionProgress from '../ActionProgress'
import { Card, Field, Note, PageHead, Problem } from '../ui'

const blank = {
  name: '', slug: '', domains: '', admin: 'admin', admin_password: '',
  unit_code: '', unit_name: '', unit_state: '', unit_city: '', unit_pincode: '', unit_address: '', unit_gstin: '', unit_pan: '',
  roles_from: '', own_database: false,
  db_host: '', db_port: '5432', db_name: '', db_user: '', db_password: '', db_sslmode: '', db_hosted_by: 'varintel',
}
type Form = typeof blank

export const slugOf = (name: string) =>
  name.toLowerCase().replace(/\b(pvt|private|ltd|limited|llp)\b\.?/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)

export function newPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint32Array(14))
  return Array.from(bytes, (b) => chars[b % chars.length]).join('') + '!7'
}

export default function NewOrganisation({ me }: { me: Me }) {
  const [f, setF] = useState<Form>(blank)
  const [slugTouched, setSlugTouched] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [ended, setEnded] = useState<Action | null>(null)
  const states = useQuery({ queryKey: ['states'], queryFn: () => api<{ code: string; name: string }[]>('states/'), staleTime: Infinity })
  const orgs = useQuery({ queryKey: ['organisations'], queryFn: () => api<Org[]>('organisations/') })
  const set = (k: keyof Form) => (v: string | boolean) =>
    setF((p) => {
      const next = { ...p, [k]: v }
      if (k === 'name' && !slugTouched) next.slug = slugOf(String(v))
      return next
    })

  const create = useMutation({
    mutationFn: () =>
      api<Action>('organisations/', {
        method: 'POST',
        body: {
          ...f,
          domains: f.domains.split(/[\s,]+/).filter(Boolean),
          db_port: Number(f.db_port) || 5432,
          unit_gstin: f.unit_gstin.toUpperCase(),
          unit_pan: f.unit_pan.toUpperCase(),
        },
      }),
    onSuccess: setAction,
  })
  const err = fieldErrors(create.error)
  const general = create.error && !Object.keys(err).some((k) => k in blank) ? create.error.message : ''

  const submit = (e: FormEvent) => {
    e.preventDefault()
    create.mutate()
  }

  if (action) {
    return (
      <>
        <PageHead title={`Making ${f.name}`} sub="Runs in the background; this page follows it." />
        <Card>
          <ActionProgress id={action.id} onEnd={setEnded} />
          {ended?.status === 'done' && (
            <div className="mt-4 flex flex-col gap-3">
              <Note status="success">
                {f.name} is ready at <span className="font-mono">{f.slug}.{me.base_domain}</span>. Its administrator signs in as <b>{f.admin}</b> with
                the password <span className="rounded bg-bg-white-0 px-1.5 py-0.5 font-mono">{f.admin_password}</span>. Send it to them by a separate
                channel; it is not shown again. They should change it at first sign-in.
              </Note>
              <div className="flex gap-2">
                {ended.target && (
                  <Button.Root size="small" asChild>
                    <Link to={`/organisations/${ended.target}`}>Open {f.name}</Link>
                  </Button.Root>
                )}
                <Button.Root size="small" mode="stroke" variant="neutral" onClick={() => { setAction(null); setEnded(null); setF(blank); setSlugTouched(false); create.reset() }}>
                  Make another
                </Button.Root>
              </div>
            </div>
          )}
          {ended?.status === 'failed' && (
            <div className="mt-4 flex flex-col gap-3">
              <Problem>Nothing was kept: an organisation is made all at once or not at all. Fix what the log says and try again.</Problem>
              <div>
                <Button.Root size="small" mode="stroke" variant="neutral" onClick={() => { setAction(null); setEnded(null); create.reset() }}>
                  Back to the form
                </Button.Root>
              </div>
            </div>
          )}
        </Card>
      </>
    )
  }

  return (
    <form onSubmit={submit}>
      <Link to="/organisations" className="mb-3 inline-flex items-center gap-1 text-label-xs text-text-sub-600 hover:text-text-strong-950">
        <RiArrowLeftLine className="size-4" /> Organisations
      </Link>
      <PageHead title="New organisation" sub="A new client: its address, its first administrator and its first unit (one PAN)." />
      <div className="flex flex-col gap-5">
        <Card title="Organisation">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Name" name="name" value={f.name} onChange={set('name')} error={err.name} placeholder="Motorblast Pvt Ltd" required />
            <Field
              label="Address"
              name="slug"
              value={f.slug}
              onChange={(v) => { setSlugTouched(true); set('slug')(v.toLowerCase()) }}
              error={err.slug}
              hint={<>Opens at <span className="font-mono">{f.slug || '…'}.{me.base_domain}</span></>}
              mono
              required
            />
            <Field label="Its own domains" name="domains" value={f.domains} onChange={set('domains')} error={err.domains} placeholder="erp.motorblast.com" hint="Optional; separate several with commas" className="col-span-2" />
          </div>
        </Card>

        <Card title="First administrator">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Username" name="admin" value={f.admin} onChange={set('admin')} error={err.admin} hint="Their name inside this organisation" required />
            <div className="flex items-end gap-2">
              <Field label="Password" name="admin_password" value={f.admin_password} onChange={set('admin_password')} error={err.admin_password} hint="At least 10 characters" className="flex-1" mono required />
              <Button.Root type="button" size="small" mode="stroke" variant="neutral" className={err.admin_password ? 'mb-5' : 'mb-5'} onClick={() => set('admin_password')(newPassword())}>
                Make one
              </Button.Root>
            </div>
            <Select label="Copy roles from" name="roles_from" value={f.roles_from} onChange={set('roles_from')} error={err.roles_from}>
              <option value="">The first organisation ({orgs.data?.[0]?.name ?? '…'})</option>
              {orgs.data?.map((o) => <option key={o.id} value={o.slug}>{o.name}</option>)}
            </Select>
          </div>
        </Card>

        <Card title="First unit">
          <div className="grid grid-cols-3 gap-4">
            <Field label="Code" name="unit_code" value={f.unit_code} onChange={set('unit_code')} error={err.unit_code} placeholder="MB" required />
            <Field label="Legal name" name="unit_name" value={f.unit_name} onChange={set('unit_name')} error={err.unit_name} className="col-span-2" required />
            <Field label="GSTIN" name="unit_gstin" value={f.unit_gstin} onChange={set('unit_gstin')} error={err.unit_gstin} mono />
            <Field label="PAN" name="unit_pan" value={f.unit_pan} onChange={set('unit_pan')} error={err.unit_pan} mono />
            <Select label="State" name="unit_state" value={f.unit_state} onChange={set('unit_state')} error={err.unit_state} required>
              <option value="">Pick…</option>
              {states.data?.map((s) => <option key={s.code} value={s.code}>{s.code} · {s.name}</option>)}
            </Select>
            <Field label="City" name="unit_city" value={f.unit_city} onChange={set('unit_city')} error={err.unit_city} required />
            <Field label="PIN code" name="unit_pincode" value={f.unit_pincode} onChange={set('unit_pincode')} error={err.unit_pincode} required />
            <Field label="Address" name="unit_address" value={f.unit_address} onChange={set('unit_address')} error={err.unit_address} required />
          </div>
        </Card>

        <Card title="Where its data is kept">
          <div className="grid grid-cols-2 gap-3">
            <Choice on={!f.own_database} onClick={() => set('own_database')(false)} icon={<RiDatabase2Line className="size-5" />} title="Shared database" sub="With the other organisations, kept apart row by row. The usual choice." />
            <Choice on={f.own_database} onClick={() => set('own_database')(true)} icon={<RiServerLine className="size-5" />} title="Its own database" sub="A separate Postgres database with the same structure. It must exist and be empty." />
          </div>
          {f.own_database && <DbFields f={f} set={set} err={err} />}
        </Card>

        <Problem>{general}</Problem>
        <div className="flex justify-end gap-2">
          <Button.Root type="button" size="small" mode="stroke" variant="neutral" asChild>
            <Link to="/organisations">Cancel</Link>
          </Button.Root>
          <Button.Root type="submit" size="small" disabled={create.isPending}>
            {create.isPending ? 'Starting…' : 'Make organisation'}
          </Button.Root>
        </div>
      </div>
    </form>
  )
}

export function DbFields({ f, set, err }: { f: Pick<Form, 'db_host' | 'db_port' | 'db_name' | 'db_user' | 'db_password' | 'db_sslmode' | 'db_hosted_by'>; set: (k: keyof Form) => (v: string) => void; err: Record<string, string> }) {
  return (
    <div className="mt-4 grid grid-cols-3 gap-4 border-t border-stroke-soft-200 pt-4">
      <Field label="Server" name="db_host" value={f.db_host} onChange={set('db_host')} error={err.db_host} placeholder="db.example.com" className="col-span-2" mono required />
      <Field label="Port" name="db_port" value={f.db_port} onChange={set('db_port')} error={err.db_port} mono />
      <Field label="Database" name="db_name" value={f.db_name} onChange={set('db_name')} error={err.db_name} mono required />
      <Field label="Login" name="db_user" value={f.db_user} onChange={set('db_user')} error={err.db_user} mono required />
      <Field label="Password" name="db_password" type="password" value={f.db_password} onChange={set('db_password')} error={err.db_password} autoComplete="new-password" />
      <Select label="SSL" name="db_sslmode" value={f.db_sslmode} onChange={set('db_sslmode')}>
        <option value="">Server default</option>
        <option value="require">require</option>
        <option value="verify-full">verify-full</option>
        <option value="disable">disable</option>
      </Select>
      <Select label="Run by" name="db_hosted_by" value={f.db_hosted_by} onChange={set('db_hosted_by')}>
        <option value="varintel">Varintel</option>
        <option value="client">The client</option>
      </Select>
      <p className="col-span-3 text-paragraph-xs text-text-soft-400">The password is stored encrypted and never shown again.</p>
    </div>
  )
}

export function Select({ label, name, value, onChange, error, required, children }: { label: string; name: string; value: string; onChange: (v: string) => void; error?: string; required?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <Label.Root htmlFor={name}>
        {label}
        {required && <Label.Asterisk />}
      </Label.Root>
      <select
        id={name}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          'h-9 rounded-lg bg-bg-white-0 px-2.5 text-paragraph-sm text-text-strong-950 shadow-regular-xs ring-1 ring-inset outline-none focus:ring-stroke-strong-950',
          error ? 'ring-error-base' : 'ring-stroke-soft-200',
        )}
      >
        {children}
      </select>
      {error && <p className="text-paragraph-xs text-error-base">{error}</p>}
    </div>
  )
}

function Choice({ on, onClick, icon, title, sub }: { on: boolean; onClick: () => void; icon: ReactNode; title: string; sub: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('flex gap-3 rounded-xl p-3.5 text-left ring-1 ring-inset transition', on ? 'bg-primary-alpha-10 ring-primary-base' : 'ring-stroke-soft-200 hover:bg-bg-weak-50')}
    >
      <span className={cn('mt-0.5', on ? 'text-primary-base' : 'text-text-soft-400')}>{icon}</span>
      <span>
        <span className="block text-label-sm text-text-strong-950">{title}</span>
        <span className="block text-paragraph-xs text-text-sub-600">{sub}</span>
      </span>
    </button>
  )
}
