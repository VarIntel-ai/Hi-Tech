import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export type ThemeMode = 'light' | 'dark' | 'system'

const KEY = 'erp.theme'

interface ThemeValue {
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
  /** The theme actually shown after resolving "system". */
  resolved: 'light' | 'dark'
}

const ThemeContext = createContext<ThemeValue | null>(null)

function readMode(): ThemeMode {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches

/** Light / dark / follow the computer. The choice is remembered in this browser. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readMode)
  const [system, setSystem] = useState<'light' | 'dark'>(systemDark() ? 'dark' : 'light')

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystem(mq.matches ? 'dark' : 'light')
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const resolved = mode === 'system' ? system : mode

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolved === 'dark')
  }, [resolved])

  const setMode = useCallback((next: ThemeMode) => {
    if (next === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, next)
    setModeState(next)
  }, [])

  const value = useMemo(() => ({ mode, setMode, resolved }), [mode, setMode, resolved])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider')
  return ctx
}
