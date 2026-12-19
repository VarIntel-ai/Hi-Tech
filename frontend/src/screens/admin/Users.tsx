import {
  RiAddLine, RiCheckLine, RiKey2Line, RiLockPasswordLine, RiRefreshLine, RiSearchLine, RiShieldUserLine, RiUserForbidLine,
  RiUserFollowLine, RiUserSettingsLine,
} from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'
import { api, qs } from '../../api/client'
import { useSession } from '../../auth/session'
import {
  Button, Card, Checkbox, EmptyRow, ErrorBanner, Field, fieldError, FilterBar, HintText, Modal, Notice, PageHeader, Select, StatusBadge,
  Table, Td, TextInput, Th, Tr, cn, useDebounced,
} from '../../components/ui'
import { dateTime } from '../../format'
import { Cards } from '../../components/CardList'
import { useIsPhone } from '../../platform/screen'

/** `standard`: one of the seven plant roles; the others are older roles kept for people who still have them. */
interface Role { id: number; name: string; users: number; permissions: number; note: string; standard?: boolean }
interface Limits { account_groups: number[]; item_types: string[]; series_codes: string[] }
interface ManagedUser {
  id: number; username: string; first_name: string; last_name: string; email: string; phone: string; designation: string
  role_tag: string; manager_right: boolean; order_value_limit: string; limits: Limits
  is_active: boolean; is_superuser: boolean; roles: number[]; role_names: string[]; company_ids: number[]
  must_change_password: boolean; password_changed_at: string | null; last_login: string | null; date_joined: string
}
interface LimitOptions {
  account_groups: { id: number; name: string; has_parties: boolean }[]
  item_types: { value: string; label: string }[]
  series: { code: string; name: string; doc_types: string[] }[]
  role_tags: string[]
}
const NO_LIMITS: Limits = { account_groups: [], item_types: [], series_codes: [] }

const fullName = (u: Pick<ManagedUser, 'first_name' | 'last_name' | 'username'>) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username
const initials = (s: string) => s.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

/** A readable random password: three words-ish chunks and digits, e.g. "Kito-Rame-47". */
function suggestPassword() {
  const c = 'bcdfghjklmnprstvz', v = 'aeiou'
  const rnd = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n
  const chunk = () => c[rnd(c.length)].toUpperCase() + v[rnd(5)] + c[rnd(c.length)] + v[rnd(5)]
  return `${chunk()}-${chunk()}-${10 + rnd(90)}`
}

export function UsersScreen() {
  const { can, user: me } = useSession()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('true')
  const [role, setRole] = useState('')
  const [editing, setEditing] = useState<ManagedUser | 'new' | null>(null)
  const [resetting, setResetting] = useState<ManagedUser | null>(null)
  const [given, setGiven] = useState<{ name: string; username: string; password: string } | null>(null)
  const debounced = useDebounced(search, 250)
  const users = useQuery({
    queryKey: ['/users', debounced, status, role],
    queryFn: () => api<ManagedUser[]>(`/users/${qs({ search: debounced, is_active: status, role })}`),
  })
  const roles = useQuery({ queryKey: ['/users/roles'], queryFn: () => api<Role[]>('/users/roles/') })
  const rows = users.data ?? []
  const isPhone = useIsPhone()

  return (
    <div>
      <PageHeader title="Users & roles" code="S9002" icon={RiUserSettingsLine}
        description="Who can sign in, what each person may do, and their passwords. Switch people off when they leave; their entries stay in the records.">
        {can('auth.add_user') && <Button tone="primary" icon={RiAddLine} onClick={() => setEditing('new')}>New user</Button>}
      </PageHeader>
      <ErrorBanner error={users.error ?? roles.error} />
      {given && (
        <Notice tone="success" className="mb-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Give <b>{given.name}</b> these details in person:</span>
            <span>username <code className="rounded bg-bg-white-0 px-1.5 py-0.5 font-mono">{given.username}</code></span>
            <span>temporary password <code className="rounded bg-bg-white-0 px-1.5 py-0.5 font-mono">{given.password}</code></span>
            <span className="text-text-sub-600">They choose their own at the first sign-in. Don't send passwords by WhatsApp or email.</span>
            <button type="button" className="ml-auto text-label-xs text-text-sub-600 underline" onClick={() => setGiven(null)}>Hide</button>
          </div>
        </Notice>
      )}
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <Card flush>
          <FilterBar>
            <TextInput icon={RiSearchLine} className="w-64" placeholder="Name, username, email" aria-label="Search" value={search} onChange={setSearch} />
            <Select aria-label="Status" className="w-40" value={status} onChange={setStatus} placeholder="Everyone"
              options={[{ value: 'true', label: 'Active' }, { value: 'false', label: 'Switched off' }]} />
            <Select aria-label="Role" className="w-48" value={role} onChange={setRole} placeholder="All roles"
              options={(roles.data ?? []).map((r) => ({ value: String(r.id), label: r.name }))} />
          </FilterBar>
          {isPhone ? (
          <div className="p-2">
            <Cards items={rows} getKey={(u) => u.id} empty={users.isLoading ? 'Loading…' : 'No users match.'}
              onOpen={can('auth.change_user') ? (u) => { if (!(u.is_superuser && !me?.is_superuser)) setEditing(u) } : undefined}
              render={(u) => (
                <span className="flex min-w-0 flex-col gap-1.5 text-left">
                  <span className="flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate text-label-md text-text-strong-950">{fullName(u)}{u.id === me?.id && <span className="ml-1.5 text-paragraph-xs text-text-soft-400">(you)</span>}</span>
                      <span className="block truncate text-paragraph-sm text-text-sub-600">{[u.username, u.role_tag, u.designation].filter(Boolean).join(' · ')}</span>
                    </span>
                    {!u.is_active ? <StatusBadge status="X" label="switched off" />
                      : u.must_change_password ? <StatusBadge status="D" label="temporary password" />
                      : <StatusBadge status="P" label="active" />}
                  </span>
                  <span className="flex flex-wrap gap-1">
                    {u.is_superuser && <span className="rounded-md bg-feature-lighter px-1.5 py-0.5 text-label-xs text-feature-base">Super administrator</span>}
                    {u.role_names.map((r) => <span key={r} className="rounded-md bg-bg-weak-50 px-1.5 py-0.5 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">{r}</span>)}
                  </span>
                  <span className="text-paragraph-xs text-text-sub-600">Last sign-in {u.last_login ? dateTime(u.last_login) : 'never'}</span>
                </span>
              )} />
          </div>
          ) : (
          <div className="p-2">
            <Table>
              <thead><tr><Th>Person</Th><Th>Roles</Th><Th>Last sign-in</Th><Th>Status</Th><Th /></tr></thead>
              <tbody>
                {rows.map((u) => (
                  <Tr key={u.id} onClick={can('auth.change_user') && !(u.is_superuser && !me?.is_superuser) ? () => setEditing(u) : undefined}>
                    <Td>
                      <div className="flex items-center gap-3">
                        <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-full text-label-xs ring-1 ring-inset',
                          u.is_active ? 'bg-primary-alpha-10 text-primary-base ring-primary-alpha-16' : 'bg-bg-weak-50 text-text-soft-400 ring-stroke-soft-200')}>
                          {initials(fullName(u))}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-label-sm text-text-strong-950">{fullName(u)}{u.id === me?.id && <span className="ml-1.5 text-paragraph-xs text-text-soft-400">(you)</span>}</div>
                          <div className="truncate text-paragraph-xs text-text-sub-600">{[u.username, u.role_tag, u.designation].filter(Boolean).join(' · ')}</div>
                        </div>
                      </div>
                    </Td>
                    <Td>
                      <div className="flex flex-wrap gap-1">
                        {u.is_superuser && <span className="rounded-md bg-feature-lighter px-1.5 py-0.5 text-label-xs text-feature-base">Super administrator</span>}
                        {u.role_names.map((r) => <span key={r} className="rounded-md bg-bg-weak-50 px-1.5 py-0.5 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">{r}</span>)}
                        {u.manager_right && <span className="rounded-md bg-primary-alpha-10 px-1.5 py-0.5 text-label-xs text-primary-base">Manager right</span>}
                      </div>
                    </Td>
                    <Td muted className="whitespace-nowrap">{u.last_login ? dateTime(u.last_login) : 'Never'}</Td>
                    <Td>
                      {!u.is_active ? <StatusBadge status="X" label="switched off" />
                        : u.must_change_password ? <StatusBadge status="D" label="temporary password" />
                        : <StatusBadge status="P" label="active" />}
                    </Td>
                    <Td align="right" onClick={(e) => e.stopPropagation()}>
                      {can('auth.change_user') && u.is_active && u.id !== me?.id && !(u.is_superuser && !me?.is_superuser) &&
                        <Button size="xsmall" icon={RiKey2Line} onClick={() => setResetting(u)}>Reset password</Button>}
                    </Td>
                  </Tr>
                ))}
                {!users.isLoading && rows.length === 0 && <EmptyRow colSpan={5} icon={RiUserSettingsLine}>No users match.</EmptyRow>}
              </tbody>
            </Table>
          </div>
          )}
        </Card>
        <Card title="Roles" description="A person can have more than one role." icon={RiShieldUserLine}>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {(roles.data ?? []).map((r, i, all) => (
              <li key={r.id} className={cn(!r.standard && 'opacity-70')}>
                {!r.standard && all[i - 1]?.standard && (
                  <div className="mb-3 border-t border-stroke-soft-200 pt-3 text-label-xs uppercase tracking-wide text-text-soft-400">Older roles</div>
                )}
                <button type="button" className="w-full text-left" onClick={() => setRole(role === String(r.id) ? '' : String(r.id))}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn('text-label-sm', role === String(r.id) ? 'text-primary-base' : 'text-text-strong-950')}>{r.name}</span>
                    <span className="text-paragraph-xs tabular-nums text-text-sub-600">{r.users} {r.users === 1 ? 'person' : 'people'}</span>
                  </div>
                  {r.note && <div className="text-paragraph-xs text-text-sub-600">{r.note}</div>}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      {editing && <UserDialog user={editing === 'new' ? null : editing} roles={roles.data ?? []} users={rows} onClose={() => setEditing(null)}
        onCreated={(u, password) => setGiven({ name: fullName(u), username: u.username, password })} />}
      {resetting && <ResetDialog user={resetting} onClose={() => setResetting(null)}
        onDone={(password) => setGiven({ name: fullName(resetting), username: resetting.username, password })} />}
    </div>
  )
}

function UserDialog({ user, roles, users, onClose, onCreated }: {
  user: ManagedUser | null; roles: Role[]; users: ManagedUser[]; onClose: () => void; onCreated: (u: ManagedUser, password: string) => void
}) {
  const { companies, company, user: me } = useSession()
  const queryClient = useQueryClient()
  const isNew = user === null
  const self = user?.id === me?.id
  const [f, setF] = useState(() => ({
    username: user?.username ?? '', first_name: user?.first_name ?? '', last_name: user?.last_name ?? '', email: user?.email ?? '',
    phone: user?.phone ?? '', designation: user?.designation ?? '', roles: user?.roles ?? [] as number[],
    companies: user?.company_ids ?? (company ? [company.id] : []), is_active: user?.is_active ?? true, password: isNew ? suggestPassword() : '',
    role_tag: user?.role_tag ?? '', manager_right: user?.manager_right ?? false, order_value_limit: user?.order_value_limit ?? '0',
    limits: user?.limits ?? NO_LIMITS,
  }))
  const options = useQuery({ queryKey: ['/users/limit-options'], queryFn: () => api<LimitOptions>('/users/limit-options/') })
  const [copiedFrom, setCopiedFrom] = useState('')
  // Copy rights from another user (old program: "Copy From other User"): roles, companies, role tag, Manager Right,
  // order value limit and limits. Name, username and contact details stay.
  const copyFrom = (id: string) => {
    setCopiedFrom(id)
    const src = users.find((u) => String(u.id) === id)
    if (!src) return
    set({ roles: src.roles, companies: src.company_ids, role_tag: src.role_tag, manager_right: src.manager_right,
      order_value_limit: src.order_value_limit, limits: src.limits })
  }
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }))
  const save = useMutation({
    mutationFn: () => {
      const { password, ...rest } = f
      const body = isNew ? { ...rest, password } : self ? { first_name: f.first_name, last_name: f.last_name, email: f.email, phone: f.phone, designation: f.designation, role_tag: f.role_tag } : rest
      return api<ManagedUser>(isNew ? '/users/' : `/users/${user!.id}/`, { method: isNew ? 'POST' : 'PATCH', json: body })
    },
    onSuccess: (u) => {
      queryClient.invalidateQueries({ queryKey: ['/users'] })
      queryClient.invalidateQueries({ queryKey: ['/users/roles'] })
      if (isNew) onCreated(u, f.password)
      onClose()
    },
  })
  const err = (n: string) => fieldError(save.error, n)
  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])
  const toggleText = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  // The seven plant roles in the order of the flow; older roles only on request or when this person still has one.
  const plantRoles = useMemo(() => roles.filter((r) => r.standard), [roles])
  const olderRoles = useMemo(() => roles.filter((r) => !r.standard).sort((a, b) => a.name.localeCompare(b.name)), [roles])
  const roleBox = (r: Role) => (
    <label key={r.id} className={cn('flex cursor-pointer gap-3 rounded-xl p-3 ring-1 ring-inset transition',
      f.roles.includes(r.id) ? 'bg-primary-alpha-10 ring-primary-alpha-24' : 'ring-stroke-soft-200 hover:bg-bg-weak-50', self && 'pointer-events-none opacity-60')}>
      <Checkbox label="" checked={f.roles.includes(r.id)} onChange={() => set({ roles: toggle(f.roles, r.id) })} disabled={self} />
      <span>
        <span className="block text-label-sm text-text-strong-950">{r.name}</span>
        <span className="block text-paragraph-xs text-text-sub-600">{r.note}</span>
      </span>
    </label>
  )

  return (
    <Modal wide title={isNew ? 'New user' : `Edit ${fullName(user!)}`} icon={RiUserSettingsLine}
      description={isNew ? 'They sign in with the username and the temporary password below, then choose their own.' : undefined}
      onClose={onClose}
      footer={<>
        {!isNew && !self && (f.is_active
          ? <Button tone="danger" icon={RiUserForbidLine} className="mr-auto" onClick={() => set({ is_active: false })}>Switch off</Button>
          : <Button icon={RiUserFollowLine} className="mr-auto" onClick={() => set({ is_active: true })}>Switch back on</Button>)}
        <Button onClick={onClose}>Cancel</Button>
        <Button tone="primary" icon={RiCheckLine} disabled={save.isPending} onClick={() => save.mutate()}>{isNew ? 'Create user' : 'Save'}</Button>
      </>}>
      <ErrorBanner error={save.error && !Object.keys(f).some((k) => err(k)) ? save.error : null} />
      {!f.is_active && <Notice tone="warning" className="mb-3">Switched off: this person can't sign in. Their past entries stay.</Notice>}
      {!self && (
        <Field label="Copy rights from" hint="Fills in roles, companies, role tag, Manager Right, order limit and limits from another person. Check them, then save." className="mb-4">
          <Select value={copiedFrom} onChange={copyFrom} placeholder="Pick a person to copy from"
            options={users.filter((u) => u.id !== user?.id && !u.is_superuser).map((u) => ({ value: String(u.id), label: `${fullName(u)} (${u.username})` }))} />
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First name" error={err('first_name')}><TextInput value={f.first_name} onChange={(v) => set({ first_name: v })} maxLength={150} /></Field>
        <Field label="Last name" error={err('last_name')}><TextInput value={f.last_name} onChange={(v) => set({ last_name: v })} maxLength={150} /></Field>
        <Field label="Username" required error={err('username')} hint="Used to sign in; small letters, no spaces">
          <TextInput value={f.username} onChange={(v) => set({ username: v.toLowerCase().replace(/\s/g, '') })} maxLength={150} autoCapitalize="none" />
        </Field>
        <Field label="Designation" error={err('designation')}><TextInput value={f.designation} onChange={(v) => set({ designation: v })} maxLength={60} placeholder="Billing executive" /></Field>
        <Field label="Role (old program)" error={err('role_tag')} hint="A name tag only, as in the old program. Rights come from the roles below.">
          <Select value={f.role_tag} onChange={(v) => set({ role_tag: v })} placeholder="None"
            options={(options.data?.role_tags ?? []).map((t) => ({ value: t, label: t }))} />
        </Field>
        <Field label="Email" error={err('email')}><TextInput type="email" value={f.email} onChange={(v) => set({ email: v })} /></Field>
        <Field label="Mobile" error={err('phone')}><TextInput inputMode="tel" value={f.phone} onChange={(v) => set({ phone: v.replace(/[^\d+]/g, '') })} maxLength={15} /></Field>
        {isNew && (
          <Field label="Temporary password" required error={err('password')} full hint="Tell them in person. They must change it when they first sign in.">
            <div className="flex gap-2">
              <TextInput className="flex-1" inputClassName="font-mono" value={f.password} onChange={(v) => set({ password: v })} autoComplete="new-password" />
              <Button icon={RiRefreshLine} onClick={() => set({ password: suggestPassword() })}>New one</Button>
            </div>
          </Field>
        )}
      </div>

      <div className="mt-5">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-label-sm text-text-strong-950">Roles</span>
          {err('roles') && <span className="text-paragraph-xs text-error-base">{err('roles')}</span>}
        </div>
        {self && <HintText className="mb-2">You can't change your own roles. Ask another administrator.</HintText>}
        <div className="grid gap-2 sm:grid-cols-2">
          {plantRoles.map((r) => roleBox(r))}
        </div>
        {olderRoles.length > 0 && (
          <details className="mt-3" open={olderRoles.some((r) => f.roles.includes(r.id))}>
            <summary className="cursor-pointer text-label-xs text-text-sub-600">Older roles ({olderRoles.length}) — kept for people who still have them</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {olderRoles.map((r) => roleBox(r))}
            </div>
          </details>
        )}
      </div>

      <div className="mt-5">
        <span className="mb-2 block text-label-sm text-text-strong-950">Extra rights</span>
        {self && <HintText className="mb-2">You can't change your own rights. Ask another administrator.</HintText>}
        <div className={cn('grid gap-3 sm:grid-cols-2', self && 'pointer-events-none opacity-60')}>
          <label className={cn('flex cursor-pointer gap-3 rounded-xl p-3 ring-1 ring-inset transition',
            f.manager_right ? 'bg-primary-alpha-10 ring-primary-alpha-24' : 'ring-stroke-soft-200 hover:bg-bg-weak-50')}>
            <Checkbox label="" checked={f.manager_right} onChange={(v) => set({ manager_right: v })} disabled={self} />
            <span>
              <span className="block text-label-sm text-text-strong-950">Manager Right</span>
              <span className="block text-paragraph-xs text-text-sub-600">May approve and authorise: purchase orders, indents, receipts, suppliers, work orders, BOMs, check sheets, held parts.</span>
            </span>
          </label>
          <Field label="Order value limit (Rs.)" error={err('order_value_limit')} hint="Highest purchase order value this person may authorise. 0 = no limit.">
            <TextInput inputMode="decimal" value={f.order_value_limit} disabled={self}
              onChange={(v) => set({ order_value_limit: v.replace(/[^\d.]/g, '') })} />
          </Field>
        </div>
      </div>

      <div className={cn('mt-5', self && 'pointer-events-none opacity-60')}>
        <div className="mb-1 flex items-baseline justify-between">
          <span className="text-label-sm text-text-strong-950">Limits in {company?.name}</span>
          {err('limits') && <span className="text-paragraph-xs text-error-base">{err('limits')}</span>}
        </div>
        <HintText className="mb-3">Like the old program: tick what this person may see and pick. Nothing ticked in a box means everything.</HintText>
        <div className="grid gap-3 lg:grid-cols-3">
          <LimitBox title="Customer / supplier account groups" count={f.limits.account_groups.length}>
            {(options.data?.account_groups ?? []).filter((g) => g.has_parties || f.limits.account_groups.includes(g.id)).map((g) => (
              <Checkbox key={g.id} label={g.name} checked={f.limits.account_groups.includes(g.id)} disabled={self}
                onChange={() => set({ limits: { ...f.limits, account_groups: toggle(f.limits.account_groups, g.id) } })} />
            ))}
          </LimitBox>
          <LimitBox title="Item types" count={f.limits.item_types.length}>
            {(options.data?.item_types ?? []).map((t) => (
              <Checkbox key={t.value} label={t.label} checked={f.limits.item_types.includes(t.value)} disabled={self}
                onChange={() => set({ limits: { ...f.limits, item_types: toggleText(f.limits.item_types, t.value) } })} />
            ))}
          </LimitBox>
          <LimitBox title="Number series" count={f.limits.series_codes.length}>
            {(options.data?.series ?? []).map((x) => (
              <Checkbox key={x.code} label={`${x.code} – ${x.doc_types.join(', ')}`} checked={f.limits.series_codes.includes(x.code)} disabled={self}
                onChange={() => set({ limits: { ...f.limits, series_codes: toggleText(f.limits.series_codes, x.code) } })} />
            ))}
          </LimitBox>
        </div>
      </div>

      {companies.length > 1 && (
        <div className="mt-5">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-label-sm text-text-strong-950">Companies</span>
            {err('companies') && <span className="text-paragraph-xs text-error-base">{err('companies')}</span>}
          </div>
          <div className="flex flex-wrap gap-4">
            {companies.map((c) => (
              <Checkbox key={c.id} label={`${c.code} – ${c.name}`} checked={f.companies.includes(c.id)} disabled={self}
                onChange={() => set({ companies: toggle(f.companies, c.id) })} />
            ))}
          </div>
        </div>
      )}
      {!isNew && (
        <p className="mt-5 text-paragraph-xs text-text-soft-400">
          Last sign-in {user!.last_login ? dateTime(user!.last_login) : 'never'} · password {user!.password_changed_at ? `changed ${dateTime(user!.password_changed_at)}` : 'not changed yet'}
        </p>
      )}
    </Modal>
  )
}

function LimitBox({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <div className="rounded-xl p-3 ring-1 ring-inset ring-stroke-soft-200">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <span className="text-label-xs text-text-strong-950">{title}</span>
        <span className="text-paragraph-xs text-text-soft-400">{count ? `${count} ticked` : 'all'}</span>
      </div>
      <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">{children}</div>
    </div>
  )
}

function ResetDialog({ user, onClose, onDone }: { user: ManagedUser; onClose: () => void; onDone: (password: string) => void }) {
  const queryClient = useQueryClient()
  const [password, setPassword] = useState(suggestPassword)
  const reset = useMutation({
    mutationFn: () => api<ManagedUser>(`/users/${user.id}/reset-password/`, { method: 'POST', json: { password } }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/users'] }); onDone(password); onClose() },
  })
  return (
    <Modal title={`Reset password for ${fullName(user)}`} icon={RiLockPasswordLine}
      description="They are signed out everywhere and must choose a new password when they sign in with this one."
      onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button tone="primary" icon={RiKey2Line} disabled={reset.isPending} onClick={() => reset.mutate()}>Set temporary password</Button></>}>
      <Field label="Temporary password" error={fieldError(reset.error, 'password')}>
        <div className="flex gap-2">
          <TextInput className="flex-1" inputClassName="font-mono" value={password} onChange={setPassword} autoComplete="new-password" />
          <Button icon={RiRefreshLine} onClick={() => setPassword(suggestPassword())}>New one</Button>
        </div>
      </Field>
      {reset.error && !fieldError(reset.error, 'password') ? <div className="mt-3"><ErrorBanner error={reset.error} /></div> : null}
    </Modal>
  )
}
