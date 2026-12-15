/** Inside an app that is not switched on yet: the app's own menu and a dashboard of sample data, laid out like the ERP,
 *  with a lock banner. The unlock button only explains how to get the app switched on; nothing is saved. */
import { RiArrowLeftLine, RiCheckLine, RiLockLine, RiLockUnlockLine, RiMoonLine, RiSunLine } from '@remixicon/react'
import { useState, type ComponentType, type CSSProperties } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { useSession } from '../../auth/session'
import { Button, Modal, cn } from '../../components/ui'
import { useTheme } from '../../theme'
import { appByKey, type App } from './apps'
import { HrPreview } from './previews/HrPreview'
import { MailPreview } from './previews/MailPreview'
import { MeetPreview } from './previews/MeetPreview'
import { OfficePreview } from './previews/OfficePreview'
import { HangerPreview } from './previews/HangerPreview'
import { StpPreview } from './previews/StpPreview'
import { WebsiteFull } from './previews/WebsitePreview'
import { MobilePreview } from './previews/MobilePreview'

/** Each body gets the menu item that is open; items marked `open` in the app's menu work in the preview too. */
const BODIES: Record<string, ComponentType<{ app: App; page?: number; go?: (page: number) => void }>> = {
  hr: HrPreview, email: MailPreview, dmeet: MeetPreview, office: OfficePreview, hangers: HangerPreview, stp: StpPreview, mobile: MobilePreview,
}

export function AppPreview() {
  const { key } = useParams()
  const app = appByKey(key)
  const { user, company, can } = useSession()
  const { resolved, setMode } = useTheme()
  const [asked, setAsked] = useState(false)
  const [active, setActive] = useState(0)
  // The Website app is the client's site itself, full screen, with nothing around it.
  if (app?.key === 'website') return <WebsiteFull />
  if (!app || app.live || !BODIES[app.key]) return <Navigate to="/apps" replace />
  const Body = BODIES[app.key]!
  const Icon = app.icon
  const admin = Boolean(user?.is_superuser || can('auth.change_user'))
  const unlockLabel = app.comingSoon ? 'Ask for early access' : admin ? `Unlock ${app.name}` : 'Ask administrator to unlock'
  const dark = resolved === 'dark'
  const go = (i: number) => { setActive(i); window.scrollTo({ top: 0 }) }

  return (
    <div className={`pv-page pv-${app.key} min-h-screen bg-bg-weak-50`} style={{ '--tint': (dark && app.tintDark) || app.tint } as CSSProperties}>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col border-r border-stroke-soft-200 bg-bg-white-0 lg:flex">
        <div className="flex items-center gap-3 px-4 pb-3 pt-4">
          <span className="pv-app-icon flex size-10 items-center justify-center rounded-xl"><Icon className="size-6" /></span>
          <div className="min-w-0">
            <div className="truncate text-label-md text-text-strong-950">{app.name}</div>
            <div className="truncate text-paragraph-xs text-text-sub-600">{company?.name}</div>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-2" aria-label={`${app.name} menu`}>
          {(app.menu ?? []).map((m, i) => (
            <button key={m.label} type="button" onClick={() => (i === 0 || m.open ? go(i) : setAsked(true))}
              className={cn('flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-label-sm transition',
                i === active ? 'pv-nav-on' : 'text-text-sub-600 hover:bg-bg-weak-50 hover:text-text-strong-950')}>
              <m.icon className="size-[18px] shrink-0" />
              <span className="flex-1 truncate">{m.label}</span>
              {i > 0 && !m.open && <RiLockLine className="size-3.5 text-text-soft-400" />}
            </button>
          ))}
        </nav>
        <div className="m-3 rounded-xl bg-bg-weak-50 p-3 ring-1 ring-inset ring-stroke-soft-200">
          <div className="flex items-center gap-2 text-label-sm text-text-strong-950"><RiLockLine className="size-4" /> {app.comingSoon ? 'Coming soon' : 'Not activated'}</div>
          <p className="mt-1 text-paragraph-xs text-text-sub-600">{app.comingSoon ? 'This app is being built. Here is what it will do.' : 'You are looking at a preview with sample data.'}</p>
          <button type="button" onClick={() => setAsked(true)} className="pv-unlock mt-3 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg text-label-sm">
            <RiLockUnlockLine className="size-4" /> {unlockLabel}
          </button>
        </div>
      </aside>

      <div className="lg:pl-[248px]">
        <header className="sticky top-0 z-20 border-b border-stroke-soft-200 bg-bg-white-0/85 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-4 sm:px-6 lg:px-8">
            <Link to="/apps" className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-label-sm text-text-sub-600 no-underline transition hover:bg-bg-weak-50 hover:text-text-strong-950">
              <RiArrowLeftLine className="size-4" /> <span className="hidden sm:inline">All apps</span>
            </Link>
            <span className="h-5 w-px shrink-0 bg-stroke-soft-200" />
            <span className="pv-app-icon flex size-7 shrink-0 items-center justify-center rounded-lg lg:hidden"><Icon className="size-4" /></span>
            <span className="truncate text-label-md text-text-strong-950">{app.name}</span>
            <span className="shrink-0 whitespace-nowrap rounded-full bg-warning-lighter px-2 py-0.5 text-label-xs text-warning-base">{app.comingSoon ? 'Coming soon' : <>Preview<span className="hidden sm:inline"> · sample data</span></>}</span>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={() => setMode(dark ? 'light' : 'dark')} aria-label={dark ? 'Light mode' : 'Dark mode'}
                className="flex size-8 items-center justify-center rounded-full text-text-sub-600 transition hover:bg-bg-weak-50">
                {dark ? <RiSunLine className="size-[18px]" /> : <RiMoonLine className="size-[18px]" />}
              </button>
              <button type="button" onClick={() => setAsked(true)} className="pv-unlock hidden h-9 items-center gap-1.5 rounded-lg px-3 text-label-sm sm:flex">
                <RiLockUnlockLine className="size-4" /> {unlockLabel}
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
          <div className="pv-banner pv-rise mb-5 flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3">
            <span className="pv-app-icon flex size-9 shrink-0 items-center justify-center rounded-lg"><RiLockLine className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <div className="text-label-sm text-text-strong-950">{app.comingSoon ? `${app.name} is coming soon` : `${app.name} is not activated for ${company?.name ?? 'your company'}`}</div>
              <div className="text-paragraph-xs text-text-sub-600">{app.about}</div>
            </div>
            <Button tone="primary" icon={RiLockUnlockLine} onClick={() => setAsked(true)} className="w-full sm:hidden">{unlockLabel}</Button>
          </div>
          <Body app={app} page={active} go={go} />
        </main>
      </div>

      {asked && (
        <Modal title={unlockLabel} icon={RiLockUnlockLine} onClose={() => setAsked(false)}
          footer={<Button tone="primary" icon={RiCheckLine} onClick={() => setAsked(false)}>OK</Button>}>
          <p className="text-paragraph-sm text-text-strong-950">{app.comingSoon ? `${app.name} is being built.` : `${app.name} is not switched on for ${company?.name ?? 'your company'} yet.`}</p>
          <p className="mt-2 text-paragraph-sm text-text-sub-600">
            {app.comingSoon
              ? `Tell VarIntel, the team that runs Hi-Tech for you, that you want ${app.name}, and what you would use it for most. You will be among the first to get it.`
              : admin
              ? `To activate ${app.name}, contact VarIntel, the team that runs Hi-Tech for you. Once it is switched on, everyone you give the rights to can use it.`
              : `Ask your administrator to unlock ${app.name} for you. They can arrange it with VarIntel, the team that runs Hi-Tech.`}
          </p>
        </Modal>
      )}
    </div>
  )
}
