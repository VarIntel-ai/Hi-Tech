import { isNativeApp } from '../platform/server'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, setRowUnitHandler, setUnauthorizedHandler, storage } from '../api/client'
import type { Company, Licence, Session, User } from '../api/types'

interface SessionValue {
  user: User | null
  companies: Company[]
  company: Company | null
  loading: boolean
  login: (username: string, password: string) => Promise<void>
  changePassword: (oldPassword: string, newPassword: string) => Promise<void>
  logout: () => Promise<void>
  switchCompany: (id: number) => void
  /** Units ticked in the header: always holds the working unit (`company`). */
  units: Company[]
  /** Tick these units (the working unit stays if it is among them, else the first becomes it). */
  pickUnits: (ids: number[]) => void
  /** Make one of the ticked units the one new entries are made in, keeping the ticks. */
  setWorkingUnit: (id: number) => void
  refresh: () => Promise<void>
  can: (perm: string) => boolean
  /** Where the subscription stands (warning / read-only banner). */
  licence: Licence | null
}

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [session, setSession] = useState<Session | null>(null)
  const [companyId, setCompanyId] = useState<number | null>(storage.company)
  const [unitIds, setUnitIds] = useState<number[]>(storage.units)
  const [loading, setLoading] = useState(Boolean(storage.token))

  const apply = useCallback((data: Session | null) => {
    setSession(data)
    if (!data) return
    const ids = data.companies.map((c) => c.id)
    const chosen = storage.company && ids.includes(storage.company) ? storage.company : data.default_company ?? ids[0] ?? null
    storage.company = chosen
    setCompanyId(chosen)
    // Ticked units the user has lost access to drop out; the working unit is always ticked.
    const kept = storage.units.filter((id) => ids.includes(id))
    const units = chosen && kept.includes(chosen) && kept.length > 1 ? kept : []
    storage.units = units
    setUnitIds(units)
  }, [])

  const refresh = useCallback(async () => {
    if (!storage.token) return
    try {
      apply(await api<Session>('/auth/me/'))
    } finally {
      setLoading(false)
    }
  }, [apply])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      storage.token = null
      setSession(null)
    })
    void refresh()
  }, [refresh])

  // Opening another unit's record (from a list showing several units) makes that unit the working unit.
  useEffect(() => {
    setRowUnitHandler((unit) => {
      if (storage.company === unit) return
      storage.company = unit
      setCompanyId(unit)
      queryClient.clear()
    })
  }, [queryClient])

  const value = useMemo<SessionValue>(() => {
    const companies = session?.companies ?? []
    const perms = new Set(session?.user.permissions ?? [])
    const company = companies.find((c) => c.id === companyId) ?? null
    const ticked = unitIds.length > 1 ? companies.filter((c) => unitIds.includes(c.id)) : company ? [company] : []
    return {
      user: session?.user ?? null,
      companies,
      company,
      units: ticked,
      loading,
      refresh,
      licence: session?.licence ?? null,
      async login(username, password) {
        // The phone app has its own sign-in, separate from the website's: signing out on one leaves the other signed in.
        const data = await api<Session>('/auth/login/', { method: 'POST', json: { username, password, device: isNativeApp() ? 'app' : 'web' } })
        storage.token = data.token
        apply(data)
      },
      async changePassword(oldPassword, newPassword) {
        const data = await api<Session>('/auth/change-password/', { method: 'POST', json: { old_password: oldPassword, new_password: newPassword } })
        storage.token = data.token
        apply(data)
      },
      async logout() {
        try {
          await api('/auth/logout/', { method: 'POST' })
        } finally {
          storage.token = null
          setSession(null)
          queryClient.clear()
        }
      },
      switchCompany(id) {
        // Opening one unit on its own: the other ticks go.
        storage.company = id
        storage.units = []
        setCompanyId(id)
        setUnitIds([])
        queryClient.clear()
      },
      pickUnits(ids) {
        const valid = companies.map((c) => c.id).filter((id) => ids.includes(id))
        if (!valid.length) return
        const working = companyId && valid.includes(companyId) ? companyId : valid[0]!
        storage.company = working
        storage.units = valid.length > 1 ? valid : []
        setCompanyId(working)
        setUnitIds(valid.length > 1 ? valid : [])
        queryClient.clear()
      },
      setWorkingUnit(id) {
        if (!companies.some((c) => c.id === id)) return
        storage.company = id
        setCompanyId(id)
        if (unitIds.length > 1 && !unitIds.includes(id)) {
          storage.units = [...unitIds, id]
          setUnitIds([...unitIds, id])
        }
        queryClient.clear()
      },
      can(perm) {
        return Boolean(session?.user.is_superuser) || perms.has(perm)
      },
    }
  }, [session, companyId, unitIds, loading, refresh, apply, queryClient])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside SessionProvider')
  return ctx
}
