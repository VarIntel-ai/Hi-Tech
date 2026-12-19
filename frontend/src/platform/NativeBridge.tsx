/**
 * Phone behaviour that only the Android app needs (a browser already does these itself):
 *  - Back (gesture or button): closes an open pop-up, then the slide-in menu, then goes back a
 *    screen; on Home it puts the app away, like other Android apps.
 *  - Pull down at the top of a screen to load it again.
 *  - A strip saying "No internet" while the phone is offline.
 *  - The clock, battery and signal icons at the top in a colour that shows: white on the dark theme and on the
 *    welcome dashboard, dark on the light theme.
 * Renders nothing in a browser.
 */
import { App } from '@capacitor/app'
import { SystemBars, SystemBarsStyle } from '@capacitor/core'
import { RiLoader4Line, RiWifiOffLine } from '@remixicon/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isNativeApp } from './server'

/** Event the Shell listens to: it cancels it when it closed its slide-in menu, so nothing else happens. */
export const BACK_EVENT = 'erp:back'

const POPUP = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

export function NativeBridge() {
  if (!isNativeApp()) return null
  return (
    <>
      <BackButton />
      <PullToRefresh />
      <OfflineStrip />
      <SystemBarColours />
    </>
  )
}

/** Sets the phone's own bar icons to suit the screen, again whenever the screen or the app's theme changes. */
function SystemBarColours() {
  const { pathname } = useLocation()
  useEffect(() => {
    const apply = () => {
      const dark = pathname === '/welcome' || document.documentElement.classList.contains('dark')
      void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => undefined)
    }
    apply()
    const watch = new MutationObserver(apply)
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => watch.disconnect()
  }, [pathname])
  return null
}

function BackButton() {
  const navigate = useNavigate()
  const location = useLocation()
  const where = useRef(location.pathname)
  where.current = location.pathname

  useEffect(() => {
    const handle = App.addListener('backButton', () => {
      // 1. An open pop-up closes, as with the Esc key on a computer.
      if (document.querySelector(POPUP)) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        return
      }
      // 2. The slide-in menu closes.
      if (!window.dispatchEvent(new Event(BACK_EVENT, { cancelable: true }))) return
      // 3. Back one screen; a screen opened directly goes back to Home.
      // The welcome dashboard: opened from Home, back returns there; shown at start, it counts as Home
      // (going back to Home from there would only open it again).
      if (where.current === '/welcome') {
        const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
        if (idx > 0) navigate(-1)
        else void App.minimizeApp()
        return
      }
      if (where.current !== '/') {
        const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
        if (idx > 0) navigate(-1)
        else navigate('/', { replace: true })
        return
      }
      // 4. On Home: put the app away (it stays signed in, in the recent apps list).
      void App.minimizeApp()
    })
    return () => { void handle.then((h) => h.remove()) }
  }, [navigate])
  return null
}

const PULL_NEEDED = 80

function PullToRefresh() {
  const queryClient = useQueryClient()
  const [pull, setPull] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let startY: number | null = null
    let distance = 0
    const onStart = (e: TouchEvent) => {
      const target = e.target as Element | null
      // Only from the very top of the page, and not inside the menu, a pop-up or a box that scrolls by itself.
      if (window.scrollY > 0 || busy || target?.closest(`aside, ${POPUP}`) || scrolledInside(target)) return
      startY = e.touches[0]!.clientY
      distance = 0
    }
    const onMove = (e: TouchEvent) => {
      if (startY === null) return
      distance = Math.max(0, e.touches[0]!.clientY - startY)
      if (window.scrollY > 0) distance = 0
      setPull(Math.min(distance, PULL_NEEDED * 1.5))
    }
    const onEnd = () => {
      if (startY === null) return
      startY = null
      setPull(0)
      if (distance < PULL_NEEDED) return
      setBusy(true)
      void queryClient.refetchQueries({ type: 'active' }).finally(() => setBusy(false))
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onEnd)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
    }
  }, [queryClient, busy])

  if (!pull && !busy) return null
  const ready = pull >= PULL_NEEDED
  return (
    <div className="pull-refresh" style={{ transform: `translate(-50%, ${busy ? 48 : pull * 0.6}px)` }} aria-live="polite">
      <RiLoader4Line className={busy ? 'size-5 animate-spin' : 'size-5'} style={busy ? undefined : { transform: `rotate(${pull * 3}deg)`, opacity: ready ? 1 : 0.5 }} />
      <span className="sr-only">{busy ? 'Loading again' : ready ? 'Let go to load again' : 'Pull down to load again'}</span>
    </div>
  )
}

/** True when the touch began inside a box that is itself scrolled down (its own pull should scroll it, not refresh). */
function scrolledInside(el: Element | null): boolean {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollTop > 0) return true
  }
  return false
}

function OfflineStrip() {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  if (online) return null
  return (
    <div className="offline-strip" role="status">
      <RiWifiOffLine className="size-5 shrink-0" />
      No internet. Changes cannot be saved until it is back.
    </div>
  )
}
