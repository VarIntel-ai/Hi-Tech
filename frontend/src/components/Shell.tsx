import {
  RiApps2Line,
  RiLockPasswordLine, RiUserSettingsLine,
  RiArrowRightSLine, RiCheckLine, RiCloseLine, RiComputerLine, RiExpandUpDownLine, RiHome5Line, RiLogoutBoxRLine,
  RiMenuLine, RiMoonLine, RiSearchLine, RiSunLine, RiArrowLeftDoubleLine, RiArrowRightDoubleLine, RiContrastDrop2Line,
} from '@remixicon/react'
import { useEffect, useMemo, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import * as Command from '../alignui/command-menu'
import * as Dropdown from '../alignui/dropdown'
import * as Kbd from '../alignui/kbd'
import { useSession } from '../auth/session'
import { findMenuItem, MODULES, type MenuItem } from '../menu'
import { KeepAliveOutlet, TabBar, TabsProvider } from './Tabs'
import { useTheme, type ThemeMode } from '../theme'
import { FactoryBackdrop } from '../screens/auth/Backdrop'
import { ChangePasswordForm } from '../screens/auth/Login'
import { Card, cn, Modal, Notice } from './ui'

function initials(text: string) {
  return text
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
}

export function Shell() {
  const { company, user } = useSession()
  const location = useLocation()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  // ◀ hides the sidebar for more room (like the old program); remembered on this computer.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('erp.sidebar.hidden') === '1')
  useEffect(() => { localStorage.setItem('erp.sidebar.hidden', collapsed ? '1' : '0') }, [collapsed])
  // See-through (glass) menu: the theme shows through the menu and tab bar. Each person's own choice on this computer.
  const glassKey = `erp.nav.glass.${user?.username ?? ''}`
  const [glass, setGlass] = useState(() => localStorage.getItem(glassKey) === '1')
  useEffect(() => { setGlass(localStorage.getItem(glassKey) === '1') }, [glassKey])
  useEffect(() => {
    document.documentElement.classList.toggle('glass-nav', glass)
    return () => document.documentElement.classList.remove('glass-nav')
  }, [glass])
  const toggleGlass = () => setGlass((g) => { localStorage.setItem(glassKey, g ? '0' : '1'); return !g })

  // Close the mobile menu after navigating.
  useEffect(() => { setMenuOpen(false) }, [location.pathname])

  // Ctrl/⌘+K opens the menu search, like the old "type a menu code" box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <TabsProvider>
    <div className={cn('shell-themed min-h-screen transition-[padding] duration-200', collapsed ? 'lg:pl-14' : 'lg:pl-[272px]')}>
      {/* Mobile top bar */}
      <header className="app-sidebar no-print sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-stroke-soft-200 bg-bg-white-0 px-4 lg:hidden">
        <button
          type="button"
          className="flex size-9 items-center justify-center rounded-lg text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200"
          onClick={() => setMenuOpen(true)}
          aria-label="Open menu"
        >
          <RiMenuLine className="size-5" />
        </button>
        <span className="truncate text-label-md">{company?.name ?? 'ERP'}</span>
      </header>

      {menuOpen && <div className="fixed inset-0 z-40 bg-overlay lg:hidden" onClick={() => setMenuOpen(false)} aria-hidden="true" />}

      {/* With the menu hidden, a slim strip stays on the left: bring the menu back, go home, search. */}
      {collapsed && (
        <nav aria-label="Menu hidden" className="app-sidebar no-print fixed inset-y-0 left-0 z-40 hidden w-14 flex-col items-center gap-1 border-r border-stroke-soft-200 bg-bg-white-0 py-3 lg:flex">
          <button type="button" onClick={() => setCollapsed(false)} title="Show menu" aria-label="Show menu" className="rail-btn is-main">
            <RiArrowRightDoubleLine className="size-5" />
          </button>
          <div className="my-1 h-px w-8 bg-stroke-soft-200" />
          <NavLink to="/" end title="Home" aria-label="Home" className={({ isActive }) => cn('rail-btn', isActive && 'is-on')}>
            <RiHome5Line className="size-5" />
          </NavLink>
          <button type="button" onClick={() => setSearchOpen(true)} title="Search menu or code" aria-label="Search menu or code" className="rail-btn">
            <RiSearchLine className="size-5" />
          </button>
          <button type="button" onClick={() => navigate('/apps')} title="All apps" aria-label="All apps" className="rail-btn">
            <RiApps2Line className="size-5" />
          </button>
        </nav>
      )}

      <aside
        className={cn(
          'app-sidebar no-print fixed inset-y-0 left-0 z-50 flex w-[272px] flex-col border-r border-stroke-soft-200 bg-bg-white-0 transition-transform duration-200',
          collapsed ? 'lg:-translate-x-full' : 'lg:translate-x-0',
          menuOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-label="Main menu"
      >
        <div className="flex items-center gap-1 p-3">
          <CompanySwitcher />
          <button type="button" onClick={() => navigate('/apps')} title="All apps" aria-label="All apps"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg text-text-sub-600 transition hover:bg-bg-weak-50 hover:text-text-strong-950">
            <RiApps2Line className="size-5" />
          </button>
          <button type="button" onClick={() => setCollapsed(true)} title="Hide menu" aria-label="Hide menu"
            className="hidden size-8 shrink-0 items-center justify-center rounded-lg text-text-sub-600 transition hover:bg-bg-weak-50 hover:text-text-strong-950 lg:flex">
            <RiArrowLeftDoubleLine className="size-5" />
          </button>
          <button type="button" className="flex size-8 items-center justify-center rounded-lg text-text-sub-600 lg:hidden" onClick={() => setMenuOpen(false)} aria-label="Close menu">
            <RiCloseLine className="size-5" />
          </button>
        </div>
        <div className="px-3">
          <button type="button" onClick={() => setSearchOpen(true)} className="side-search">
            <RiSearchLine className="size-[18px] shrink-0" />
            <span className="flex-1 truncate">Search menu or code</span>
            <Kbd.Root className="side-kbd">{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} K</Kbd.Root>
          </button>
        </div>
        <Navigation />
        <div className="flex items-center gap-1 border-t border-stroke-soft-200 p-2">
          <div className="min-w-0 flex-1"><UserMenu /></div>
          <button type="button" onClick={toggleGlass} aria-pressed={glass}
            title={glass ? 'Solid menu' : 'See-through menu'} aria-label={glass ? 'Make the menu solid' : 'Make the menu see-through'}
            className={cn('glass-btn', glass && 'is-on')}>
            <RiContrastDrop2Line className="size-[18px]" />
          </button>
        </div>
      </aside>

      <TabBar />
      {/* the work area: below the tab bar, beside the sidebar. Every screen sits on the Hi-Tech backdrop of the sign-in page
          and the launcher (colour clouds and faint plant drawings), in this area only. */}
      <div className="shell-work relative">
        <div aria-hidden className="shell-home-bg no-print"><FactoryBackdrop spread /></div>
        <main className="relative z-[1] mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {company ? <KeepAliveOutlet key={company.id} /> : <NoCompany />}
        </main>
      </div>

      <MenuSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
    </TabsProvider>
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

/** Flat list per module, for the menu search. */
function useMenu() {
  const modules = useModules()
  return useMemo(() => modules.map((m) => ({ label: m.label, items: m.sections.flatMap((s) => s.items) })), [modules])
}

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback
  } catch {
    return fallback
  }
}

function NavItem({ to, icon: Icon, label, end, title }: { to: string; icon: MenuItem['icon']; label: string; end?: boolean; title?: string }) {
  return (
    <NavLink
      to={to}
      end={end}
      title={title}
      className={({ isActive }) =>
        cn(
          'side-item group no-underline hover:no-underline',
          isActive && 'is-active',
        )
      }
    >
      {({ isActive }) => (
        <>
          <Icon className={cn('size-[18px] shrink-0', isActive ? 'text-primary-base' : 'text-text-soft-400 group-hover:text-text-sub-600')} />
          <span className="flex-1 truncate">{label}</span>
        </>
      )}
    </NavLink>
  )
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
 * and close (+ / –). Opening a screen from search or a tab switches to its module.
 */
function Navigation() {
  const modules = useModules()
  const location = useLocation()
  const [picked, setPicked] = useState(() => localStorage.getItem('erp.module') ?? '')
  // Sections start closed (+), like the old program; the one holding the open screen unfolds by itself.
  const [opened, setOpened] = useState<string[]>(() => readJson<string[]>('erp.openSections', []))

  useEffect(() => {
    const hit = findMenuItem(location.pathname)
    if (!hit) return
    setPicked(hit.module.label)
    const sec = hit.module.sections.find((x) => x.items.includes(hit.item))
    const id = sec && `${hit.module.label}/${sec.label}`
    if (id) setOpened((o) => (o.includes(id) ? o : [...o, id]))
  }, [location.pathname])
  useEffect(() => { localStorage.setItem('erp.module', picked) }, [picked])
  useEffect(() => { localStorage.setItem('erp.openSections', JSON.stringify(opened)) }, [opened])

  const current = modules.find((m) => m.label === picked) ?? modules[0]
  const activeModule = findMenuItem(location.pathname)?.module.label
  const toggle = (id: string) => setOpened((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))

  return (
    <>
      <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-3" aria-label={current ? `${current.label} screens` : 'Screens'}>
        <NavItem to="/" end icon={RiHome5Line} label="Home" />
        {current && (
          <div key={current.label} className="nav-tree mt-5">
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
              onClick={() => setPicked(m.label)}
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
    </>
  )
}

function CompanySwitcher() {
  const { company, companies, switchCompany } = useSession()
  const trigger = (
    <button
      type="button"
      className="flex w-full min-w-0 items-center gap-2.5 rounded-xl p-1.5 text-left transition hover:bg-bg-weak-50 disabled:hover:bg-transparent"
      disabled={companies.length < 2}
    >
      <div className="side-logo">
        {initials(company?.code ?? 'ERP')}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-label-sm text-text-strong-950">{company?.name ?? 'No company'}</div>
        <div className="truncate text-paragraph-xs text-text-sub-600">
          {company ? `GSTIN ${company.gstin || '—'} · FY ${company.financial_years[0]?.name ?? '—'}` : 'ERP'}
        </div>
      </div>
      {companies.length > 1 && <RiExpandUpDownLine className="size-5 shrink-0 text-text-sub-600" />}
    </button>
  )
  if (companies.length < 2) return <div className="min-w-0 flex-1">{trigger}</div>
  return (
    <div className="min-w-0 flex-1">
      <Dropdown.Root>
        <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
        <Dropdown.Content align="start" className="w-[248px]">
          <Dropdown.Label>Switch company</Dropdown.Label>
          {companies.map((c) => (
            <Dropdown.Item key={c.id} onSelect={() => switchCompany(c.id)}>
              <div className="flex size-6 shrink-0 items-center justify-center rounded-full bg-bg-weak-50 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">
                {initials(c.code)}
              </div>
              <span className="flex-1 truncate">{c.name}</span>
              {c.id === company?.id && <Dropdown.ItemIcon as={RiCheckLine} className="text-primary-base" />}
            </Dropdown.Item>
          ))}
        </Dropdown.Content>
      </Dropdown.Root>
    </div>
  )
}

function UserMenu() {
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
        <button type="button" className="flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left transition hover:bg-bg-weak-50">
          <div className="side-avatar">
            {initials(name || '?')}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-label-sm text-text-strong-950">{name}</div>
            <div className="truncate text-paragraph-xs text-text-sub-600">{user?.is_superuser ? 'Administrator' : user?.email || user?.username}</div>
          </div>
          <RiExpandUpDownLine className="size-5 shrink-0 text-text-sub-600" />
        </button>
      </Dropdown.Trigger>
      <Dropdown.Content align="start" side="top" className="w-[248px]">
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

function MenuSearch({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const groups = useMenu()
  const navigate = useNavigate()
  const go = (path: string) => {
    onOpenChange(false)
    navigate(path)
  }
  return (
    <Command.Dialog open={open} onOpenChange={onOpenChange} filter={(value, search) => (value.toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0)}>
      <Command.DialogTitle className="sr-only">Search menu</Command.DialogTitle>
      <div className="group/cmd-input flex items-center gap-2 px-5 py-3.5">
        <RiSearchLine className="size-5 shrink-0 text-text-soft-400" />
        <Command.Input placeholder="Type a screen name or old menu code (e.g. S5052)" />
        <Kbd.Root>Esc</Kbd.Root>
      </div>
      <Command.List className="max-h-[60vh]">
        <Command.Group heading="General">
          <Command.Item value="home landing dashboard" onSelect={() => go('/')}>
            <Command.ItemIcon as={RiHome5Line} />
            Home
          </Command.Item>
        </Command.Group>
        {groups.map((g) => (
          <Command.Group key={g.label} heading={g.label}>
            {g.items.map((i) => (
              <Command.Item key={i.code} value={`${i.code} ${i.label} ${i.keywords ?? ''}`} onSelect={() => go(i.path)}>
                <Command.ItemIcon as={i.icon} />
                <span className="flex-1">{i.label}</span>
                <span className="font-mono text-paragraph-xs text-text-soft-400">{i.code}</span>
              </Command.Item>
            ))}
          </Command.Group>
        ))}
      </Command.List>
      <Command.Footer>
        <div className="flex items-center gap-2 text-paragraph-xs text-text-sub-600">
          <Kbd.Root>↑</Kbd.Root>
          <Kbd.Root>↓</Kbd.Root> to move, <Kbd.Root>Enter</Kbd.Root> to open
        </div>
      </Command.Footer>
    </Command.Dialog>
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
