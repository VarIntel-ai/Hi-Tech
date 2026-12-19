/**
 * What the Android app shows before the usual sign-in:
 *  1. the first time: "Enter your company code" (hitech → https://hitech.varintel.ai), remembered after;
 *  2. a check that the server can be reached and still works with this app version:
 *     no internet → a screen with Try again; app too old → a screen asking to update it.
 * In a browser it shows its children straight away and does nothing else.
 */
import { RiArrowRightLine, RiBuilding2Line, RiDownloadCloud2Line, RiRefreshLine, RiWifiOffLine } from '@remixicon/react'
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { storage } from '../api/client'
import { loadToken } from '../platform/secureToken'
import { isNativeApp, serverFromInput, serverLabel, serverUrl, setServerUrl } from '../platform/server'
import { APP_VERSION, versionState, type ServerVersions } from '../platform/version'
import { Button, Field, Loading, Notice, TextInput } from './ui'

type Gate = 'starting' | 'company' | 'offline' | 'update' | 'ready'

/** Why a server could not be used: the phone is offline, nothing answered in time, nothing answered at all,
 *  or a server answered but is not set up for the app. */
type Trouble = 'offline' | 'slow' | 'unreachable' | 'not-ready'

class ServerTrouble extends Error {
  readonly trouble: Trouble
  constructor(trouble: Trouble) {
    super(trouble)
    this.trouble = trouble
  }
}

/** Asks a server which app versions it works with. Throws a ServerTrouble saying why it could not. */
async function askServer(server: string): Promise<ServerVersions> {
  if (!navigator.onLine) throw new ServerTrouble('offline')
  let res: Response
  try {
    res = await fetch(`${server}/api/app/version/`, { signal: AbortSignal.timeout(15_000), cache: 'no-store' })
  } catch (e) {
    throw new ServerTrouble((e as Error).name === 'TimeoutError' ? 'slow' : 'unreachable')
  }
  // A website answered, but not with the app's version check: the server is not ready for the app.
  const body = res.ok ? await res.json().catch(() => null) as ServerVersions | null : null
  if (!body?.min_version) throw new ServerTrouble('not-ready')
  return body
}

/** The words for each trouble, naming the address that was tried. */
function troubleText(e: unknown, server: string): string {
  const where = server.replace(/^https?:\/\//, '')
  switch (e instanceof ServerTrouble ? e.trouble : 'unreachable') {
    case 'offline': return 'Your phone is not connected to the internet. Turn on mobile data or Wi-Fi, then try again.'
    case 'slow': return `${where} took too long to answer. Check your internet, then try again.`
    case 'not-ready': return `${where} answered, but it is not set up for the app yet. Ask your office.`
    default: return `Could not reach ${where}. Check the spelling of the code. If it is right, the server may not be set up for the app yet: ask your office.`
  }
}

/** Test builds load their screens over plain http; only they may offer the test server on the developer's computer. */
const TEST_SERVER = 'http://10.0.2.2:8081'
const isTestBuild = () => window.location.protocol === 'http:'

export function AppGate({ children }: { children: ReactNode }) {
  const native = isNativeApp()
  const [gate, setGate] = useState<Gate>(native ? 'starting' : 'ready')
  const [why, setWhy] = useState('')

  const check = useCallback(async () => {
    const server = serverUrl()
    if (!server) return setGate('company')
    setGate('starting')
    try {
      const versions = await askServer(server)
      setGate(versionState(APP_VERSION, versions) === 'update-required' ? 'update' : 'ready')
    } catch (err) {
      setWhy(troubleText(err, server))
      setGate('offline')
    }
  }, [])

  useEffect(() => {
    if (!native) return
    void loadToken().then(check)
  }, [native, check])

  if (gate === 'ready') return <>{children}</>
  if (gate === 'starting') return <Loading />
  if (gate === 'company') return <CompanyCode onDone={() => void check()} />
  if (gate === 'offline') return <Offline why={why} onRetry={() => void check()} onChange={() => setGate('company')} />
  return <UpdateNeeded />
}

function GateScreen({ icon: Icon, title, children }: { icon: typeof RiBuilding2Line; title: string; children: ReactNode }) {
  return (
    <main className="gate-screen">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex size-14 items-center justify-center rounded-2xl bg-primary-alpha-10 text-primary-base">
          <Icon className="size-7" />
        </div>
        <h1 className="text-title-h5 text-text-strong-950">{title}</h1>
        {children}
      </div>
    </main>
  )
}

/** First screen of the app: which company's server to use. */
function CompanyCode({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const target = serverFromInput(code)

  async function connect(server: string | null) {
    if (!server) return setError('That is not a company code. It is one word, like hitech.')
    setBusy(true)
    setError('')
    try {
      await askServer(server)
      setServerUrl(server)
      onDone()
    } catch (err) {
      setError(troubleText(err, server))
    } finally {
      setBusy(false)
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    void connect(target)
  }

  return (
    <GateScreen icon={RiBuilding2Line} title="Enter your company code">
      <p className="mt-2 text-paragraph-md text-text-sub-600">You only do this once. Ask your office if you do not know it.</p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
        <Field label="Company code" error={error || undefined}
          hint={target ? `Connects to ${target.replace(/^https?:\/\//, '')}` : undefined}>
          <TextInput size="medium" value={code} onChange={(v) => { setCode(v); setError('') }} placeholder="e.g. hitech" autoFocus
            autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go" />
        </Field>
        <Button type="submit" tone="primary" size="medium" iconRight={RiArrowRightLine} disabled={busy || !code.trim()}>
          {busy ? 'Checking…' : 'Continue'}
        </Button>
      </form>
      {isTestBuild() && (
        <div className="mt-8 rounded-2xl border border-dashed border-stroke-sub-300 p-4">
          <p className="m-0 text-paragraph-sm text-text-sub-600">Test version only: use the test server on the computer this emulator runs on.</p>
          <Button className="mt-3 w-full" size="medium" disabled={busy} onClick={() => { setCode(TEST_SERVER); void connect(TEST_SERVER) }}>
            Use the test server
          </Button>
        </div>
      )}
    </GateScreen>
  )
}

function Offline({ why, onRetry, onChange }: { why: string; onRetry: () => void; onChange: () => void }) {
  return (
    <GateScreen icon={RiWifiOffLine} title="No connection">
      <p className="mt-2 text-paragraph-md text-text-sub-600">{why}</p>
      <div className="mt-6 flex flex-col gap-3">
        <Button tone="primary" size="medium" icon={RiRefreshLine} onClick={onRetry}>Try again</Button>
        <Button tone="ghost" size="medium" onClick={onChange}>Use a different company code</Button>
      </div>
    </GateScreen>
  )
}

function UpdateNeeded() {
  return (
    <GateScreen icon={RiDownloadCloud2Line} title="Please update the app">
      <p className="mt-2 text-paragraph-md text-text-sub-600">
        This version ({APP_VERSION}) no longer works with your company&apos;s server. Install the newest version, then open the app again.
      </p>
      <Notice className="mt-6">Ask your office for the new version if your phone does not offer it.</Notice>
    </GateScreen>
  )
}

/** "Change company" link for the sign-in screen inside the app. */
export function ChangeCompanyLink() {
  if (!isNativeApp()) return null
  return (
    <button type="button" className="text-label-sm text-text-sub-600 underline-offset-2 hover:underline"
      onClick={() => { storage.token = null; storage.company = null; setServerUrl(''); window.location.replace('/') }}>
      Company: {serverLabel(serverUrl())} · Change
    </button>
  )
}
