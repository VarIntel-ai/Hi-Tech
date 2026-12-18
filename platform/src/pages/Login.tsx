import { useState, type FormEvent } from 'react'
import * as Button from '@/alignui/button'
import { api, token, type Me } from '../api'
import { Field, Problem } from '../ui'

export default function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await api<{ token: string; user: Me }>('auth/login/', { method: 'POST', body: { username, password } })
      token.set(r.token)
      onSignedIn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-bg-white-0 p-7 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="grid size-10 place-items-center rounded-xl bg-text-strong-950 text-label-md text-text-white-0">V</div>
          <div>
            <h1 className="text-label-lg text-text-strong-950">Varintel platform console</h1>
            <p className="text-paragraph-xs text-text-soft-400">For Varintel's platform admins only</p>
          </div>
        </div>
        <div className="flex flex-col gap-4">
          <Field label="Username" name="username" value={username} onChange={setUsername} autoComplete="username" required />
          <Field label="Password" name="password" type="password" value={password} onChange={setPassword} autoComplete="current-password" required />
          <Problem>{error}</Problem>
          <Button.Root type="submit" disabled={busy || !username || !password}>
            {busy ? 'Signing in…' : 'Sign in'}
          </Button.Root>
        </div>
      </form>
    </div>
  )
}
