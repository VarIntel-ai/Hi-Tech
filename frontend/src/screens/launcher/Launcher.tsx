import {
  RiArrowLeftSLine, RiArrowRightLine, RiArrowRightSLine, RiEyeLine, RiLockLine, RiLogoutBoxRLine, RiMoonLine, RiShieldCheckLine,
  RiSunLine, RiTimeLine,
} from '@remixicon/react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '../../auth/session'
import { useTheme } from '../../theme'
import { FactoryBackdrop } from '../auth/Backdrop'

/** The first page after sign-in: a welcome, then a slider of app cards (the chosen one big in the middle, its
 *  neighbours peeking at the sides) and the chosen app's details below. Only the ERP is switched on today; the
 *  others carry a lock but keep their description, so people can see what is coming. */

import { APPS, type App } from './apps'
import { MiniScene } from './MiniScene'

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

/** Where a card sits relative to the chosen one, going round: -1 is just left, 1 just right. */
function offsetOf(i: number, chosen: number, n: number) {
  let d = (i - chosen + n) % n
  if (d > n / 2) d -= n
  return d
}

/** One app card in the slider. The chosen card is big and in the middle; its neighbours peek at the sides. */
function Card({ app, offset, opening, onPick, onOpen }: { app: App; offset: number; opening: boolean; onPick: () => void; onOpen: () => void }) {
  const Icon = app.icon
  const centre = offset === 0
  const far = Math.abs(offset) > 1
  return (
    <div style={{ '--tint': app.tint, '--o': offset } as CSSProperties} aria-hidden={!centre}
      className={`lx-card ${centre ? 'lx-card-on' : ''} ${far ? 'lx-card-far' : ''} ${app.live ? 'lx-live' : 'lx-soon'} ${opening ? 'lx-opening' : ''}`}
      onClick={centre ? undefined : onPick}>
      <div className="flex items-start justify-between gap-3">
        <span className={`lx-icon lx-icon-lg ${app.live ? 'lx-icon-live' : 'lx-icon-tint'}`}><Icon className="size-9" /></span>
        <div className="flex flex-col items-end gap-3">
        {app.live ? (
          <span className="flex items-center gap-1.5 rounded-full bg-success-lighter px-2.5 py-1 text-label-xs text-success-base">
            <span className="size-1.5 rounded-full bg-success-base" />Active
          </span>
        ) : (
          <span className="flex items-center gap-1 rounded-full bg-bg-weak-50 px-2.5 py-1 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">
            <RiLockLine className="size-3.5" />Not activated
          </span>
        )}
          <MiniScene app={app.key} />
        </div>
      </div>
      <h2 className="mt-3 text-title-h5 text-text-strong-950">{app.name}</h2>
      <p className="mt-1 text-label-sm text-text-sub-600">{app.tagline}</p>
      <p className="lx-card-body mt-3 line-clamp-2 text-paragraph-sm text-text-sub-600">{app.about}</p>
      <div className="lx-card-body mt-auto pt-5">
        {app.live ? (
          <button type="button" onClick={onOpen} tabIndex={centre ? 0 : -1}
            className="login-submit flex h-11 w-full items-center justify-center gap-2 rounded-xl text-label-md text-white">
            Open {app.name} <RiArrowRightLine className="size-4" />
          </button>
        ) : (
          <button type="button" onClick={onOpen} tabIndex={centre ? 0 : -1} className="lx-peek flex h-11 w-full items-center justify-center gap-2 rounded-xl text-label-sm">
            <RiEyeLine className="size-4" /> Take a look inside <RiArrowRightLine className="size-4" />
          </button>
        )}
      </div>
    </div>
  )
}

export function Launcher() {
  const { user, company, logout, can } = useSession()
  const { resolved, setMode } = useTheme()
  const navigate = useNavigate()
  const [chosen, setChosen] = useState(0)
  const [opening, setOpening] = useState<string | null>(null)
  const swipe = useRef<number | null>(null)
  const n = APPS.length
  const go = (step: number) => setChosen((c) => (c + step + n) % n)
  const app = APPS[chosen]!
  const dark = resolved === 'dark'
  const full = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || ''
  const initials = full.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

  // Arrow keys move the slider (not while typing anywhere).
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return
      if (e.key === 'ArrowLeft') setChosen((c) => (c - 1 + n) % n)
      if (e.key === 'ArrowRight') setChosen((c) => (c + 1) % n)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [n])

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
              <div className="text-label-sm text-text-strong-950">Hi-Tech</div>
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
          <p className="mt-1 text-paragraph-md text-text-sub-600">Pick an app to start. Use the arrows or swipe to see them all.</p>
        </section>

        <main className="lx-group mt-6 flex flex-1 flex-col" style={{ '--delay': '60ms' } as CSSProperties}>
          <div className="lx-slider relative" style={{ '--tint': app.tint } as CSSProperties} role="region" aria-roledescription="carousel" aria-label="Hi-Tech apps">
            <div className="lx-track"
              onPointerDown={(e) => { swipe.current = e.clientX }}
              onPointerUp={(e) => {
                if (swipe.current === null) return
                const dx = e.clientX - swipe.current
                swipe.current = null
                if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1)
              }}>
              {APPS.map((a, i) => (
                <Card key={a.key} app={a} offset={offsetOf(i, chosen, n)} opening={opening === a.key}
                  onPick={() => setChosen(i)} onOpen={() => (a.live ? open(a) : open(a, `/apps/${a.key}`))} />
              ))}
            </div>
            <button type="button" onClick={() => go(-1)} aria-label="Previous app" className="lx-arrow lx-arrow-l"><RiArrowLeftSLine className="lx-arrow-icon size-8" /></button>
            <button type="button" onClick={() => go(1)} aria-label="Next app" className="lx-arrow lx-arrow-r"><RiArrowRightSLine className="lx-arrow-icon size-8" /></button>
          </div>

          <div className="mt-4 flex justify-center gap-2" role="tablist" aria-label="Choose an app">
            {APPS.map((a, i) => (
              <button key={a.key} type="button" role="tab" aria-selected={i === chosen} aria-label={a.name} title={a.name}
                onClick={() => setChosen(i)} className={`lx-dot ${i === chosen ? 'lx-dot-on' : ''}`} />
            ))}
          </div>

          {/* Details of the chosen app: what it is, then its main parts */}
          <section key={app.key} style={{ '--tint': app.tint } as CSSProperties} className="lx-details mt-8 mb-6" aria-live="polite">
            <div className="lx-details-label text-subheading-xs uppercase">About {app.name}</div>
            <p className="mt-1 text-paragraph-sm text-text-strong-950">{app.about}</p>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="lx-details-label text-subheading-xs uppercase">Inside {app.live ? 'the ' : ''}{app.name}</div>
              {!app.live && (
                <span className="flex items-center gap-1 text-paragraph-xs text-text-sub-600">
                  <RiLockLine className="size-3.5 shrink-0" /> Not switched on for your company yet. Tap any part to take a look inside.
                </span>
              )}
            </div>
            <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {app.areas.map((a, i) => {
                const AreaIcon = a.icon
                const allowed = !a.perm || can(a.perm)
                const to = app.live ? (allowed ? a.to : undefined) : `/apps/${app.key}`
                const locked = !app.live || !allowed
                const inner = (
                  <>
                    <span className="lx-area-icon"><AreaIcon className="size-[16px]" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-label-sm text-text-strong-950">{a.label}</span>
                      <span className="block truncate text-paragraph-xs text-text-sub-600">{a.line}</span>
                    </span>
                    {locked
                      ? <RiLockLine className="lx-area-lock size-3.5 shrink-0" aria-label="Locked" />
                      : <RiArrowRightLine className="lx-area-go size-4 shrink-0" />}
                  </>
                )
                return (
                  <li key={a.label} className="login-rise" style={{ '--delay': `${40 + i * 30}ms` } as CSSProperties}>
                    {to ? (
                      <button type="button" onClick={() => open(app, to)} className="lx-area group w-full">{inner}</button>
                    ) : (
                      <div className="lx-area lx-area-off" title="Ask your administrator for access">{inner}</div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        </main>

        <footer className="flex items-center gap-2 pb-5 text-paragraph-xs text-text-sub-600">
          <RiShieldCheckLine className="size-4 shrink-0" />
          One Hi-Tech sign-in for every app. Apps with a lock are not switched on for your company yet.
        </footer>
      </div>
    </div>
  )
}
