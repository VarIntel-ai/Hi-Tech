import {
  RiArrowRightLine, RiCustomerService2Line, RiErrorWarningLine, RiEyeLine, RiEyeOffLine, RiLockPasswordLine, RiMoonLine, RiShieldCheckLine,
  RiSunLine, RiUser3Line,
} from '@remixicon/react'
import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { SIGNOUT_REASON } from '../../api/client'
import { useSession } from '../../auth/session'
import { ChangeCompanyLink } from '../../components/AppGate'
import { isNativeApp } from '../../platform/server'
import { brandName, useBranding } from '../../branding'
import { ErrorBanner, Field, fieldError, HintText, Notice, TextInput } from '../../components/ui'
import { useTheme } from '../../theme'
import { FactoryBackdrop } from './Backdrop'
import { PlantScene } from './PlantScene'

function PasswordInput({ value, onChange, autoComplete, placeholder, onKey, autoFocus }: {
  value: string; onChange: (v: string) => void; autoComplete: string; placeholder?: string; onKey?: (e: KeyboardEvent) => void; autoFocus?: boolean
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative" onKeyUp={onKey} onKeyDown={onKey}>
      <TextInput size="medium" type={show ? 'text' : 'password'} autoComplete={autoComplete} autoFocus={autoFocus}
        placeholder={placeholder ?? 'Password'} value={value} onChange={onChange} inputClassName="pr-9" />
      <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-text-soft-400 transition hover:text-text-sub-600">
        {show ? <RiEyeOffLine className="size-5" /> : <RiEyeLine className="size-5" />}
      </button>
    </div>
  )
}

function useCapsLock() {
  const [on, setOn] = useState(false)
  const onKey = (e: KeyboardEvent) => setOn(Boolean(e.getModifierState?.('CapsLock')))
  return [on, onKey] as const
}

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 20_000)
    return () => window.clearInterval(t)
  }, [])
  return (
    <span className="hidden tabular-nums sm:inline">
      {now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} · {now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}
    </span>
  )
}

function ThemeSwitch() {
  const { resolved, setMode } = useTheme()
  const dark = resolved === 'dark'
  return (
    <button type="button" onClick={() => setMode(dark ? 'light' : 'dark')} aria-label={dark ? 'Light mode' : 'Dark mode'}
      className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-label-xs text-[#FCD58A] ring-1 ring-inset ring-white/15 transition hover:bg-white/10">
      {dark ? <RiSunLine className="size-4" /> : <RiMoonLine className="size-4" />}
      <span className="hidden sm:inline">{dark ? 'Light mode' : 'Dark mode'}</span>
    </button>
  )
}

/** The framed login layout: a teal plant panel with the live illustration, the form card on its right,
 *  and a curved help notch at the bottom left. */
export function LoginShell({ children, note }: { children: ReactNode; note?: ReactNode }) {
  const name = brandName(useBranding().data)
  return (
    <div className="login-page relative flex min-h-screen items-center justify-center overflow-hidden p-3 sm:p-6 lg:p-10">
      <span aria-hidden className="pl-blob left-[6%] top-[10%] size-40 bg-[#7FD1C7]" />
      <span aria-hidden className="pl-blob bottom-[8%] right-[8%] size-52 bg-[#F8C96B]" style={{ animationDelay: '-4s' }} />
      <span aria-hidden className="pl-blob right-[30%] top-[4%] size-24 bg-[#9ED8E6]" style={{ animationDelay: '-8s' }} />
      <span aria-hidden className="pl-blob bottom-[4%] left-[22%] size-28 bg-[#A7E3C8]" style={{ animationDelay: '-2s' }} />
      <FactoryBackdrop />

      <div className="login-frame relative w-full max-w-[1320px] rounded-[30px] p-2.5 sm:p-3.5">
        <div className="login-panel relative flex flex-col overflow-hidden rounded-[22px] lg:block lg:rounded-bl-none">
          <header className="relative z-10 flex items-center justify-between gap-4 px-6 pt-6 text-white sm:px-9 sm:pt-8">
            <div className="flex items-center gap-3">
              <div className="flex size-10 items-center justify-center rounded-xl bg-[#F5A524] text-[#0B3438] shadow-[0_6px_20px_-6px_rgba(245,165,36,0.7)]">
                <svg viewBox="0 0 24 24" className="size-6" aria-hidden><path d="M5 19V5m0 7h7m0-7v14m4-14h4m-2 0v14" stroke="currentColor" strokeWidth="2.6" fill="none" strokeLinecap="round" /></svg>
              </div>
              <div className="leading-tight">
                <div className="text-label-md">{name}</div>
                <div className="whitespace-nowrap text-paragraph-xs text-white/60">Job work · Plating · Billing</div>
              </div>
            </div>
            <div className="flex items-center gap-4 text-paragraph-xs text-white/70">
              <Clock />
              <ThemeSwitch />
            </div>
          </header>

          {/* live plant */}
          <div className="relative h-60 sm:h-80 lg:absolute lg:bottom-[92px] lg:left-4 lg:right-[440px] lg:top-24 lg:h-auto xl:right-[470px]">
            <PlantScene className="h-full w-full" />
          </div>

          {/* form card */}
          <div className="relative z-10 mx-3 mb-3 sm:mx-6 sm:mb-6 lg:absolute lg:right-10 lg:top-1/2 lg:m-0 lg:w-[390px] lg:-translate-y-1/2 xl:right-14">
            <div className="login-card rounded-[22px] p-7 sm:p-8">{children}</div>
          </div>

          {/* curved notch with a help note */}
          <svg aria-hidden className="login-notch pointer-events-none absolute bottom-0 left-0 hidden h-[140px] w-[560px] lg:block" viewBox="0 0 560 140">
            <path d="M0 0 Q0 28 28 28 H400 C452 28 462 140 524 140 H0 Z" />
          </svg>
          <div className="absolute bottom-0 left-0 hidden h-[112px] w-[400px] items-center gap-3.5 px-7 lg:flex">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-[#E6F4F1] text-[#0E4247] ring-1 ring-inset ring-[#BFE3DC]">
              <RiCustomerService2Line className="size-6" />
            </div>
            <div className="min-w-0">
              <div className="text-label-md text-text-strong-950">Need help signing in?</div>
              <div className="text-paragraph-sm text-text-sub-600">{note ?? 'Your administrator can reset your password in a minute.'}</div>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap justify-center gap-x-5 gap-y-1 px-6 pb-5 text-paragraph-xs text-white/55 lg:absolute lg:bottom-6 lg:right-10 lg:p-0 xl:right-14">
            <span className="flex items-center gap-1.5"><RiShieldCheckLine className="size-3.5" />Secure sign-in</span>
            <span>Sessions end after 12 hours</span>
            <span>© {new Date().getFullYear()} {name}</span>
          </footer>
        </div>
      </div>
    </div>
  )
}

function SubmitButton({ busy, disabled, children }: { busy?: boolean; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="submit" disabled={disabled}
      className="login-submit group flex h-12 w-full items-center justify-between rounded-xl px-5 text-label-md text-white transition disabled:cursor-not-allowed disabled:opacity-50">
      <span>{busy ? 'Please wait…' : children}</span>
      <span className="flex size-7 items-center justify-center rounded-lg bg-white/15 transition group-enabled:group-hover:translate-x-0.5">
        <RiArrowRightLine className="size-4" />
      </span>
    </button>
  )
}

export function Login() {
  const { user, login } = useSession()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)
  const [caps, onKey] = useCapsLock()
  // Why the app signed this person out (e.g. outside the office network), shown until the next try.
  const [reason, setReason] = useState(() => sessionStorage.getItem(SIGNOUT_REASON))
  useEffect(() => { sessionStorage.removeItem(SIGNOUT_REASON) }, [])
  const navigate = useNavigate()
  if (user) return <Navigate to="/" replace />

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setReason(null)
    try {
      // Land on the app launcher once signed in (set first so the ERP screens never flash).
      navigate(isNativeApp() ? '/' : '/apps', { replace: true })
      await login(username.trim(), password)
      window.scrollTo(0, 0) // the phone keyboard may have scrolled the sign-in page
    } catch (err) {
      setError(err)
      setPassword('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <LoginShell>
      <form onSubmit={submit} className="login-rise">
        <h1 className="text-title-h4 text-text-strong-950">Welcome back</h1>
        <p className="mt-1.5 text-paragraph-sm text-text-sub-600">Sign in with the username and password from your administrator.</p>
        <div className="mt-7 flex flex-col gap-3.5">
          {Boolean(error) && <ErrorBanner error={error} />}
          {reason && !error && <Notice tone="warning" className="mb-0">{reason}</Notice>}
          <Field label="Username">
            <div className="relative">
              <TextInput size="medium" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false}
                placeholder="e.g. ravi.k" value={username} onChange={setUsername} inputClassName="pr-9" />
              <RiUser3Line className="pointer-events-none absolute right-3 top-1/2 size-5 -translate-y-1/2 text-text-soft-400" />
            </div>
          </Field>
          <Field label="Password">
            <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" onKey={onKey} />
          </Field>
          {caps && <p className="-mt-1 flex items-center gap-1.5 text-paragraph-xs text-warning-base"><RiErrorWarningLine className="size-4" />Caps Lock is on</p>}
        </div>
        <div className="mt-6 flex items-center gap-4">
          <div className="flex-1"><SubmitButton busy={busy} disabled={busy || !username.trim() || !password}>Sign in</SubmitButton></div>
          <button type="button" onClick={() => setForgot((f) => !f)} className="shrink-0 text-label-xs text-text-sub-600 underline-offset-2 hover:underline">
            Forgot password?
          </button>
        </div>
        {forgot && (
          <p className="login-rise mt-4 rounded-xl bg-bg-weak-50 p-3 text-paragraph-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">
            Ask your administrator (Users &amp; roles) to set a temporary password. You choose your own when you sign in with it.
            Never share passwords on WhatsApp or email.
          </p>
        )}
        <div className="mt-7 border-t border-stroke-soft-200 pt-5 text-center text-paragraph-xs text-text-soft-400">
          New here? Your administrator creates your login.
        </div>
        <div className="mt-3 text-center"><ChangeCompanyLink /></div>
      </form>
    </LoginShell>
  )
}

/** Shown right after sign-in when the password was set by an administrator; also used from the user menu. */
export function ChangePasswordForm({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const { changePassword, logout } = useSession()
  const [oldPw, setOldPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const mismatch = again.length > 0 && again !== newPw
  const checks = [
    [newPw.length >= 8, 'At least 8 characters'],
    [/\D/.test(newPw), 'Not only numbers'],
    [newPw.length > 0 && newPw !== oldPw, 'Different from the current one'],
  ] as const

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (mismatch) return
    setBusy(true)
    setError(null)
    try {
      await changePassword(oldPw, newPw)
      onDone?.()
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }
  const fe = (n: string) => fieldError(error, n)
  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-3.5">
      {Boolean(error) && !fe('old_password') && !fe('new_password') && <ErrorBanner error={error} />}
      <Field label={forced ? 'Temporary password' : 'Current password'} error={fe('old_password')}>
        <PasswordInput value={oldPw} onChange={setOldPw} autoComplete="current-password" autoFocus />
      </Field>
      <Field label="New password" error={fe('new_password')}>
        <PasswordInput value={newPw} onChange={setNewPw} autoComplete="new-password" placeholder="Something only you know" />
      </Field>
      <ul className="-mt-1 flex flex-col gap-1">
        {checks.map(([ok, label]) => (
          <li key={label} className={`flex items-center gap-2 text-paragraph-xs ${ok ? 'text-success-base' : 'text-text-soft-400'}`}>
            <span className={`size-1.5 rounded-full ${ok ? 'bg-success-base' : 'bg-stroke-sub-300'}`} />{label}
          </li>
        ))}
      </ul>
      <Field label="New password again" error={mismatch ? 'The two new passwords are not the same.' : undefined}>
        <PasswordInput value={again} onChange={setAgain} autoComplete="new-password" placeholder="Type it once more" />
      </Field>
      <div className="mt-2">
        <SubmitButton busy={busy} disabled={busy || !oldPw || !newPw || mismatch || again !== newPw}>Change password</SubmitButton>
      </div>
      {forced && (
        <button type="button" onClick={() => void logout()} className="text-label-xs text-text-sub-600 underline-offset-2 hover:underline">
          Sign out instead
        </button>
      )}
      <HintText>Common passwords (like "password123") and ones close to your name are refused.</HintText>
    </form>
  )
}

export function ForcedPasswordChange() {
  const { user } = useSession()
  return (
    <LoginShell note="Forgot the temporary password? Ask your administrator for a new one.">
      <div className="login-rise">
        <div className="mb-4 flex size-11 items-center justify-center rounded-xl bg-[#FEF3C7] text-[#B45309]">
          <RiLockPasswordLine className="size-5" />
        </div>
        <h1 className="text-title-h5 text-text-strong-950">Choose your own password</h1>
        <p className="mb-6 mt-1.5 text-paragraph-sm text-text-sub-600">
          Hello {user?.first_name || user?.username}. You signed in with a temporary password; set your own before you start.
        </p>
        <ChangePasswordForm forced />
      </div>
    </LoginShell>
  )
}
