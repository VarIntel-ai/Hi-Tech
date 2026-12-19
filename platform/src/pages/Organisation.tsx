import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { RiArrowLeftLine, RiDeleteBinLine, RiExternalLinkLine } from '@remixicon/react'
import * as Button from '@/alignui/button'
import * as Modal from '@/alignui/modal'
import * as Switch from '@/alignui/switch'
import { api, fieldErrors, hasStats, type Action, type Me, type Org, type Plan, type PortalLogin } from '../api'
import ActionProgress from '../ActionProgress'
import { ago, date, num, when } from '../format'
import { Card, Field, Note, PageHead, Pill, Problem, Spinner, Stat, actionTone, actionWord, licenceTone, licenceWord } from '../ui'
import { DbFields } from './NewOrganisation'

export default function Organisation({ me }: { me: Me }) {
  const id = Number(useParams().id)
  const org = useQuery({
    queryKey: ['organisation', id],
    queryFn: () => api<Org>(`organisations/${id}/`),
    refetchInterval: (q) => (q.state.data?.busy ? 3000 : false),
  })
  if (org.isPending) return <Spinner />
  if (org.error) return <Problem>{org.error.message}</Problem>
  const o = org.data
  const s = o.stats
  const scheme = location.protocol
  return (
    <>
      <Link to="/organisations" className="mb-3 inline-flex items-center gap-1 text-label-xs text-text-sub-600 hover:text-text-strong-950">
        <RiArrowLeftLine className="size-4" /> Organisations
      </Link>
      <PageHead
        title={
          <span className="flex items-center gap-2.5">
            {o.name}
            {o.is_active ? <Pill tone="green">Active</Pill> : <Pill>Switched off</Pill>}
            {o.is_first && <Pill tone="purple">First organisation</Pill>}
          </span>
        }
        sub={
          <a href={`${scheme}//${o.address}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono hover:underline">
            {o.address} <RiExternalLinkLine className="size-3.5" />
          </a>
        }
      />
      <div className="flex flex-col gap-5">
        <Card>
          {hasStats(s) ? (
            <div className="grid grid-cols-5 gap-6">
              <Stat label="Units (PANs)" value={num(s.units)} sub={s.plan.max_companies ? `of ${num(s.plan.max_companies)} allowed` : 'no limit'} />
              <Stat label="Users" value={num(s.users)} sub={s.plan.max_users ? `of ${num(s.plan.max_users)} allowed` : 'no limit'} />
              <Stat label="Sales bills" value={num(s.bills)} sub={s.last_bill ? `last ${date(s.last_bill)}` : 'none yet'} />
              <Stat label="Storage" value={o.storage === 'own' ? 'Own DB' : 'Shared'} sub={o.own_database ? `${o.own_database.name} on ${o.own_database.host}` : 'with the others'} />
              <Stat label="Subscription" value={<Pill tone={licenceTone(s.licence)}>{licenceWord(s.licence)}</Pill>} sub={s.plan.valid_until ? `paid to ${date(s.plan.valid_until)}` : 'no end date'} />
            </div>
          ) : (
            <Problem>{s.error}</Problem>
          )}
        </Card>
        {o.busy && (
          <Card title="Running now">
            <ActionProgress id={o.busy.id} />
          </Card>
        )}
        <div className="grid grid-cols-2 gap-5">
          <Details o={o} me={me} />
          {hasStats(s) ? <PlanCard o={o} plan={s.plan} /> : <Card title="Plan and subscription"><Problem>{s.error}</Problem></Card>}
        </div>
        <Storage o={o} />
        <PortalLogins o={o} />
        <History o={o} />
      </div>
    </>
  )
}

function useSaved() {
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!saved) return
    const t = setTimeout(() => setSaved(false), 2500)
    return () => clearTimeout(t)
  }, [saved])
  return [saved, setSaved] as const
}

function Details({ o, me }: { o: Org; me: Me }) {
  const qc = useQueryClient()
  const [name, setName] = useState(o.name)
  const [domains, setDomains] = useState(o.domains.join(', '))
  const [confirmOff, setConfirmOff] = useState(false)
  const [saved, setSaved] = useSaved()
  const save = useMutation({
    mutationFn: (body: Partial<Org>) => api<Org>(`organisations/${o.id}/`, { method: 'PATCH', body }),
    onSuccess: (data) => {
      qc.setQueryData(['organisation', o.id], data)
      void qc.invalidateQueries({ queryKey: ['organisations'] })
      void qc.invalidateQueries({ queryKey: ['actions'] })
      setSaved(true)
      setConfirmOff(false)
    },
  })
  const err = fieldErrors(save.error)
  const list = domains.split(/[\s,]+/).filter(Boolean)
  const changed = name.trim() !== o.name || list.join(',') !== o.domains.join(',')
  return (
    <Card title="Details" action={saved && <span className="text-label-xs text-success-base">Saved</span>}>
      <div className="flex flex-col gap-4">
        <Field label="Name" name="name" value={name} onChange={setName} error={err.name} />
        <Field label="Its own domains" name="domains" value={domains} onChange={setDomains} error={err.domains} hint={`Besides ${o.slug}.${me.base_domain}; separate with commas`} mono />
        {save.error && !err.name && !err.domains && <Problem>{save.error.message}</Problem>}
        <div className="flex items-center justify-between border-t border-stroke-soft-200 pt-4">
          <label className="flex items-center gap-2.5 text-label-sm">
            <Switch.Root checked={o.is_active} onCheckedChange={(on) => (on ? save.mutate({ is_active: true }) : setConfirmOff(true))} disabled={save.isPending} />
            {o.is_active ? 'Switched on' : 'Switched off: nobody can sign in'}
          </label>
          <Button.Root size="small" disabled={!changed || save.isPending} onClick={() => save.mutate({ name: name.trim(), domains: list })}>
            Save
          </Button.Root>
        </div>
      </div>
      <Modal.Root open={confirmOff} onOpenChange={setConfirmOff}>
        <Modal.Content>
          <Modal.Header title={`Switch off ${o.name}?`} description="Its users are signed out and can't sign in; its e-invoice and e-mail automation stops. Nothing is deleted, and switching it back on restores everything." />
          <Modal.Footer>
            <Modal.Close asChild>
              <Button.Root size="small" mode="stroke" variant="neutral" className="w-full">Keep it on</Button.Root>
            </Modal.Close>
            <Button.Root size="small" variant="error" className="w-full" onClick={() => save.mutate({ is_active: false })} disabled={save.isPending}>
              Switch off
            </Button.Root>
          </Modal.Footer>
        </Modal.Content>
      </Modal.Root>
    </Card>
  )
}

function PlanCard({ o, plan }: { o: Org; plan: Plan }) {
  const qc = useQueryClient()
  const toForm = (p: Plan) => ({
    max_companies: String(p.max_companies || ''), max_plants: String(p.max_plants || ''), max_users: String(p.max_users || ''),
    note: p.note, valid_until: p.valid_until ?? '', grace_until: p.grace_until ?? '',
  })
  const [f, setF] = useState(() => toForm(plan))
  const [saved, setSaved] = useSaved()
  const save = useMutation({
    mutationFn: () =>
      api<Plan>(`organisations/${o.id}/plan/`, {
        method: 'PUT',
        body: { ...f, max_companies: Number(f.max_companies) || 0, max_plants: Number(f.max_plants) || 0, max_users: Number(f.max_users) || 0, valid_until: f.valid_until || null, grace_until: f.grace_until || null },
      }),
    onSuccess: (p) => {
      setF(toForm(p))
      void qc.invalidateQueries({ queryKey: ['organisation', o.id] })
      void qc.invalidateQueries({ queryKey: ['organisations'] })
      void qc.invalidateQueries({ queryKey: ['actions'] })
      setSaved(true)
    },
  })
  const err = fieldErrors(save.error)
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }))
  return (
    <Card title="Plan and subscription" action={saved && <span className="text-label-xs text-success-base">Saved</span>}>
      <div className="grid grid-cols-3 gap-4">
        <Field label="Units" name="max_companies" value={f.max_companies} onChange={set('max_companies')} error={err.max_companies} placeholder="No limit" />
        <Field label="Plants" name="max_plants" value={f.max_plants} onChange={set('max_plants')} error={err.max_plants} placeholder="No limit" />
        <Field label="Users" name="max_users" value={f.max_users} onChange={set('max_users')} error={err.max_users} placeholder="No limit" />
        <Field label="Paid up to" name="valid_until" type="date" value={f.valid_until} onChange={set('valid_until')} error={err.valid_until} hint="Then a warning" />
        <Field label="Grace until" name="grace_until" type="date" value={f.grace_until} onChange={set('grace_until')} error={err.grace_until} hint="Then read-only" />
        <Field label="Plan" name="note" value={f.note} onChange={set('note')} error={err.note} placeholder="Starter" />
      </div>
      {save.error && Object.keys(err).length === 0 && <div className="mt-3"><Problem>{save.error.message}</Problem></div>}
      <div className="mt-4 flex justify-end border-t border-stroke-soft-200 pt-4">
        <Button.Root size="small" onClick={() => save.mutate()} disabled={save.isPending}>Save plan</Button.Root>
      </div>
    </Card>
  )
}

function Storage({ o }: { o: Org }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [removeOld, setRemoveOld] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [db, setDb] = useState({ db_host: '', db_port: '5432', db_name: '', db_user: '', db_password: '', db_sslmode: '', db_hosted_by: 'varintel' })
  const to = o.storage === 'own' ? 'shared' : 'own'
  const started = (a: Action) => {
    setOpen(false)
    setConfirmRemove(false)
    qc.setQueryData(['organisation', o.id], { ...o, busy: a })
    void qc.invalidateQueries({ queryKey: ['organisations'] })
  }
  const move = useMutation({
    mutationFn: () => api<Action>(`organisations/${o.id}/move/`, { method: 'POST', body: { to, remove_old: removeOld, ...db, db_port: Number(db.db_port) || 5432 } }),
    onSuccess: started,
  })
  const remove = useMutation({ mutationFn: () => api<Action>(`organisations/${o.id}/remove-old/`, { method: 'POST' }), onSuccess: started })
  const err = fieldErrors(move.error)
  const set = (k: string) => (v: string) => setDb((p) => ({ ...p, [k]: v }))
  return (
    <Card title="Where its data is kept">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="text-paragraph-sm text-text-sub-600">
          {o.storage === 'own' && o.own_database ? (
            <>
              Its own database <span className="font-mono text-text-strong-950">{o.own_database.name}</span> on{' '}
              <span className="font-mono text-text-strong-950">{o.own_database.host}:{o.own_database.port}</span> (login {o.own_database.user}, run by {o.own_database.hosted_by === 'client' ? 'the client' : 'Varintel'}).
            </>
          ) : (
            <>The shared database, with the other organisations.</>
          )}
        </div>
        <div className="flex gap-2">
          {o.left_in_shared && (
            <Button.Root size="small" mode="stroke" variant="error" onClick={() => setConfirmRemove(true)} disabled={!!o.busy}>
              <Button.Icon as={RiDeleteBinLine} /> Remove old rows from shared
            </Button.Root>
          )}
          <Button.Root size="small" mode="stroke" variant="neutral" onClick={() => { move.reset(); setOpen(true) }} disabled={!!o.busy || (to === 'shared' && o.left_in_shared)}>
            Move to {to === 'own' ? 'its own database' : 'the shared database'}
          </Button.Root>
        </div>
      </div>
      {o.left_in_shared && (
        <div className="mt-3">
          <Note status="warning">
            A copy of its rows from before its last move is still in the shared database. Remove it once you have checked the organisation works in its own database. Removal stops if anything in that copy was changed since the move.
          </Note>
        </div>
      )}
      <Modal.Root open={open} onOpenChange={setOpen}>
        <Modal.Content className="max-w-[560px]">
          <Modal.Header title={`Move ${o.name} to ${to === 'own' ? 'its own database' : 'the shared database'}`} description="Its users see 'being moved, try again in a minute' while the copy runs. Ids stay the same." />
          <Modal.Body>
            {to === 'own' ? (
              <>
                <p className="text-paragraph-sm text-text-sub-600">The database must exist, be empty, and the login must be able to create tables.</p>
                <DbFields f={db} set={set as never} err={err} />
              </>
            ) : (
              <p className="text-paragraph-sm text-text-sub-600">Its rows are copied back into the shared database and it starts working there.</p>
            )}
            <label className="mt-4 flex items-start gap-2.5 text-paragraph-sm">
              <input type="checkbox" checked={removeOld} onChange={(e) => setRemoveOld(e.target.checked)} className="mt-1" />
              <span>
                Remove the old copy straight after the move
                <span className="block text-paragraph-xs text-text-soft-400">Usually leave this off and remove it later, after checking.</span>
              </span>
            </label>
            {move.error && Object.keys(err).every((k) => !k.startsWith('db_')) && <div className="mt-3"><Problem>{move.error.message}</Problem></div>}
          </Modal.Body>
          <Modal.Footer>
            <Modal.Close asChild>
              <Button.Root size="small" mode="stroke" variant="neutral" className="w-full">Cancel</Button.Root>
            </Modal.Close>
            <Button.Root size="small" className="w-full" onClick={() => move.mutate()} disabled={move.isPending}>
              {move.isPending ? 'Starting…' : 'Start the move'}
            </Button.Root>
          </Modal.Footer>
        </Modal.Content>
      </Modal.Root>
      <Modal.Root open={confirmRemove} onOpenChange={setConfirmRemove}>
        <Modal.Content>
          <Modal.Header title="Remove the old copy?" description={`Deletes ${o.name}'s rows left in the shared database by its last move. Its own database is not touched. This can't be undone.`} />
          {remove.error && <Modal.Body><Problem>{remove.error.message}</Problem></Modal.Body>}
          <Modal.Footer>
            <Modal.Close asChild>
              <Button.Root size="small" mode="stroke" variant="neutral" className="w-full">Keep it</Button.Root>
            </Modal.Close>
            <Button.Root size="small" variant="error" className="w-full" onClick={() => remove.mutate()} disabled={remove.isPending}>Remove</Button.Root>
          </Modal.Footer>
        </Modal.Content>
      </Modal.Root>
    </Card>
  )
}

function PortalLogins({ o }: { o: Org }) {
  const qc = useQueryClient()
  const key = ['portal-logins', o.id]
  const rows = useQuery({ queryKey: key, queryFn: () => api<PortalLogin[]>(`organisations/${o.id}/portal-logins/`) })
  const [f, setF] = useState({ gstin: '', username: '', password: '' })
  const save = useMutation({
    mutationFn: () => api<PortalLogin[]>(`organisations/${o.id}/portal-logins/`, { method: 'POST', body: f }),
    onSuccess: (data) => {
      qc.setQueryData(key, data)
      setF({ gstin: '', username: '', password: '' })
      void qc.invalidateQueries({ queryKey: ['actions'] })
    },
  })
  const drop = useMutation({
    mutationFn: (gstin: string) => api<PortalLogin[]>(`organisations/${o.id}/portal-logins/?gstin=${encodeURIComponent(gstin)}`, { method: 'DELETE' }),
    onSuccess: (data) => qc.setQueryData(key, data),
  })
  const err = fieldErrors(save.error)
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }))
  return (
    <Card title="E-invoice portal logins">
      <p className="mb-4 text-paragraph-xs text-text-soft-400">One API login per GSTIN, used to make e-invoices and e-way bills. Passwords are stored encrypted and never shown.</p>
      {rows.isPending && <Spinner />}
      {rows.error && <Problem>{rows.error.message}</Problem>}
      {rows.data && rows.data.length > 0 && (
        <table className="mb-4 w-full text-left text-paragraph-sm">
          <thead>
            <tr className="border-b border-stroke-soft-200 text-label-xs uppercase text-text-soft-400">
              <th className="py-2 font-medium">GSTIN</th>
              <th className="py-2 font-medium">Username</th>
              <th className="py-2 font-medium">Changed</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.data.map((r) => (
              <tr key={r.gstin} className="border-b border-stroke-soft-200 last:border-0">
                <td className="py-2.5 font-mono">{r.gstin}</td>
                <td className="py-2.5">{r.username}</td>
                <td className="py-2.5 text-text-sub-600">{ago(r.updated_at)}</td>
                <td className="py-2.5 text-right">
                  <button className="text-label-xs text-error-base hover:underline" onClick={() => confirm(`Remove the portal login for ${r.gstin}?`) && drop.mutate(r.gstin)}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-start gap-3">
        <Field label="GSTIN" name="gstin" value={f.gstin} onChange={(v) => set('gstin')(v.toUpperCase())} error={err.gstin} mono />
        <Field label="Portal username" name="portal_username" value={f.username} onChange={set('username')} error={err.username} />
        <Field label="Portal password" name="portal_password" type="password" value={f.password} onChange={set('password')} error={err.password} autoComplete="new-password" />
        <Button.Root size="small" className="mt-6" onClick={() => save.mutate()} disabled={save.isPending || !f.gstin}>
          Add or change
        </Button.Root>
      </div>
      {save.error && Object.keys(err).length === 0 && <div className="mt-3"><Problem>{save.error.message}</Problem></div>}
    </Card>
  )
}

function History({ o }: { o: Org }) {
  const acts = useQuery({ queryKey: ['actions', { target: o.id }], queryFn: () => api<Action[]>(`actions/?target=${o.id}`) })
  const [open, setOpen] = useState<number | null>(null)
  return (
    <Card title="What was done here" action={<Link to="/activity" className="text-label-xs text-text-sub-600 hover:underline">All activity</Link>}>
      {acts.isPending && <Spinner />}
      {acts.data?.length === 0 && <p className="text-paragraph-sm text-text-soft-400">Nothing from the console yet.</p>}
      <ul className="flex flex-col">
        {acts.data?.slice(0, 15).map((a) => (
          <li key={a.id} className="border-b border-stroke-soft-200 py-2.5 last:border-0">
            <button className="flex w-full items-center gap-3 text-left" onClick={() => setOpen(open === a.id ? null : a.id)}>
              <span className="w-32 shrink-0 text-paragraph-xs text-text-soft-400">{when(a.created_at)}</span>
              <span className="text-label-sm">{a.kind_label}</span>
              <span className="truncate text-paragraph-xs text-text-sub-600">{describe(a)}</span>
              <span className="ml-auto flex items-center gap-2">
                <span className="text-paragraph-xs text-text-soft-400">{a.by}</span>
                <Pill tone={actionTone(a.status)}>{actionWord(a.status)}</Pill>
              </span>
            </button>
            {open === a.id && a.log && <div className="mt-2"><ActionProgress id={a.id} /></div>}
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function describe(a: Action): string {
  const args = a.args as Record<string, unknown>
  if (a.kind === 'move') return `to ${args.to === 'own' ? `own database ${args.db_name ?? ''} on ${args.db_host ?? ''}` : 'the shared database'}`
  if (a.kind === 'portal_login') return `${args.gstin}${args.removed ? ' removed' : ` · ${args.username}`}`
  if (a.kind === 'sign_in') return args.from ? `from ${args.from}` : ''
  if (a.kind === 'create') return `${args.name ?? ''}${args.own_database ? ' · own database' : ''}`
  if (a.kind === 'edit' || a.kind === 'plan')
    return Object.entries(args)
      .map(([k, v]) => {
        const c = v as { from: unknown; to: unknown }
        const show = (x: unknown) => (Array.isArray(x) ? x.join(', ') || '—' : x === null || x === '' ? '—' : String(x))
        return `${k.replace(/_/g, ' ')}: ${show(c.from)} → ${show(c.to)}`
      })
      .join(' · ')
  return ''
}
