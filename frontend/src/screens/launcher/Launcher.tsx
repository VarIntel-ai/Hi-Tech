import {
  RiArrowRightLine, RiEyeLine, RiLockLine, RiLogoutBoxRLine, RiMoonLine, RiShieldCheckLine,
  RiSunLine, RiTimeLine,
} from '@remixicon/react'
import { useEffect, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '../../auth/session'
import { brandName, useBranding } from '../../branding'
import { useTheme } from '../../theme'
import { FactoryBackdrop } from '../auth/Backdrop'

/** The first page after sign-in. Everything fits on one screen with no scrolling or sliding: the live app (the ERP)
 *  big, with its main parts as one-tap shortcuts, and the apps not switched on yet as a row of small tiles that
 *  open a preview. Management (the MD, CEO and anyone who sees sales, accounts and production) also get a card with this
 *  month's key figures that opens the management dashboard. */

import { APPS, type App } from './apps'
import { MiniScene } from './MiniScene'
import { ManagementCard, isManagement } from '../management/Management'

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 20_000)
    return () => window.clearInterval(t)
  }, [])
  return (
    <span className="hidden items-center gap-1.5 tabular-nums md:flex">
      <RiTimeLine className="size-4" />
      {now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} · {now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}
    </span>
  )
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function greeting(d = new Date()) {
  const h = d.getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

/** The live app: its name and Open button on top, its main parts below as one-tap shortcuts. */
function LiveApp({ app, opening, wide, can, onOpen }: {
  app: App; opening: boolean; wide: boolean; can: (p: string) => boolean; onOpen: (to?: string) => void
}) {
  const Icon = app.icon
  return (
    <section style={{ '--tint': app.tint } as CSSProperties} className={`lx-hero lx-live flex min-w-0 flex-col ${opening ? 'lx-opening' : ''}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="lx-icon lx-icon-md lx-icon-live"><Icon className="size-8" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-title-h5 text-text-strong-950">{app.name}</h2>
            <span className="flex items-center gap-1.5 rounded-full bg-success-lighter px-2.5 py-1 text-label-xs text-success-base">
              <span className="size-1.5 rounded-full bg-success-base" />Active
            </span>
          </div>
          <p className="mt-0.5 truncate text-label-sm text-text-sub-600">{app.tagline}</p>
        </div>
        {wide && <span className="hidden xl:block"><MiniScene app={app.key} /></span>}
        <button type="button" onClick={() => onOpen()}
          className="login-submit flex h-11 w-full items-center justify-center gap-2 rounded-xl px-6 text-label-md text-white sm:w-auto">
          Open {app.name} <RiArrowRightLine className="size-4" />
        </button>
      </div>
      <ul className={`mt-4 grid gap-2 sm:grid-cols-2 ${wide ? 'lg:grid-cols-3' : ''}`} aria-label={`Go straight to a part of the ${app.name}`}>
        {app.areas.map((a) => {
          const AreaIcon = a.icon
          const allowed = !a.perm || can(a.perm)
          const inner = (
            <>
              <span className="lx-area-icon"><AreaIcon className="size-[16px]" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-label-sm text-text-strong-950">{a.label}</span>
                <span className="block truncate text-paragraph-xs text-text-sub-600">{a.line}</span>
              </span>
              {allowed
                ? <RiArrowRightLine className="lx-area-go size-4 shrink-0" />
                : <RiLockLine className="lx-area-lock size-3.5 shrink-0" aria-label="No access" />}
            </>
          )
          return (
            <li key={a.label}>
              {allowed && a.to
                ? <button type="button" onClick={() => onOpen(a.to)} className="lx-area group w-full">{inner}</button>
                : <div className="lx-area lx-area-off" title="Ask your administrator for access">{inner}</div>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** A locked app: a small tile that opens its preview. */
function SoonApp({ app, onOpen }: { app: App; onOpen: () => void }) {
  const Icon = app.icon
  return (
    <button type="button" onClick={onOpen} style={{ '--tint': app.tint } as CSSProperties} className="lx-mini lx-soon group">
      <span className="flex w-full items-start justify-between gap-2">
        <span className="lx-icon lx-icon-tint lx-icon-sm"><Icon className="size-5" /></span>
        {app.comingSoon
          ? <span className="whitespace-nowrap rounded-full bg-bg-weak-50 px-1.5 py-0.5 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">Coming soon</span>
          : <RiLockLine className="size-3.5 shrink-0 text-text-soft-400" aria-label="Not activated" />}
      </span>
      <span className="mt-3 block text-label-md text-text-strong-950">{app.name}</span>
      <span className="mt-0.5 line-clamp-2 block text-paragraph-xs text-text-sub-600">{app.tagline}</span>
      <span className="lx-mini-peek mt-auto flex items-center gap-1 pt-3 text-label-xs">
        <RiEyeLine className="size-3.5" /> {app.comingSoon ? 'See the plan' : 'Take a look'} <RiArrowRightLine className="size-3.5" />
      </span>
    </button>
  )
}

export function Launcher() {
  const { user, company, logout, can } = useSession()
  const name = brandName(useBranding().data)
  const { resolved, setMode } = useTheme()
  const navigate = useNavigate()
  const [opening, setOpening] = useState<string | null>(null)
  const live = APPS.filter((a) => a.live)
  const soon = APPS.filter((a) => !a.live)
  const mgmt = isManagement(user, can)
  const dark = resolved === 'dark'
  const full = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || ''
  const initials = full.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

  function open(app: App, to = '/') {
    setOpening(app.key)
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    window.setTimeout(() => navigate(to), reduce ? 0 : 380)
  }

  return (
    <div className={`lx-page login-page relative flex min-h-screen flex-col overflow-clip ${opening ? 'lx-leaving' : ''}`}>
      {/* the same Hi-Tech backdrop as the sign-in page: soft colour clouds and faint plant drawings */}
      <span aria-hidden className="pl-blob left-[6%] top-[10%] size-40 bg-[#7FD1C7]" />
      <span aria-hidden className="pl-blob bottom-[8%] right-[8%] size-52 bg-[#F8C96B]" style={{ animationDelay: '-4s' }} />
      <span aria-hidden className="pl-blob right-[30%] top-[4%] size-24 bg-[#9ED8E6]" style={{ animationDelay: '-8s' }} />
      <FactoryBackdrop />
      <div className="lx-head">
        <header className="mx-auto flex h-14 w-full max-w-[1236px] items-center justify-between gap-3 px-4 sm:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <img src="/favicon.svg" alt="" className="size-8 shrink-0" />
            <div className="min-w-0 leading-tight">
              <div className="text-label-sm text-text-strong-950">{name}</div>
              <div className="truncate text-paragraph-xs text-text-sub-600">{company?.name ?? 'Workspace'}</div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1 text-paragraph-xs text-text-sub-600 sm:gap-2">
            <Clock />
            <button type="button" onClick={() => setMode(dark ? 'light' : 'dark')} aria-label={dark ? 'Light mode' : 'Dark mode'} title={dark ? 'Light mode' : 'Dark mode'}
              className="lx-info flex size-8 items-center justify-center rounded-full">
              {dark ? <RiSunLine className="size-[18px]" /> : <RiMoonLine className="size-[18px]" />}
            </button>
            <span className="mx-1 hidden h-5 w-px bg-stroke-soft-200 sm:block" />
            <span className="flex size-7 items-center justify-center rounded-full bg-primary-base text-label-xs text-static-white" title={full}>{initials || '?'}</span>
            <span className="hidden max-w-[160px] truncate text-label-sm text-text-strong-950 sm:inline">{full}</span>
            <button type="button" onClick={() => void logout()} aria-label="Sign out" title="Sign out"
              className="lx-info flex size-8 items-center justify-center rounded-full hover:!text-error-base">
              <RiLogoutBoxRLine className="size-[18px]" />
            </button>
          </div>
        </header>
      </div>

      <div className="mx-auto flex w-full max-w-[1236px] flex-1 flex-col px-4 sm:px-8">
        <section className="lx-group pt-8 sm:pt-10">
          <h1 className="text-title-h4 text-text-strong-950">{greeting()}, {cap(user?.first_name || full || 'there')}</h1>
        </section>

        <main className="mt-6 flex flex-1 flex-col gap-6 pb-6">
          <div className={`lx-group grid gap-4 ${mgmt ? 'lg:grid-cols-[minmax(0,1fr)_360px]' : ''}`} style={{ '--delay': '60ms' } as CSSProperties}>
            {live.map((a) => <LiveApp key={a.key} app={a} wide={!mgmt} opening={opening === a.key} can={can} onOpen={(to) => open(a, to)} />)}
            {mgmt && <ManagementCard />}
          </div>
          {soon.length > 0 && (
            <section className="lx-group" style={{ '--delay': '120ms' } as CSSProperties} aria-labelledby="lx-soon-h">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 id="lx-soon-h" className="text-label-md text-text-strong-950">More for your plant</h2>
                <span className="flex items-center gap-1 text-paragraph-xs text-text-sub-600">
                  <RiLockLine className="size-3.5 shrink-0" /> Not switched on for your company yet. Tap one to take a look inside.
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
                {soon.map((a) => <SoonApp key={a.key} app={a} onOpen={() => open(a, `/apps/${a.key}`)} />)}
              </div>
            </section>
          )}
        </main>

        <footer className="flex items-center gap-2 pb-5 text-paragraph-xs text-text-sub-600">
          <RiShieldCheckLine className="size-4 shrink-0" />
          One {name} sign-in for every app. Apps with a lock are not switched on for your company yet.
        </footer>
      </div>
    </div>
  )
}
