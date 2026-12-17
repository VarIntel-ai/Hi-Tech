import {
  RiApps2Line, RiBuilding2Line, RiSubtractLine, RiLockPasswordLine, RiUserSettingsLine,
  RiArrowRightSLine, RiCheckLine, RiCloseLine, RiComputerLine, RiExpandUpDownLine, RiHome5Line, RiLogoutBoxRLine,
  RiMenuLine, RiMenuFoldLine, RiMenuUnfoldLine, RiMoonLine, RiSunLine, RiContrastDrop2Line,
} from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import * as Dropdown from '../alignui/dropdown'
import { api } from '../api/client'
import { useSession } from '../auth/session'
import { findMenuItem, MODULES, type MenuItem } from '../menu'
import { useTheme, type ThemeMode } from '../theme'
import { FactoryBackdrop } from '../screens/auth/Backdrop'
import { ChangePasswordForm } from '../screens/auth/Login'
import { HeaderSearch } from '../screens/home/search'
import { ScreenOutlet } from './ScreenOutlet'
import { Card, cn, Modal, Notice } from './ui'

function initials(text: string) {
  return text
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
}

/** The group's name and logo (Administration → Group Branding); without them, the unit's own name and initials. */
export interface Branding { name: string; logo: string | null }
export function useBranding() {
  return useQuery({ queryKey: ['/branding'], queryFn: () => api<Branding>('/branding/'), staleTime: 5 * 60_000 })
}

function GroupMark() {
  const { company } = useSession()
  const branding = useBranding().data
  const name = branding?.name || company?.name || 'ERP'
  // A logo that fails to load (file gone) falls back to the initials.
  const [broken, setBroken] = useState<string | null>(null)
  return (
    <NavLink to="/" title="Home" className="flex min-w-0 items-center gap-2.5 rounded-xl p-1 no-underline hover:no-underline">
      {branding?.logo && broken !== branding.logo
        ? <img src={branding.logo} alt="" onError={() => setBroken(branding.logo)} className="size-9 shrink-0 rounded-[10px] bg-bg-white-0 object-contain ring-1 ring-inset ring-stroke-soft-200" />
        : <div className="side-logo">{initials(name)}</div>}
      <span className="hidden truncate text-label-md text-text-strong-950 sm:block">{name}</span>
    </NavLink>
  )
}

/**
 * The frame round every screen. The header (group logo, the one search, the unit picker, your profile) and the menu
 * below it are one surface with no line between them; the screen sits inside as a single card. Hiding the menu shrinks
 * it to a strip of icons: the header stays as it is. There are no screen tabs: use the browser's back and forward, the
 * search, or open a screen in a new browser tab.
 */
export function Shell() {
  const { company, units, user } = useSession()
  const location = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  // Hiding the menu is remembered on this computer.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('erp.sidebar.hidden') === '1')
  useEffect(() => { localStorage.setItem('erp.sidebar.hidden', collapsed ? '1' : '0') }, [collapsed])
  // See-through (glass) look: the theme shows through the header and menu. Each person's own choice on this computer.
  const glassKey = `erp.nav.glass.${user?.username ?? ''}`
  const [glass, setGlass] = useState(() => localStorage.getItem(glassKey) === '1')
  useEffect(() => { setGlass(localStorage.getItem(glassKey) === '1') }, [glassKey])
  useEffect(() => {
    document.documentElement.classList.toggle('glass-nav', glass)
    return () => document.documentElement.classList.remove('glass-nav')
  }, [glass])
  const toggleGlass = () => setGlass((g) => { localStorage.setItem(glassKey, g ? '0' : '1'); return !g })

  // Close the phone menu after navigating.
  useEffect(() => { setMenuOpen(false) }, [location.pathname])

  // The module the menu shows. It follows the open screen when the address changes, and the person's own pick
  // (a module button, or a module icon while the menu is hidden) otherwise. Kept here so hiding and showing the
  // menu does not lose it.
  const [picked, setPicked] = useState(() => localStorage.getItem('erp.module') ?? '')
  useEffect(() => {
    const hit = findMenuItem(location.pathname)
    if (hit) setPicked(hit.module.label)
  }, [location.pathname])
  useEffect(() => { localStorage.setItem('erp.module', picked) }, [picked])

  return (
    <div className="shell-themed app-frame min-h-screen">
      <header className="app-chrome app-header no-print fixed inset-x-0 top-0 z-40 flex h-14 items-center gap-2 px-3 lg:gap-3">
        <button type="button" onClick={() => setMenuOpen(true)} aria-label="Open menu"
          className="chrome-btn flex size-9 shrink-0 items-center justify-center rounded-lg text-text-sub-600 hover:bg-bg-weak-50 lg:hidden">
          <RiMenuLine className="size-5" />
        </button>
        <div className={cn('flex min-w-0 shrink-0 items-center gap-1 lg:transition-[width] lg:duration-200', collapsed ? 'lg:w-auto' : 'lg:w-[248px]')}>
          <div className="min-w-0 flex-1"><GroupMark /></div>
          <button type="button" onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? 'Show menu' : 'Hide menu'} aria-label={collapsed ? 'Show menu' : 'Hide menu'} aria-pressed={collapsed}
            className="chrome-btn hidden size-8 shrink-0 items-center justify-center rounded-lg text-text-sub-600 transition hover:bg-bg-weak-50 hover:text-text-strong-950 lg:flex">
            {collapsed ? <RiMenuUnfoldLine className="size-5" /> : <RiMenuFoldLine className="size-5" />}
          </button>
        </div>
        <HeaderSearch className="mx-auto min-w-0 max-w-[560px] flex-1" />
        <CompanySwitcher />
        <button type="button" onClick={toggleGlass} aria-pressed={glass}
          title={glass ? 'Solid look' : 'See-through look'} aria-label={glass ? 'Make the header and menu solid' : 'Make the header and menu see-through'}
          className={cn('glass-btn', glass && 'is-on')}>
          <RiContrastDrop2Line className="size-[18px]" />
        </button>
        <NavLink to="/apps" title="All apps" aria-label="All apps"
          className="chrome-btn flex size-9 shrink-0 items-center justify-center rounded-lg text-text-sub-600 transition hover:bg-bg-weak-50 hover:text-text-strong-950">
          <RiApps2Line className="size-5" />
        </NavLink>
      </header>

      {menuOpen && <div className="fixed inset-0 z-40 bg-overlay lg:hidden" onClick={() => setMenuOpen(false)} aria-hidden="true" />}

      <aside
        className={cn(
          'app-chrome app-sidebar no-print fixed bottom-0 left-0 z-50 flex flex-col transition-[transform,width] duration-200',
          'top-0 w-[272px] lg:top-14 lg:z-30 lg:translate-x-0',
          collapsed ? 'lg:w-[60px]' : 'lg:w-[260px]',
          menuOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-label="Main menu"
      >
        <div className="flex items-center justify-between p-3 lg:hidden">
          <GroupMark />
          <button type="button" className="flex size-8 items-center justify-center rounded-lg text-text-sub-600" onClick={() => setMenuOpen(false)} aria-label="Close menu">
            <RiCloseLine className="size-5" />
          </button>
        </div>
        {collapsed
          ? <><div className="hidden min-h-0 flex-1 lg:flex"><Rail onPick={(m) => { setPicked(m); setCollapsed(false) }} /></div><div className="flex min-h-0 flex-1 flex-col lg:hidden"><Navigation picked={picked} onPick={setPicked} /></div></>
          : <Navigation picked={picked} onPick={setPicked} />}
        {/* who is signed in: at the foot of the menu, under a line */}
        <div className={cn('shrink-0 border-t border-stroke-soft-200 p-2', collapsed && 'lg:flex lg:justify-center lg:px-0')}>
          <UserMenu compact={collapsed} />
        </div>
      </aside>

      {/* the screen: one card on the same surface as the header and menu */}
      <div className={cn('app-chrome app-work-gap pt-14 transition-[padding] duration-200', collapsed ? 'lg:pl-[60px]' : 'lg:pl-[260px]')}>
        <div className="shell-work relative mx-2 mb-2 lg:ml-0">
          <div aria-hidden className="shell-home-bg no-print"><FactoryBackdrop spread /></div>
          <main className="relative z-[1] mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            <LicenceBanner />
            {company ? <ScreenOutlet key={`${company.id}:${units.map((u) => u.id).join(',')}`} /> : <NoCompany />}
          </main>
        </div>
      </div>
    </div>
  )
}

/** The menu shrunk to icons: Home, then one icon per module. Picking a module opens the menu on it. */
function Rail({ onPick }: { onPick: (module: string) => void }) {
  const modules = useModules()
  const location = useLocation()
  const active = findMenuItem(location.pathname)?.module.label
  return (
    <nav aria-label="Modules" className="flex w-full flex-col items-center gap-1 overflow-y-auto py-2">
      <NavLink to="/" end title="Home" aria-label="Home" className={({ isActive }) => cn('rail-btn', isActive && 'is-on')}>
        <RiHome5Line className="size-5" />
      </NavLink>
      <div className="my-1 h-px w-8 bg-stroke-soft-200" />
      {modules.map((m) => (
        <button key={m.label} type="button" title={m.label} aria-label={m.label}
          onClick={() => onPick(m.label)}
          className={cn('rail-btn', m.label === active && 'is-on')}>
          <m.icon className="size-5" />
        </button>
      ))}
    </nav>
  )
}

/** The old program's modules, keeping only the screens this user may open; empty modules are hidden. */
export function useModules() {
  const { can } = useSession()
  return useMemo(
    () =>
      MODULES.map((m) => ({
        ...m,
        sections: m.sections.map((s) => ({ ...s, items: s.items.filter((i) => !i.perm || can(i.perm)) })).filter((s) => s.items.length),
      })).filter((m) => m.sections.length),
    [can],
  )
}

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback
  } catch {
    return fallback
  }
}



/** One screen in the module tree. */
function TreeItem({ item }: { item: MenuItem }) {
  return (
    <NavLink
      to={item.path}
      title={`${item.label} (${item.code})`}
      className={({ isActive }) =>
        cn(
          'side-leaf no-underline hover:no-underline',
          isActive && 'is-active',
        )
      }
    >
      <span className="truncate">{item.label}</span>
    </NavLink>
  )
}

/**
 * Sidebar laid out like the old CMC ERP V5: the module buttons sit at the bottom;
 * the module you pick shows its screens above them as a tree with sections that open
 * and close (+ / –). Opening a screen from the search switches to its module.
 */
function Navigation({ picked, onPick }: { picked: string; onPick: (module: string) => void }) {
  const modules = useModules()
  const location = useLocation()
  // Sections start closed (+), like the old program; the one holding the open screen unfolds by itself.
  const [opened, setOpened] = useState<string[]>(() => readJson<string[]>('erp.openSections', []))

  useEffect(() => {
    const hit = findMenuItem(location.pathname)
    if (!hit) return
    const sec = hit.module.sections.find((x) => x.items.includes(hit.item))
    const id = sec && `${hit.module.label}/${sec.label}`
    if (id) setOpened((o) => (o.includes(id) ? o : [...o, id]))
  }, [location.pathname])
  useEffect(() => { localStorage.setItem('erp.openSections', JSON.stringify(opened)) }, [opened])

  const current = modules.find((m) => m.label === picked) ?? modules[0]
  const activeModule = findMenuItem(location.pathname)?.module.label
  const toggle = (id: string) => setOpened((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))

  return (
    <>
      {/* No Home row: the logo at the top goes home. The screen list takes only the room it needs, so the modules sit
          right under it instead of at the foot of the menu; it scrolls when a module has more screens than fit. */}
      <nav className="min-h-0 shrink overflow-y-auto px-3 pb-3 pt-3" aria-label={current ? `${current.label} screens` : 'Screens'}>
        {current && (
          <div key={current.label} className="nav-tree">
            <div className="side-heading">
              <span className="truncate">{current.label}</span>
            </div>
            <div className="space-y-0.5">
              {current.sections.map((s) => {
                const id = `${current.label}/${s.label}`
                const open = opened.includes(id)
                return (
                  <div key={s.label}>
                    <button
                      type="button"
                      onClick={() => toggle(id)}
                      aria-expanded={open}
                      className={cn('side-group group', open && 'is-open')}
                    >
                      <RiArrowRightSLine className="side-caret size-4 shrink-0" aria-hidden="true" />
                      <span className="flex-1 truncate">{s.label}</span>
                      <span className="side-count">{s.items.length}</span>
                    </button>
                    {open && (
                      <div className="side-branch">
                        {s.items.map((i) => (
                          <TreeItem key={i.code} item={i} />
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </nav>
      <div className="side-modules" role="group" aria-label="Modules">
        {modules.map((m) => {
          const selected = m.label === current?.label
          return (
            <button
              key={m.label}
              type="button"
              onClick={() => onPick(m.label)}
              aria-pressed={selected}
              className={cn('side-module', selected && 'is-selected')}
            >
              <m.icon className={cn('size-4 shrink-0', selected ? 'text-primary-base' : 'text-text-soft-400')} />
              <span className="flex-1 truncate">{m.label}</span>
              {!selected && m.label === activeModule && <span className="size-1.5 rounded-full bg-primary-base" title="The screen you are on is in this module" />}
            </button>
          )
        })}
      </div>
      <div className="flex-1" aria-hidden="true" />
    </>
  )
}

/** Tick one, several or all units. Lists and reports show the ticked units together; new entries are made in one. */
function CompanySwitcher() {
  const { company, companies, units, pickUnits, switchCompany } = useSession()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<number[]>([])
  // The button always names the unit the screens work in; "+1" says how many more are ticked.
  const label = company?.name ?? 'No unit'
  const more = units.length > 1 ? units.length - 1 : 0
  const title = units.length > 1
    ? `Ticked: ${units.map((u) => u.name).join(', ')}. Screens work in ${company?.name}.`
    : company ? `${company.name} · GSTIN ${company.gstin || '—'}` : undefined
  const trigger = (
    <button type="button" disabled={companies.length < 2} title={title}
      className="unit-pick flex h-9 min-w-0 max-w-[240px] items-center gap-2 rounded-xl bg-bg-white-0 px-2.5 text-left ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50 disabled:hover:bg-bg-white-0">
      <RiBuilding2Line className="size-4 shrink-0 text-text-sub-600" />
      <span className="hidden min-w-0 flex-1 truncate text-label-sm text-text-strong-950 sm:block">{label}</span>
      {more > 0 && <span className="shrink-0 rounded-full bg-primary-alpha-10 px-1.5 text-label-xs text-primary-base">+{more}</span>}
      {companies.length > 1 && <RiExpandUpDownLine className="size-4 shrink-0 text-text-sub-600" />}
    </button>
  )
  if (companies.length < 2) return <div className="min-w-0 shrink">{trigger}</div>
  const toggle = (id: number) => setDraft((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]))
  const draftAll = draft.length === companies.length
  const apply = () => {
    setOpen(false)
    if (draft.length === 1) switchCompany(draft[0]!)
    else pickUnits(draft)
  }
  return (
    <div className="min-w-0 shrink">
      <Dropdown.Root open={open} onOpenChange={(o) => { setOpen(o); if (o) setDraft(units.map((u) => u.id)) }}>
        <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
        <Dropdown.Content align="end" className="glass-pop w-[300px]">
          <Dropdown.Label>Units to show</Dropdown.Label>
          <Dropdown.Item onSelect={(e) => { e.preventDefault(); setDraft(draftAll ? [company?.id ?? companies[0]!.id] : companies.map((c) => c.id)) }}>
            <Tick on={draftAll} partly={draft.length > 0 && !draftAll} />
            <span className="flex-1">All units</span>
            <span className="text-paragraph-xs text-text-soft-400">{companies.length}</span>
          </Dropdown.Item>
          <Dropdown.Separator />
          {companies.map((c) => (
            <Dropdown.Item key={c.id} onSelect={(e) => { e.preventDefault(); toggle(c.id) }}>
              <Tick on={draft.includes(c.id)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{c.name}</span>
                <span className="block truncate text-paragraph-xs text-text-sub-600">GSTIN {c.gstin || '—'}</span>
              </span>
              <button type="button" title={`Show only ${c.name}`}
                onClick={(e) => { e.stopPropagation(); setOpen(false); switchCompany(c.id) }}
                onPointerDown={(e) => e.stopPropagation()}
                className="rounded-md px-1.5 py-0.5 text-paragraph-xs text-text-sub-600 hover:bg-bg-weak-50 hover:text-text-strong-950">
                Only
              </button>
            </Dropdown.Item>
          ))}
          <Dropdown.Separator />
          <div className="flex items-center gap-2 px-2 pb-1 pt-1.5">
            <p className="flex-1 text-paragraph-xs text-text-sub-600">
              {!draft.length ? 'Tick at least one unit.'
                : draft.length > 1 ? `Lists, reports and home will show ${draft.length === companies.length ? 'all units' : `these ${draft.length} units`} together. Account books and GST returns stay in ${company && draft.includes(company.id) ? company.code : 'one unit'}.`
                : 'Every screen will show this unit only.'}
            </p>
            <button type="button" disabled={!draft.length} onClick={apply}
              className="shrink-0 rounded-lg bg-primary-base px-3 py-1.5 text-label-sm text-static-white transition hover:bg-primary-darker disabled:opacity-40">
              Apply
            </button>
          </div>
        </Dropdown.Content>
      </Dropdown.Root>
    </div>
  )
}

function Tick({ on, partly }: { on: boolean; partly?: boolean }) {
  return (
    <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded ring-1 ring-inset',
      on || partly ? 'bg-primary-base text-static-white ring-primary-base' : 'bg-bg-white-0 ring-stroke-sub-300')}>
      {on ? <RiCheckLine className="size-3.5" /> : partly ? <RiSubtractLine className="size-3.5" /> : null}
    </span>
  )
}

function UserMenu({ compact = false }: { compact?: boolean }) {
  const { user, logout, can } = useSession()
  const { mode, setMode } = useTheme()
  const navigate = useNavigate()
  const themes: { value: ThemeMode; label: string; icon: MenuItem['icon'] }[] = [
    { value: 'light', label: 'Light', icon: RiSunLine },
    { value: 'dark', label: 'Dark', icon: RiMoonLine },
    { value: 'system', label: "Auto (this computer's setting)", icon: RiComputerLine },
  ]
  const [changing, setChanging] = useState(false)
  const [changed, setChanged] = useState(false)
  const name = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || ''
  return (
    <>
    {changing && (
      <Modal title="Change my password" icon={RiLockPasswordLine} onClose={() => setChanging(false)}
        description="You stay signed in here; other places where you are signed in are signed out.">
        {changed ? <Notice tone="success">Password changed.</Notice> : <ChangePasswordForm onDone={() => setChanged(true)} />}
      </Modal>
    )}
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button type="button" title={name} aria-label={`Your profile: ${name}`}
          className={cn('chrome-btn flex min-w-0 items-center gap-2.5 rounded-xl p-1.5 text-left transition hover:bg-bg-weak-50', compact ? 'lg:w-auto' : 'w-full')}>
          <div className="side-avatar shrink-0">{initials(name || '?')}</div>
          <span className={cn('min-w-0 flex-1', compact && 'lg:hidden')}>
            <span className="block truncate text-label-sm text-text-strong-950">{name}</span>
            <span className="block truncate text-paragraph-xs text-text-sub-600">{user?.is_superuser ? 'Administrator' : user?.email || user?.username}</span>
          </span>
          <RiExpandUpDownLine className={cn('size-4 shrink-0 text-text-soft-400', compact && 'lg:hidden')} />
        </button>
      </Dropdown.Trigger>
      <Dropdown.Content side="top" align="start" className="glass-pop w-[260px]">
        <div className="px-2 pb-2 pt-1">
          <div className="truncate text-label-sm text-text-strong-950">{name}</div>
          <div className="truncate text-paragraph-xs text-text-sub-600">{user?.is_superuser ? 'Administrator' : user?.email || user?.username}</div>
        </div>
        <Dropdown.Separator />
        <Dropdown.Item onSelect={() => { setChanged(false); setChanging(true) }}>
          <Dropdown.ItemIcon as={RiLockPasswordLine} />
          Change my password
        </Dropdown.Item>
        {can('auth.view_user') && (
          <Dropdown.Item onSelect={() => navigate('/admin/users')}>
            <Dropdown.ItemIcon as={RiUserSettingsLine} />
            Users & roles
          </Dropdown.Item>
        )}
        <Dropdown.Separator />
        <Dropdown.Label>Theme</Dropdown.Label>
        {themes.map((t) => (
          <Dropdown.Item key={t.value} onSelect={(e) => { e.preventDefault(); setMode(t.value) }}>
            <Dropdown.ItemIcon as={t.icon} />
            <span className="flex-1">{t.label}</span>
            {mode === t.value && <Dropdown.ItemIcon as={RiCheckLine} className="text-primary-base" />}
          </Dropdown.Item>
        ))}
        <Dropdown.Separator />
        <Dropdown.Item onSelect={() => void logout()}>
          <Dropdown.ItemIcon as={RiLogoutBoxRLine} />
          Sign out
        </Dropdown.Item>
      </Dropdown.Content>
    </Dropdown.Root>
    </>
  )
}

function NoCompany() {
  return (
    <Card title="No company access">
      <p className="text-paragraph-sm text-text-sub-600">
        Your user is not linked to any company yet. Ask an administrator to add you to a company in Admin.
      </p>
    </Card>
  )
}

/** The subscription: administrators are warned once it has ended; past the grace date everyone sees that the app is
 *  read-only (the server refuses changes, except from Varintel). */
function LicenceBanner() {
  const { licence, can, user } = useSession()
  if (!licence || licence.state === 'ok') return null
  const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '')
  if (licence.state === 'read_only') {
    return (
      <div className="mb-4">
        <Notice tone="error">
          The subscription ended on {day(licence.valid_until)}, so the app is read-only: you can see and print everything, but nothing
          can be changed{user?.is_superuser ? ' (except by Varintel)' : ''}. Ask Varintel to renew it.
        </Notice>
      </div>
    )
  }
  if (!can('core.change_company') && !user?.is_superuser) return null
  return (
    <div className="mb-4">
      <Notice tone="warning">
        The subscription ended on {day(licence.valid_until)}.{licence.grace_until ? ` After ${day(licence.grace_until)} the app becomes read-only.` : ''} Ask Varintel to renew it.
      </Notice>
    </div>
  )
}
