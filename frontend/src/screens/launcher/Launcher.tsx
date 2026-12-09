import {
  RiArrowRightLine, RiBriefcase4Line, RiCameraLensLine, RiCloseLine, RiInformationLine, RiLogoutBoxRLine,
  RiMailLine, RiMoonLine, RiShieldCheckLine, RiSunLine, RiTeamLine, RiTimeLine, RiVideoChatLine,
} from '@remixicon/react'
import { useEffect, useRef, useState, type ComponentType, type CSSProperties, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '../../auth/session'
import { useTheme } from '../../theme'
import { FactoryBackdrop } from '../auth/Backdrop'

/** The first page after sign-in: one square tile per app, in small groups. Only the ERP is switched on today; the
 *  others are listed, greyed, so people can see what is coming. Clicking a greyed tile, the (i) button, or pressing I
 *  on a tile opens its details sheet. */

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
  icon: IconType
  tint: string // r g b, used for the hover colour and the details sheet
  live?: boolean
  about: string
  tasks: { label: string; to?: string }[]
}

const APPS: Record<string, App> = {
  erp: {
    key: 'erp', name: 'ERP', icon: ErpIcon, tint: '37 71 208', live: true,
    about: 'Everything that runs the plant: job-work challans at the gate, work orders, production and quality, despatch, '
      + 'invoices with e-invoice and e-way bill, buying and the books.',
    tasks: [
      { label: "See today's dashboard", to: '/' },
      { label: 'Make a sales invoice', to: '/sales/invoices/new' },
      { label: 'Record a gate entry', to: '/gate/entries/new' },
    ],
  },
  hr: {
    key: 'hr', name: 'HR', icon: RiTeamLine, tint: '16 150 120',
    about: 'Staff records, daily attendance from the punch machine, leave, and the monthly salary sheet with PF and ESI.',
    tasks: [{ label: 'Add staff and their shifts' }, { label: 'Bring in attendance' }, { label: 'Run the salary sheet' }],
  },
  email: {
    key: 'email', name: 'Email', icon: RiMailLine, tint: '220 110 30',
    about: 'Company mail on your own domain, with invoices, orders and statements sent straight from the ERP.',
    tasks: [{ label: 'Open your mailbox' }, { label: 'Send an invoice by mail' }, { label: 'Share a team inbox' }],
  },
  office: {
    key: 'office', name: 'Office', icon: RiBriefcase4Line, tint: '124 82 220',
    about: 'Letters, spreadsheets and shared files in one place: check sheets, SOPs and customer drawings the whole team can open.',
    tasks: [{ label: 'Start a document' }, { label: 'Upload customer drawings' }, { label: 'Share a folder with a team' }],
  },
  dmeet: {
    key: 'dmeet', name: 'D-Meet', icon: RiVideoChatLine, tint: '14 140 170',
    about: 'Video calls with customers and suppliers from the browser: no app to install, with screen sharing for drawings.',
    tasks: [{ label: 'Start a meeting' }, { label: 'Schedule a customer review' }, { label: 'Share your screen' }],
  },
  vision: {
    key: 'vision', name: 'Computer Vision', icon: RiCameraLensLine, tint: '205 60 110',
    about: 'Cameras on the plating line that count parts, spot plating defects before packing, and read part labels at despatch.',
    tasks: [{ label: 'Connect a camera' }, { label: 'Count parts on a rack' }, { label: 'Flag plating defects' }],
  },
}

const GROUPS: { title: string; apps: string[] }[] = [
  { title: 'Operations', apps: ['erp', 'hr'] },
  { title: 'Work together', apps: ['email', 'office', 'dmeet'] },
  { title: 'Data & AI', apps: ['vision'] },
]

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

function Tile({ app, onOpen, onAbout, opening }: { app: App; onOpen: () => void; onAbout: () => void; opening: boolean }) {
  const Icon = app.icon
  const key = (e: KeyboardEvent) => {
    if (e.key === 'i' || e.key === 'I') {
      e.preventDefault()
      onAbout()
    }
  }
  return (
    <div style={{ '--tint': app.tint } as CSSProperties}
      className={`lx-tile sm:w-[176px] ${app.live ? 'lx-live' : 'lx-soon'} ${opening ? 'lx-opening' : ''}`}>
      <button type="button" onClick={app.live ? onOpen : onAbout} onKeyDown={key} className="lx-hit"
        aria-label={app.live ? `Open ${app.name}` : `${app.name}: not switched on yet. Show details`}>
        <span className="flex flex-1 items-center justify-center">
          <span className="lx-icon"><Icon className={app.live ? 'size-9' : 'size-7'} /></span>
        </span>
        <span className="lx-strip flex h-11 w-full items-center pl-3.5 pr-11">
          <span className="lx-name truncate text-label-sm">{app.name}</span>
        </span>
      </button>
      <button type="button" onClick={onAbout} aria-label={`About ${app.name}`} title={`About ${app.name} (I)`}
        className="lx-info absolute bottom-2 right-2 flex size-7 items-center justify-center rounded-full">
        <RiInformationLine className="size-[18px]" />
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
          <div className={`lx-icon lx-icon-lg mt-5 ${app.live ? 'lx-icon-live' : 'lx-icon-tint'}`}><Icon className="size-9" /></div>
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
  const full = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || ''
  const initials = full.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

  function open(app: App, to = '/') {
    setAbout(null)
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
        <main className="flex flex-1 flex-wrap content-start items-start gap-x-10 gap-y-9 py-8 sm:py-12 lg:content-center">
          {GROUPS.map((g, i) => (
            <section key={g.title} className="lx-group w-full sm:w-auto" style={{ '--delay': `${i * 60}ms` } as CSSProperties}>
              <h2 className="flex items-baseline gap-2 border-b border-stroke-soft-200 pb-2.5 text-label-sm text-text-strong-950">
                {g.title} <span className="text-paragraph-xs tabular-nums text-text-soft-400">{g.apps.length}</span>
              </h2>
              <div className="mt-3 grid grid-cols-2 gap-3 min-[420px]:grid-cols-3 sm:flex sm:flex-wrap">
                {g.apps.map((k) => {
                  const app = APPS[k]
                  return <Tile key={k} app={app} opening={opening === k} onOpen={() => open(app)} onAbout={() => setAbout(app)} />
                })}
              </div>
            </section>
          ))}
        </main>

        <footer className="flex items-center gap-2 pb-5 text-paragraph-xs text-text-soft-400">
          <RiShieldCheckLine className="size-4 shrink-0" />
          One Hi-Tech sign-in for every app. Greyed apps are not switched on yet.
        </footer>
      </div>

      {about && <Details app={about} onClose={() => setAbout(null)} onOpen={(to) => open(about, to)} />}
    </div>
  )
}
