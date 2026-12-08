import {
  RiApps2Line,
  RiLockPasswordLine, RiUserSettingsLine,
  RiArrowRightSLine, RiCheckLine, RiCloseLine, RiComputerLine, RiExpandUpDownLine, RiHome5Line, RiLogoutBoxRLine,
  RiMenuLine, RiMoonLine, RiSearchLine, RiSunLine,
} from '@remixicon/react'
import { useEffect, useMemo, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import * as Command from '../alignui/command-menu'
import * as Dropdown from '../alignui/dropdown'
import * as Kbd from '../alignui/kbd'
import * as Segmented from '../alignui/segmented-control'
import { useSession } from '../auth/session'
import { MENU, type MenuItem } from '../menu'
import { useTheme, type ThemeMode } from '../theme'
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
  const { company } = useSession()
  const location = useLocation()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)

  // Close the mobile menu after navigating.
  useEffect(() => setMenuOpen(false), [location.pathname])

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
    <div className="min-h-screen lg:pl-[272px]">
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

      <aside
        className={cn(
          'app-sidebar no-print fixed inset-y-0 left-0 z-50 flex w-[272px] flex-col border-r border-stroke-soft-200 bg-bg-white-0 transition-transform duration-200 lg:translate-x-0',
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
          <button type="button" className="flex size-8 items-center justify-center rounded-lg text-text-sub-600 lg:hidden" onClick={() => setMenuOpen(false)} aria-label="Close menu">
            <RiCloseLine className="size-5" />
          </button>
        </div>
        <div className="px-5">
          <div className="h-px bg-stroke-soft-200" />
        </div>
        <div className="px-3 pt-3">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex h-9 w-full items-center gap-2 rounded-lg bg-bg-white-0 px-2.5 text-left text-paragraph-sm text-text-soft-400 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50 hover:text-text-sub-600"
          >
            <RiSearchLine className="size-5" />
            <span className="flex-1">Search menu or code</span>
            <Kbd.Root>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} K</Kbd.Root>
          </button>
        </div>
        <Navigation />
        <div className="space-y-3 border-t border-stroke-soft-200 p-3">
          <ThemeToggle />
          <UserMenu />
        </div>
      </aside>

      <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {company ? <Outlet key={company.id} /> : <NoCompany />}
      </main>

      <MenuSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  )
}

function useMenu() {
  const { can } = useSession()
  return useMemo(
    () => MENU.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || can(i.perm)) })).filter((g) => g.items.length),
    [can],
  )
}

function NavItem({ to, icon: Icon, label, end, title }: { to: string; icon: MenuItem['icon']; label: string; end?: boolean; title?: string }) {
  return (
    <NavLink
      to={to}
      end={end}
      title={title}
      className={({ isActive }) =>
        cn(
          'group relative flex h-9 items-center gap-2 rounded-lg px-3 text-label-sm no-underline transition duration-200 hover:no-underline',
          isActive ? 'bg-bg-weak-50 text-text-strong-950' : 'text-text-sub-600 hover:bg-bg-weak-50',
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute -left-3 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-primary-base" />}
          <Icon className={cn('size-5 shrink-0', isActive ? 'text-primary-base' : 'text-text-soft-400 group-hover:text-text-sub-600')} />
          <span className="flex-1 truncate">{label}</span>
          {isActive && <RiArrowRightSLine className="size-[18px] text-text-sub-600" />}
        </>
      )}
    </NavLink>
  )
}

function Navigation() {
  const groups = useMenu()
  return (
    <nav className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 pb-4 pt-5">
      <div className="space-y-1">
        <NavItem to="/" end icon={RiHome5Line} label="Dashboard" />
      </div>
      {groups.map((g) => (
        <div key={g.label}>
          <div className="px-3 pb-2 text-subheading-xs uppercase text-text-sub-600">{g.label}</div>
          <div className="space-y-1">
            {g.items.map((i) => (
              <NavItem key={i.code} to={i.path} icon={i.icon} label={i.label} title={`${i.label} (${i.code})`} />
            ))}
          </div>
        </div>
      ))}
    </nav>
  )
}

function CompanySwitcher() {
  const { company, companies, switchCompany } = useSession()
  const trigger = (
    <button
      type="button"
      className="flex w-full min-w-0 items-center gap-3 rounded-xl p-2 text-left transition hover:bg-bg-weak-50 disabled:hover:bg-transparent"
      disabled={companies.length < 2}
    >
      <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-base text-label-sm text-static-white">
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

function ThemeToggle() {
  const { mode, setMode } = useTheme()
  return (
    <Segmented.Root value={mode} onValueChange={(v) => setMode(v as ThemeMode)}>
      <Segmented.List aria-label="Theme">
        <Segmented.Trigger value="light" title="Light">
          <RiSunLine className="size-4" /> Light
        </Segmented.Trigger>
        <Segmented.Trigger value="dark" title="Dark">
          <RiMoonLine className="size-4" /> Dark
        </Segmented.Trigger>
        <Segmented.Trigger value="system" title="Follow this computer's setting">
          <RiComputerLine className="size-4" /> Auto
        </Segmented.Trigger>
      </Segmented.List>
    </Segmented.Root>
  )
}

function UserMenu() {
  const { user, logout, can } = useSession()
  const navigate = useNavigate()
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
        <button type="button" className="flex w-full items-center gap-3 rounded-xl p-2 text-left transition hover:bg-bg-weak-50">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-bg-weak-50 text-label-sm text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">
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
          <Command.Item value="dashboard home" onSelect={() => go('/')}>
            <Command.ItemIcon as={RiHome5Line} />
            Dashboard
          </Command.Item>
        </Command.Group>
        {groups.map((g) => (
          <Command.Group key={g.label} heading={g.label}>
            {g.items.map((i) => (
              <Command.Item key={i.code} value={`${i.code} ${i.label}`} onSelect={() => go(i.path)}>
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
