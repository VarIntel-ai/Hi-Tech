/**
 * Where the open screen is drawn, inside the frame. Typing the address of a screen you have no rights to shows a
 * notice instead of the screen; a screen that fails shows the reason instead of blanking the whole app; a new screen
 * opens at the top of the page.
 */
import { RiBuilding2Line, RiLock2Line } from '@remixicon/react'
import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { NavigationType, useLocation, useNavigate, useNavigationType, useOutlet } from 'react-router-dom'
import { useSession } from '../auth/session'
import { findMenuItem } from '../menu'

// The new entry whose unit was chosen, and that unit. Outside React state: choosing another unit redraws the screen.
let chosenFor: { key: string; unit: number } | null = null
const isNewEntry = (path: string) => /\/new(\/|$)/.test(path)

export function ScreenOutlet() {
  const outlet = useOutlet()
  const location = useLocation()
  const { can, units, company } = useSession()
  const hit = findMenuItem(location.pathname)
  const [, redraw] = useState(0)
  useLayoutEffect(() => { window.scrollTo(0, 0) }, [location.pathname])
  if (hit?.item.perm && !can(hit.item.perm)) return <NoAccess label={hit.item.label} />
  // With several units ticked, a new entry first asks which unit it is for: a bill or a challan belongs to one.
  if (units.length > 1 && isNewEntry(location.pathname)) {
    // Made from a record or a report row of a known unit (the link carries ?unit=): no question, it belongs there,
    // whatever the working unit has become since (Back after working elsewhere).
    const given = Number(new URLSearchParams(location.search).get('unit'))
    if (units.some((u) => u.id === given)) {
      if (given !== company?.id) return <SourceUnit unit={given} forKey={location.key} onChosen={() => redraw((n) => n + 1)} />
    } else if (chosenFor?.key !== location.key || chosenFor.unit !== company?.id) {
      // Asked once per visit; asked again if the working unit has changed since the answer.
      return <WhichUnit forKey={location.key} onChosen={() => redraw((n) => n + 1)} />
    }
  }
  // Keyed by screen: two screens drawn by the same component (sale bills, debit/credit notes) never share their filters.
  return (
    <ScreenMotion>
      <ScreenErrorBoundary key={hit?.item.code ?? location.pathname} resetKey={location.key}>{outlet}</ScreenErrorBoundary>
    </ScreenMotion>
  )
}

/**
 * Phones: the screen slides in when you move to another page (from the right going forward, from the left going
 * back). Only the motion is CSS (index.css, .screen-in-*), so it is off on wider screens and for "reduce motion".
 */
function ScreenMotion({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navType = useNavigationType()
  const holder = useRef<HTMLDivElement>(null)
  const lastPath = useRef(location.pathname)
  useLayoutEffect(() => {
    if (lastPath.current === location.pathname) return
    lastPath.current = location.pathname
    const el = holder.current
    if (!el) return
    el.classList.remove('screen-in-fwd', 'screen-in-back')
    void el.offsetWidth // restart the animation
    el.classList.add(navType === NavigationType.Pop ? 'screen-in-back' : 'screen-in-fwd')
  }, [location.pathname, navType])
  return (
    <div ref={holder} onAnimationEnd={(e) => { if (e.target === e.currentTarget) e.currentTarget.classList.remove('screen-in-fwd', 'screen-in-back') }}>
      {children}
    </div>
  )
}

/** Work in the source's unit, without asking. */
function SourceUnit({ unit, forKey, onChosen }: { unit: number; forKey: string; onChosen: () => void }) {
  const { company, setWorkingUnit } = useSession()
  useEffect(() => {
    chosenFor = { key: forKey, unit }
    if (unit === company?.id) onChosen()
    else setWorkingUnit(unit)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return null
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
        <p className="mt-1 text-paragraph-sm text-text-sub-600">Please send a screenshot of this message to the developer. Other screens still work.</p>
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

function WhichUnit({ forKey, onChosen }: { forKey: string; onChosen: () => void }) {
  const { units, company, setWorkingUnit } = useSession()
  // The choice is kept outside React, so it survives the redraw that changing the working unit causes.
  const pick = (id: number) => {
    chosenFor = { key: forKey, unit: id }
    if (id === company?.id) onChosen()
    else setWorkingUnit(id)
  }
  return (
    <div className="mx-auto mt-16 max-w-md rounded-2xl bg-bg-white-0 p-8 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
      <RiBuilding2Line className="mx-auto size-10 text-text-soft-400" />
      <h1 className="mt-4 text-center text-title-h6 text-text-strong-950">Which unit is this for?</h1>
      <p className="mt-2 text-center text-paragraph-sm text-text-sub-600">You have several units ticked. A new entry belongs to one of them.</p>
      <div className="mt-6 space-y-2">
        {units.map((u) => (
          <button key={u.id} type="button" onClick={() => pick(u.id)}
            className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50 hover:ring-stroke-sub-300">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-label-sm text-text-strong-950">{u.name}</span>
              <span className="block truncate text-paragraph-xs text-text-sub-600">GSTIN {u.gstin || '—'}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
