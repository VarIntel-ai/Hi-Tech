/**
 * Phone, tablet or computer, from the screen width. The same widths as the CSS:
 * phone below 768px (bottom menu, cards), tablet and computer from 768px (side menu, tables).
 */
import { useSyncExternalStore } from 'react'

export const PHONE_QUERY = '(max-width: 767px)'

function subscribe(query: string) {
  return (onChange: () => void) => {
    const mq = window.matchMedia(query)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(subscribe(query), () => window.matchMedia(query).matches, () => false)
}

/** True on a phone-sized screen (also a narrow browser window). */
export const useIsPhone = () => useMediaQuery(PHONE_QUERY)
