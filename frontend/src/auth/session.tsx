import { isNativeApp } from '../platform/server'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, setUnauthorizedHandler, storage } from '../api/client'
import type { Company, Session, User } from '../api/types'

interface SessionValue {
  user: User | null
  companies: Company[]
  company: Company | null
  loading: boolean
  login: (username: string, password: string) => Promise<void>
  changePassword: (oldPassword: string, newPassword: string) => Promise<void>
  logout: () => Promise<void>
  switchCompany: (id: number) => void
  refresh: () => Promise<void>
  can: (perm: string) => boolean
}

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [session, setSession] = useState<Session | null>(null)
  const [companyId, setCompanyId] = useState<number | null>(storage.company)
  const [loading, setLoading] = useState(Boolean(storage.token))

  const apply = useCallback((data: Session | null) => {
    setSession(data)
    if (!data) return
    const ids = data.companies.map((c) => c.id)
    const chosen = storage.company && ids.includes(storage.company) ? storage.company : data.default_company ?? ids[0] ?? null
    storage.company = chosen
    setCompanyId(chosen)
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

  const value = useMemo<SessionValue>(() => {
    const companies = session?.companies ?? []
    const perms = new Set(session?.user.permissions ?? [])
    return {
      user: session?.user ?? null,
      companies,
      company: companies.find((c) => c.id === companyId) ?? null,
      loading,
      refresh,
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
        storage.company = id
        setCompanyId(id)
        queryClient.clear()
      },
      can(perm) {
        return Boolean(session?.user.is_superuser) || perms.has(perm)
      },
    }
  }, [session, companyId, loading, refresh, apply, queryClient])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside SessionProvider')
  return ctx
}
