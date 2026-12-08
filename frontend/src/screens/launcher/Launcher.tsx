import {
  RiArrowRightLine, RiArrowRightUpLine, RiBriefcase4Line, RiCameraLensLine, RiCloseLine, RiInformationLine, RiLogoutBoxRLine,
  RiMailLine, RiMoonLine, RiShieldCheckLine, RiSunLine, RiTeamLine, RiTimeLine, RiVideoChatLine,
} from '@remixicon/react'
import { useEffect, useRef, useState, type ComponentType, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '../../auth/session'
import { useTheme } from '../../theme'
import { FactoryBackdrop } from '../auth/Backdrop'

/** The first page after sign-in: one tile per app. Only the ERP is switched on today; the others are listed,
 *  greyed, so people can see what is coming. */

type IconType = ComponentType<{ className?: string }>

function ErpIcon({ className }: { className?: string }) {
  // The favicon's gear with an H, drawn in white for the coloured tile.
  const teeth = 10
  const step = (Math.PI * 2) / teeth
  const pts: string[] = []
  const at = (a: number, r: number) => `${(12 + Math.cos(a) * r).toFixed(2)} ${(12 + Math.sin(a) * r).toFixed(2)}`
  for (let i = 0; i < teeth; i++) {
    const a = i * step
    pts.push(at(a - step * 0.5, 8.4), at(a - step * 0.22, 8.4), at(a - step * 0.14, 10.6), at(a + step * 0.14, 10.6), at(a + step * 0.22, 8.4))
  }
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path className="lx-gear" d={`M${pts.join(' L')} Z`} fill="currentColor" />
      <circle cx="12" cy="12" r="5.6" fill="#2C50E0" />
      <path d="M9.9 9.3v5.4M14.1 9.3v5.4M9.9 12h4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </svg>
  )
}

interface App {
  key: string
  name: string
  tagline: string
  icon: IconType
  tint: string // r g b, used for the glow and the hover colour
  live?: boolean
  about: string
  tasks: { label: string; to?: string }[]
}

const APPS: Record<string, App> = {
  erp: {
    key: 'erp', name: 'ERP', tagline: 'Plant, billing & accounts', icon: ErpIcon, tint: '37 71 208', live: true,
    about: 'Everything that runs the plant: job-work challans at the gate, work orders, production and quality, despatch, '
      + 'invoices with e-invoice and e-way bill, buying and the books.',
    tasks: [
      { label: "See today's dashboard", to: '/' },
      { label: 'Make a sales invoice', to: '/sales/invoices/new' },
      { label: 'Record a gate entry', to: '/gate/entries/new' },
    ],
  },
  hr: {
    key: 'hr', name: 'HR', tagline: 'People, attendance & salary', icon: RiTeamLine, tint: '16 150 120',
    about: 'Staff records, daily attendance from the punch machine, leave, and the monthly salary sheet with PF and ESI.',
    tasks: [{ label: 'Add staff and their shifts' }, { label: 'Bring in attendance' }, { label: 'Run the salary sheet' }],
  },
  email: {
    key: 'email', name: 'Email', tagline: 'Company mail', icon: RiMailLine, tint: '220 110 30',
    about: 'Company mail on your own domain, with invoices, orders and statements sent straight from the ERP.',
    tasks: [{ label: 'Open your mailbox' }, { label: 'Send an invoice by mail' }, { label: 'Share a team inbox' }],
  },
  office: {
    key: 'office', name: 'Office', tagline: 'Documents & sheets', icon: RiBriefcase4Line, tint: '124 82 220',
    about: 'Letters, spreadsheets and shared files in one place: check sheets, SOPs and customer drawings the whole team can open.',
    tasks: [{ label: 'Start a document' }, { label: 'Upload customer drawings' }, { label: 'Share a folder with a team' }],
  },
  dmeet: {
    key: 'dmeet', name: 'D-Meet', tagline: 'Video meetings', icon: RiVideoChatLine, tint: '14 140 170',
    about: 'Video calls with customers and suppliers from the browser: no app to install, with screen sharing for drawings.',
    tasks: [{ label: 'Start a meeting' }, { label: 'Schedule a customer review' }, { label: 'Share your screen' }],
  },
  vision: {
    key: 'vision', name: 'Computer Vision', tagline: 'Cameras on the line', icon: RiCameraLensLine, tint: '205 60 110',
    about: 'Cameras on the plating line that count parts, spot plating defects before packing, and read part labels at despatch.',
    tasks: [{ label: 'Connect a camera' }, { label: 'Count parts on a rack' }, { label: 'Flag plating defects' }],
  },
}

// Wide screens: one row of six tiles; medium screens: 3 columns. Each group spans as many columns as it has tiles,
// so tiles line up across groups.
const GROUPS: { title: string; apps: string[]; span: string; cols: string }[] = [
  { title: 'Operations', apps: ['erp', 'hr'], span: 'lg:col-span-2 xl:col-span-2', cols: 'lg:grid-cols-2' },
  { title: 'Work together', apps: ['email', 'office', 'dmeet'], span: 'lg:col-span-3 xl:col-span-3', cols: 'lg:grid-cols-3' },
  { title: 'Data & AI', apps: ['vision'], span: 'lg:col-span-1 xl:col-span-1', cols: 'lg:grid-cols-1' },
]

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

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

function Tile({ app, index, onOpen, onAbout, opening }: {
  app: App; index: number; onOpen: () => void; onAbout: () => void; opening: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const Icon = app.icon
  const move = (e: PointerEvent) => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    el.style.setProperty('--mx', `${e.clientX - r.left}px`)
    el.style.setProperty('--my', `${e.clientY - r.top}px`)
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === 'i' || e.key === 'I') {
      e.preventDefault()
      onAbout()
    }
  }
  return (
    <div ref={ref} onPointerMove={move} style={{ '--tint': app.tint, '--delay': `${120 + index * 70}ms` } as CSSProperties}
      className={`lx-tile login-rise flex flex-col ${app.live ? 'lx-live' : 'lx-soon'} ${opening ? 'lx-opening' : ''}`}>
      <button type="button" onClick={app.live ? onOpen : onAbout} onKeyDown={key}
        aria-label={app.live ? `Open ${app.name}` : `${app.name}: coming soon. Show details`}
        className="lx-hit relative flex h-[150px] items-center justify-center rounded-t-[24px] outline-none sm:h-[176px]">
        <span className="absolute left-4 top-4">
          {app.live ? (
            <span className="flex items-center gap-1.5 rounded-full bg-success-lighter px-2 py-0.5 text-label-xs text-success-base">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-success-base opacity-70" />
                <span className="relative inline-flex size-1.5 rounded-full bg-success-base" />
              </span>
              Live
            </span>
          ) : (
            <span className="rounded-full bg-bg-weak-50 px-2 py-0.5 text-label-xs text-text-soft-400 ring-1 ring-inset ring-stroke-soft-200">Coming soon</span>
          )}
        </span>
        {app.live && <><span aria-hidden className="lx-halo" /><span aria-hidden className="lx-halo" style={{ animationDelay: '-1.6s' }} /></>}
        <span className="lx-icon"><Icon className={app.live ? 'size-11' : 'size-9'} /></span>
      </button>
      <button type="button" onClick={onAbout} aria-label={`About ${app.name}`} title="What it is (I)"
        className="absolute right-3 top-3 flex size-8 items-center justify-center rounded-full text-text-soft-400 ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50 hover:text-text-strong-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-base">
        <RiInformationLine className="size-[18px]" />
      </button>
      <button type="button" onClick={app.live ? onOpen : onAbout}
        onKeyDown={key} className="lx-strip relative mx-2 mb-2 flex items-center gap-2 rounded-[18px] px-3.5 py-3 text-left outline-none">
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-label-md ${app.live ? 'text-text-strong-950' : 'text-text-sub-600'}`}>{app.name}</span>
          <span className="block truncate text-paragraph-xs text-text-soft-400">{app.tagline}</span>
        </span>
        {app.live && (
          <span className="lx-go absolute right-2.5 top-1/2 -mt-3.5 flex size-7 items-center justify-center rounded-full bg-primary-base text-static-white">
            <RiArrowRightUpLine className="size-4" />
          </span>
        )}
      </button>
    </div>
  )
}

function Details({ app, onClose, onOpen }: { app: App; onClose: () => void; onOpen: (to?: string) => void }) {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    close.current?.focus()
    const esc = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  const Icon = app.icon
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal aria-label={`About ${app.name}`}>
      <div className="lx-fade absolute inset-0 bg-[rgba(6,20,22,0.28)] backdrop-blur-[2px]" onClick={onClose} />
      <aside style={{ '--tint': app.tint } as CSSProperties}
        className="lx-sheet absolute inset-y-3 right-3 flex w-[min(420px,calc(100%-24px))] flex-col overflow-hidden rounded-[26px]">
        <div className="lx-sheet-head relative px-6 pb-6 pt-5">
          <div className="flex items-center justify-between">
            <span className={`rounded-full px-2.5 py-0.5 text-label-xs ${app.live ? 'bg-success-lighter text-success-base' : 'bg-bg-weak-50 text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200'}`}>
              {app.live ? 'Available now' : 'Coming soon'}
            </span>
            <button ref={close} type="button" onClick={onClose} aria-label="Close"
              className="flex size-8 items-center justify-center rounded-full text-text-sub-600 transition hover:bg-bg-weak-50">
              <RiCloseLine className="size-5" />
            </button>
          </div>
          <div className={`lx-icon mt-5 ${app.live ? 'lx-icon-live' : 'lx-icon-tint'}`}><Icon className="size-10" /></div>
          <h2 className="mt-4 text-title-h5 text-text-strong-950">{app.name}</h2>
          <p className="mt-1.5 text-paragraph-sm text-text-sub-600">{app.about}</p>
        </div>
        <div className="flex-1 overflow-y-auto px-6 pb-6">
          <div className="text-subheading-xs uppercase text-text-soft-400">{app.live ? 'First tasks' : 'What you will do here'}</div>
          <ol className="mt-3 flex flex-col gap-2">
            {app.tasks.map((t, i) => {
              const inner = (
                <>
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-bg-weak-50 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">{i + 1}</span>
                  <span className="flex-1">{t.label}</span>
                  {t.to && <RiArrowRightLine className="size-4 text-text-soft-400 transition group-hover:translate-x-0.5 group-hover:text-text-strong-950" />}
                </>
              )
              return (
                <li key={t.label} className="login-rise" style={{ '--delay': `${80 + i * 60}ms` } as CSSProperties}>
                  {t.to ? (
                    <button type="button" onClick={() => onOpen(t.to)}
                      className="group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-label-sm text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50">
                      {inner}
                    </button>
                  ) : (
                    <div className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-label-sm text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200 ring-dashed">{inner}</div>
                  )}
                </li>
              )
            })}
          </ol>
        </div>
        <div className="border-t border-stroke-soft-200 p-4">
          {app.live ? (
            <button type="button" onClick={() => onOpen()}
              className="login-submit flex h-11 w-full items-center justify-center gap-2 rounded-xl text-label-md text-white">
              Open {app.name} <RiArrowRightLine className="size-4" />
            </button>
          ) : (
            <p className="text-center text-paragraph-xs text-text-soft-400">Not switched on for your company yet. Ask your administrator when it is planned.</p>
          )}
        </div>
      </aside>
    </div>
  )
}

export function Launcher() {
  const { user, company, logout } = useSession()
  const { resolved, setMode } = useTheme()
  const navigate = useNavigate()
  const [about, setAbout] = useState<App | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const dark = resolved === 'dark'
  const name = user?.first_name || user?.username || ''
  const full = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || ''
  const initials = full.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

  function open(app: App, to = '/') {
    setAbout(null)
    setOpening(app.key)
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    window.setTimeout(() => navigate(to), reduce ? 0 : 380)
  }

  let n = 0
  return (
    <div className={`login-page relative min-h-screen overflow-hidden ${opening ? 'lx-leaving' : ''}`}>
      <span aria-hidden className="pl-blob left-[6%] top-[10%] size-40 bg-[#7FD1C7]" />
      <span aria-hidden className="pl-blob bottom-[8%] right-[8%] size-52 bg-[#F8C96B]" style={{ animationDelay: '-4s' }} />
      <span aria-hidden className="pl-blob right-[30%] top-[4%] size-24 bg-[#9ED8E6]" style={{ animationDelay: '-8s' }} />
      <span aria-hidden className="pl-blob bottom-[4%] left-[22%] size-28 bg-[#A7E3C8]" style={{ animationDelay: '-2s' }} />
      <FactoryBackdrop />

      <div className="relative z-10 mx-auto flex min-h-screen w-full max-w-[1340px] flex-col px-4 py-5 sm:px-8 sm:py-7">
        {/* top bar */}
        <header className="lx-bar login-rise flex items-center justify-between gap-3 rounded-2xl px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-3">
            <img src="/favicon.svg" alt="" className="size-9 shrink-0" />
            <div className="min-w-0 leading-tight">
              <div className="text-label-md text-text-strong-950">Hi-Tech</div>
              <div className="truncate text-paragraph-xs text-text-sub-600">{company?.name ?? 'Workspace'}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 text-paragraph-xs text-text-sub-600 sm:gap-3">
            <Clock />
            <button type="button" onClick={() => setMode(dark ? 'light' : 'dark')} aria-label={dark ? 'Light mode' : 'Dark mode'} title={dark ? 'Light mode' : 'Dark mode'}
              className="flex size-9 items-center justify-center rounded-full ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50 hover:text-text-strong-950">
              {dark ? <RiSunLine className="size-[18px]" /> : <RiMoonLine className="size-[18px]" />}
            </button>
            <div className="flex items-center gap-2 rounded-full py-1 pl-1 pr-1 ring-1 ring-inset ring-stroke-soft-200 sm:pr-1">
              <span className="flex size-7 items-center justify-center rounded-full bg-primary-base text-label-xs text-static-white">{initials || '?'}</span>
              <span className="hidden max-w-[140px] truncate text-label-sm text-text-strong-950 sm:inline">{full}</span>
              <button type="button" onClick={() => void logout()} aria-label="Sign out" title="Sign out"
                className="flex size-7 items-center justify-center rounded-full transition hover:bg-bg-weak-50 hover:text-error-base">
                <RiLogoutBoxRLine className="size-4" />
              </button>
            </div>
          </div>
        </header>

        <div className="flex flex-1 flex-col justify-center py-8 sm:py-10">
        {/* heading */}
        <section>
          <div className="login-rise text-label-xs uppercase tracking-[0.18em] text-[#1F7E84] dark:text-[#7FC8C2]" style={{ '--delay': '40ms' } as CSSProperties}>
            {greeting()}{name ? `, ${name}` : ''}
          </div>
          <h1 className="login-rise mt-2 text-title-h3 text-text-strong-950 sm:text-title-h2" style={{ '--delay': '80ms' } as CSSProperties}>
            What would you like to work on?
          </h1>
          <p className="login-rise mt-2 text-paragraph-md text-text-sub-600" style={{ '--delay': '120ms' } as CSSProperties}>
            One place for each kind of work, all on the same sign-in.
          </p>
        </section>

        {/* how to */}
        <div className="lx-bar login-rise mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl px-4 py-3 text-paragraph-sm text-text-sub-600" style={{ '--delay': '160ms' } as CSSProperties}>
          <span className="flex items-center gap-2"><span className="lx-step">1</span>Click an app's picture to open it</span>
          <span className="flex items-center gap-2"><span className="lx-step">2</span>Click its name or <RiInformationLine className="size-4" /> to see what it does</span>
          <span className="ml-auto hidden items-center gap-1.5 text-paragraph-xs lg:flex">
            Keyboard: <kbd className="lx-kbd">Tab</kbd> moves · <kbd className="lx-kbd">↵</kbd> opens · <kbd className="lx-kbd">I</kbd> details
          </span>
        </div>

        {/* apps */}
        <div className="mt-9 grid gap-x-4 gap-y-9 lg:grid-flow-row-dense lg:grid-cols-3 xl:grid-cols-6">
          {GROUPS.map((g) => (
            <section key={g.title} className={g.span}>
              <h2 className="flex items-baseline gap-2 border-b border-[rgba(14,66,71,0.14)] pb-3 dark:border-white/10 text-label-lg text-text-strong-950">
                {g.title} <span className="text-paragraph-sm text-text-soft-400">{g.apps.length}</span>
              </h2>
              <div className={`mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 ${g.cols}`}>
                {g.apps.map((k) => {
                  const app = APPS[k]
                  return <Tile key={k} app={app} index={n++} opening={opening === k}
                    onOpen={() => open(app)} onAbout={() => setAbout(app)} />
                })}
              </div>
            </section>
          ))}
        </div>
        </div>

        <footer className="login-rise flex items-center gap-2 text-paragraph-xs text-text-sub-600" style={{ '--delay': '600ms' } as CSSProperties}>
          <RiShieldCheckLine className="size-4 shrink-0" />
          Every app uses your Hi-Tech sign-in. Apps not switched on yet stay listed, greyed.
        </footer>
      </div>

      {about && <Details app={about} onClose={() => setAbout(null)} onOpen={(to) => open(about, to)} />}
    </div>
  )
}
