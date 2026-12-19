import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { RiBuilding2Line, RiHistoryLine, RiLogoutBoxRLine, RiShieldUserLine } from '@remixicon/react'
import { api, token, type Me } from './api'
import { cn } from '@/alignui/utils/cn'
import Activity from './pages/Activity'
import Admins from './pages/Admins'
import Login from './pages/Login'
import NewOrganisation from './pages/NewOrganisation'
import Organisation from './pages/Organisation'
import Organisations from './pages/Organisations'
import * as Button from '@/alignui/button'
import { Problem, Spinner } from './ui'

export default function App() {
  const [signedIn, setSignedIn] = useState(() => !!token.get())
  const qc = useQueryClient()
  useEffect(() => {
    const out = () => {
      setSignedIn(false)
      qc.clear()
    }
    window.addEventListener('platform:signed-out', out)
    return () => window.removeEventListener('platform:signed-out', out)
  }, [qc])

  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('me/'), enabled: signedIn })

  if (!signedIn) return <Login onSignedIn={() => setSignedIn(true)} />
  const signOut = async () => {
    try {
      await api('auth/logout/', { method: 'POST' })
    } catch {
      /* signing out anyway */
    }
    token.clear()
    qc.clear()
    setSignedIn(false)
  }

  if (me.isPending)
    return (
      <div className="grid min-h-screen place-items-center">
        <Spinner />
      </div>
    )
  if (!me.data)
    return (
      <div className="grid min-h-screen place-items-center px-4">
        <div className="flex max-w-sm flex-col gap-3">
          <Problem>The console can't reach the server: {me.error?.message ?? 'no answer'}.</Problem>
          <div className="flex gap-2">
            <Button.Root size="small" onClick={() => void me.refetch()}>Try again</Button.Root>
            <Button.Root size="small" mode="stroke" variant="neutral" onClick={() => void signOut()}>Sign out</Button.Root>
          </div>
        </div>
      </div>
    )

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-stroke-soft-200 bg-bg-white-0 px-3 py-5">
        <div className="mb-6 flex items-center gap-2.5 px-2">
          <div className="grid size-9 place-items-center rounded-xl bg-text-strong-950 text-label-sm text-text-white-0">V</div>
          <div className="leading-tight">
            <div className="text-label-sm text-text-strong-950">Varintel</div>
            <div className="text-paragraph-xs text-text-soft-400">Platform console</div>
          </div>
        </div>
        <nav className="flex flex-col gap-1">
          <Item to="/organisations" icon={RiBuilding2Line}>Organisations</Item>
          <Item to="/activity" icon={RiHistoryLine}>Activity</Item>
          <Item to="/admins" icon={RiShieldUserLine}>Platform admins</Item>
        </nav>
        <div className="mt-auto border-t border-stroke-soft-200 px-2 pt-4">
          <div className="text-label-sm text-text-strong-950">{me.data?.name}</div>
          <div className="text-paragraph-xs text-text-soft-400">{me.data?.username}</div>
          <button
            onClick={signOut}
            className="mt-3 flex items-center gap-1.5 text-label-xs text-text-sub-600 hover:text-text-strong-950"
          >
            <RiLogoutBoxRLine className="size-4" /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-8 py-7">
        <div className="mx-auto max-w-6xl">
          <Routes>
            <Route path="/" element={<Navigate to="/organisations" replace />} />
            <Route path="/organisations" element={<Organisations me={me.data} />} />
            <Route path="/organisations/new" element={<NewOrganisation me={me.data} />} />
            <Route path="/organisations/:id" element={<Organisation me={me.data} />} />
            <Route path="/activity" element={<Activity />} />
            <Route path="/admins" element={<Admins />} />
            <Route path="*" element={<Navigate to="/organisations" replace />} />
          </Routes>
        </div>
      </main>
    </div>
  )
}

function Item({ to, icon: Icon, children }: { to: string; icon: typeof RiBuilding2Line; children: string }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-label-sm transition',
          isActive ? 'bg-bg-weak-50 text-text-strong-950' : 'text-text-sub-600 hover:bg-bg-weak-50 hover:text-text-strong-950',
        )
      }
    >
      <Icon className="size-[18px]" />
      {children}
    </NavLink>
  )
}
