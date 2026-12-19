/**
 * Horizontal tabs above every screen, like browser tabs: each menu screen you open
 * gets a tab, × or a middle-click closes it. Tabs are remembered per user and company.
 *
 * Screens of open tabs stay alive in the background (like the old program's windows):
 * going back to a tab shows it instantly, with its data, filters, scroll position and
 * anything typed but not yet saved, instead of loading it again.
 */
import { RiArrowRightDoubleLine, RiCloseLine, RiHome5Line, RiLock2Line } from '@remixicon/react'
import { Component, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavigationType, UNSAFE_LocationContext as LocationContext, useLocation, useNavigate, useNavigationType, useOutlet, type Location } from 'react-router-dom'
import { useSession } from '../auth/session'
import { findMenuItem } from '../menu'
import { cn } from './ui'

interface Tab {
  code: string
  label: string
  url: string
}

interface TabsApi {
  tabs: Tab[]
  activeCode?: string
  close: (code: string) => void
  closeAll: () => void
}

const MAX_TABS = 12
const TabsContext = createContext<TabsApi>({ tabs: [], close: () => {}, closeAll: () => {} })

/** False while a screen is kept in a hidden tab: it must not react to keyboard shortcuts. */
const ScreenActiveContext = createContext(true)
export const useScreenActive = () => useContext(ScreenActiveContext)

function load(key: string): Tab[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(v) ? v.filter((t) => t && typeof t.code === 'string' && typeof t.url === 'string') : []
  } catch {
    return []
  }
}

export function TabsProvider({ children }: { children: ReactNode }) {
  const { user, company, can } = useSession()
  const key = `erp.tabs.${user?.username ?? ''}.${company?.id ?? ''}`
  const location = useLocation()
  const navigate = useNavigate()
  const [store, setStore] = useState(() => ({ key, tabs: load(key) }))
  const tabs = useMemo(() => (store.key === key ? store.tabs : load(key)), [store, key])
  const update = useCallback(
    (fn: (prev: Tab[]) => Tab[]) => setStore((s) => ({ key, tabs: fn(s.key === key ? s.tabs : load(key)) })),
    [key],
  )

  useEffect(() => {
    if (store.key === key) localStorage.setItem(key, JSON.stringify(store.tabs))
  }, [store, key])

  const hit = findMenuItem(location.pathname)
  // A screen the user has no rights to gets no tab.
  const allowed = !hit?.item.perm || can(hit.item.perm)
  const activeCode = allowed ? hit?.item.code : undefined
  const activeLabel = hit?.item.label
  const url = location.pathname + location.search

  // Opening a menu screen adds its tab (or moves the existing tab to the page you are on).
  useEffect(() => {
    if (!activeCode || !activeLabel) return
    update((prev) => {
      const i = prev.findIndex((t) => t.code === activeCode)
      if (i >= 0) {
        if (prev[i]!.url === url && prev[i]!.label === activeLabel) return prev
        const next = [...prev]
        next[i] = { code: activeCode, label: activeLabel, url }
        return next
      }
      return [...prev, { code: activeCode, label: activeLabel, url }].slice(-MAX_TABS)
    })
  }, [activeCode, activeLabel, url, update])

  const api = useMemo<TabsApi>(
    () => ({
      tabs,
      activeCode,
      close: (code) => {
        const i = tabs.findIndex((t) => t.code === code)
        const next = tabs.filter((t) => t.code !== code)
        update(() => next)
        if (code === activeCode) navigate((next[i] ?? next[i - 1])?.url ?? '/')
      },
      closeAll: () => {
        update(() => [])
        if (activeCode) navigate('/')
      },
    }),
    [tabs, activeCode, update, navigate],
  )
  return <TabsContext.Provider value={api}>{children}</TabsContext.Provider>
}

export function TabBar({ onShowMenu }: { onShowMenu?: () => void }) {
  const { tabs, activeCode, close, closeAll } = useContext(TabsContext)
  const location = useLocation()
  const navigate = useNavigate()
  const activeRef = useRef<HTMLDivElement>(null)
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [activeCode, tabs.length])
  const onDashboard = location.pathname === '/'

  return (
    <div className="app-tabs no-print sticky top-[var(--phone-top)] z-20 border-b border-stroke-soft-200 md:top-0">
      <div className="mx-auto flex max-w-[1440px] items-center gap-1 overflow-x-auto px-4 py-2 [scrollbar-width:none] sm:px-6 lg:px-8" role="tablist" aria-label="Open screens">
        {onShowMenu && (
          <button type="button" onClick={onShowMenu} title="Show menu" aria-label="Show menu"
            className="mr-1 hidden size-8 shrink-0 items-center justify-center rounded-lg bg-bg-white-0 text-text-sub-600 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 transition hover:text-text-strong-950 md:flex">
            <RiArrowRightDoubleLine className="size-5" />
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={onDashboard}
          onClick={() => navigate('/')}
          title="Home"
          className={cn('app-tab shrink-0 px-2.5', onDashboard && 'is-active')}
        >
          <RiHome5Line className="size-4" />
          <span className="hidden sm:inline">Home</span>
        </button>
        {tabs.length > 0 && <span className="mx-1 h-5 w-px shrink-0 bg-stroke-soft-200" aria-hidden="true" />}
        {tabs.map((t) => {
          const active = t.code === activeCode
          return (
            <div
              key={t.code}
              ref={active ? activeRef : undefined}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              title={`${t.label} (${t.code})`}
              onClick={() => !active && navigate(t.url)}
              onKeyDown={(e) => e.key === 'Enter' && !active && navigate(t.url)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  close(t.code)
                }
              }}
              className={cn('app-tab group max-w-[220px] shrink-0 cursor-pointer pl-3 pr-1', active && 'is-active')}
            >
              <span className="truncate">{t.label}</span>
              <button
                type="button"
                aria-label={`Close ${t.label}`}
                onClick={(e) => {
                  e.stopPropagation()
                  close(t.code)
                }}
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-md text-text-soft-400 transition hover:bg-bg-weak-50 hover:text-text-strong-950',
                  active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100',
                )}
              >
                <RiCloseLine className="size-4" />
              </button>
            </div>
          )
        })}
        {tabs.length > 1 && (
          <button type="button" onClick={closeAll} className="ml-auto shrink-0 rounded-md px-2 py-1 text-paragraph-xs text-text-soft-400 transition hover:text-text-sub-600">
            Close all
          </button>
        )}
      </div>
    </div>
  )
}

interface Kept {
  element: ReactNode
  ctx: { location: Location; navigationType: NavigationType }
}

/**
 * Replaces <Outlet />: renders the current screen and keeps the screens of the other
 * open tabs mounted but hidden. Each hidden screen keeps seeing its own address, so it
 * does not react to the page you are on now.
 */
export function KeepAliveOutlet() {
  const outlet = useOutlet()
  const location = useLocation()
  const { tabs } = useContext(TabsContext)
  const { can } = useSession()
  const hit = findMenuItem(location.pathname)
  const current = hit?.item.code ?? location.pathname
  // Typing the address of a screen you have no rights to shows a notice, not the screen.
  const element = hit?.item.perm && !can(hit.item.perm) ? <NoAccess label={hit.item.label} /> : outlet
  const cache = useRef(new Map<string, Kept>())

  const prev = cache.current.get(current)
  cache.current.set(current, {
    element,
    ctx: prev && prev.ctx.location === location ? prev.ctx : { location, navigationType: NavigationType.Pop },
  })
  const keep = new Set([current, '/', ...tabs.map((t) => t.code)])
  for (const k of [...cache.current.keys()]) if (!keep.has(k)) cache.current.delete(k)

  // Phones: the screen slides in when you move to another page (from the right going forward, from the left going back).
  // Only the motion is CSS (index.css, .screen-in-*), so it is off on wide screens and for "reduce motion".
  const navType = useNavigationType()
  const holders = useRef(new Map<string, HTMLDivElement | null>())
  const lastPath = useRef(location.pathname)
  useLayoutEffect(() => {
    if (lastPath.current === location.pathname) return
    lastPath.current = location.pathname
    const el = holders.current.get(current)
    if (!el) return
    el.classList.remove('screen-in-fwd', 'screen-in-back')
    void el.offsetWidth // restart the animation
    el.classList.add(navType === NavigationType.Pop ? 'screen-in-back' : 'screen-in-fwd')
  }, [location.pathname, current, navType])

  // Each tab remembers how far down you had scrolled.
  const scrolls = useRef(new Map<string, number>())
  const shown = useRef(current)
  useLayoutEffect(() => {
    if (shown.current === current) return
    shown.current = current
    window.scrollTo(0, scrolls.current.get(current) ?? 0)
  }, [current])
  useEffect(() => {
    const onScroll = () => scrolls.current.set(shown.current, window.scrollY)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <>
      {[...cache.current.entries()].map(([k, kept]) => (
        <div key={k} hidden={k !== current} ref={(el) => { holders.current.set(k, el) }}
          onAnimationEnd={(e) => { if (e.target === e.currentTarget) e.currentTarget.classList.remove('screen-in-fwd', 'screen-in-back') }}>
          <ScreenActiveContext.Provider value={k === current}>
            <LocationContext.Provider value={kept.ctx}>
              <ScreenErrorBoundary resetKey={kept.ctx.location.key}>{kept.element}</ScreenErrorBoundary>
            </LocationContext.Provider>
          </ScreenActiveContext.Provider>
        </div>
      ))}
    </>
  )
}

/** If one screen fails, show the reason there instead of blanking the whole app. */
class ScreenErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { error: Error | null; key: string }> {
  state = { error: null as Error | null, key: this.props.resetKey }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { key: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('Screen crashed:', error, info.componentStack)
  }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="mx-auto max-w-xl rounded-2xl bg-bg-white-0 p-6 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
        <div className="text-label-md text-text-strong-950">This screen could not be shown</div>
        <p className="mt-1 text-paragraph-sm text-text-sub-600">Please send a screenshot of this message to the developer. Other screens and tabs still work.</p>
        <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-bg-weak-50 p-3 font-mono text-paragraph-xs text-error-base">{String(error?.message || error)}</pre>
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => this.setState({ error: null })} className="rounded-lg bg-primary-base px-3 py-1.5 text-label-sm text-static-white">Try again</button>
          <button type="button" onClick={() => window.location.reload()} className="rounded-lg px-3 py-1.5 text-label-sm text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">Reload page</button>
        </div>
      </div>
    )
  }
}

function NoAccess({ label }: { label: string }) {
  const navigate = useNavigate()
  return (
    <div className="mx-auto mt-16 max-w-md rounded-2xl bg-bg-white-0 p-8 text-center shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
      <RiLock2Line className="mx-auto size-10 text-text-soft-400" />
      <h1 className="mt-4 text-title-h6 text-text-strong-950">You don't have access to this screen</h1>
      <p className="mt-2 text-paragraph-sm text-text-sub-600">
        "{label}" is not in your rights. Ask your administrator to give you access in Users &amp; Rights.
      </p>
      <button type="button" onClick={() => navigate('/')}
        className="mt-6 rounded-lg bg-primary-base px-4 py-2 text-label-sm text-static-white transition hover:bg-primary-darker">
        Go to Home
      </button>
    </div>
  )
}
