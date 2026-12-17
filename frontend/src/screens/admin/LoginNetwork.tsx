/**
 * Sign in only from the office network (SYS-10). One setting for the whole organisation, for the web app and the
 * desktop app alike: when on, people can sign in and keep working only from the listed addresses, except those
 * ticked "May sign in from outside the office" on their user, and Varintel's administrators.
 */
import { RiAddLine, RiDeleteBinLine, RiShieldKeyholeLine } from '@remixicon/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { Button, Card, Checkbox, ErrorBanner, fieldError, HintText, Notice, TextInput } from '../../components/ui'

interface Entry { address: string; label: string }
interface Policy {
  enabled: boolean
  allowed: Entry[]
  your_ip: string | null
  your_ip_allowed: boolean
  you_are_exempt: boolean
}

const KEY = ['/login-network/']

export function LoginNetworkCard() {
  const { can } = useSession()
  const may = can('core.change_company')
  const qc = useQueryClient()
  // Only for those who may change it: the list names the offices' addresses (the server refuses others).
  const policy = useQuery({ queryKey: KEY, queryFn: () => api<Policy>('/login-network/'), enabled: may })
  const [enabled, setEnabled] = useState(false)
  const [rows, setRows] = useState<Entry[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [saved, setSaved] = useState(false)

  const reset = (p: Policy) => { setEnabled(p.enabled); setRows(p.allowed.length ? p.allowed : []) }
  useEffect(() => { if (policy.data) reset(policy.data) }, [policy.data])

  const p = policy.data
  const clean = rows.filter((r) => r.address.trim())
  const dirty = p ? enabled !== p.enabled || JSON.stringify(clean) !== JSON.stringify(p.allowed) : false
  const myIp = p?.your_ip ?? null
  const listed = myIp ? clean.some((r) => r.address.trim() === myIp) : false
  // The server checks ranges too; this only tells the admin early that the list may leave them out.
  const mayLockOut = enabled && !p?.you_are_exempt && !listed && !(p?.your_ip_allowed && !dirty)

  const set = (i: number, part: Partial<Entry>) => setRows((rs) => rs.map((r, n) => (n === i ? { ...r, ...part } : r)))
  async function save() {
    setBusy(true); setError(null); setSaved(false)
    try {
      const data = await api<Policy>('/login-network/', { method: 'PUT', json: { enabled, allowed: clean } })
      qc.setQueryData(KEY, data)
      reset(data)
      setSaved(true)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }
  const listError = fieldError(error, 'allowed')

  if (!may) return null
  return (
    <Card title="Sign in from the office only" icon={RiShieldKeyholeLine}
      description="For the whole organisation, in the web app and the desktop app">
      <div className="space-y-4 p-5">
        <ErrorBanner error={listError ? null : error} />
        {listError && <Notice tone="error">{listError}</Notice>}
        {saved && <Notice tone="success">Saved. It applies to everyone's next click.</Notice>}
        <div>
          <Checkbox disabled={!may || !p} checked={enabled} onChange={setEnabled}
            label={<span className="text-label-sm text-text-strong-950">Allow sign-in only from these addresses</span>} />
          <HintText className="pl-6">
            Off: people can sign in from anywhere. On: from any other address, signing in is refused and anyone already signed
            in is signed out. People ticked "May sign in from outside the office" in Users &amp; roles, and Varintel's
            administrators, can always sign in.
          </HintText>
        </div>

        <div className="space-y-2">
          <span className="block text-label-sm text-text-strong-950">Office addresses</span>
          <HintText>The office's internet (public) IP address, e.g. 203.0.113.10, or a range such as 203.0.113.0/24. Ask your
            internet provider for a fixed address.</HintText>
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <TextInput className="w-56" value={r.address} disabled={!may} placeholder="203.0.113.10"
                onChange={(v) => set(i, { address: v.trim() })} />
              <TextInput className="min-w-0 flex-1" value={r.label} disabled={!may} maxLength={60} placeholder="e.g. Bawal plant"
                onChange={(v) => set(i, { label: v })} />
              {may && <Button tone="ghost" icon={RiDeleteBinLine} aria-label="Remove" onClick={() => setRows((rs) => rs.filter((_, n) => n !== i))} />}
            </div>
          ))}
          {!rows.length && <p className="text-paragraph-xs text-text-soft-400">No addresses yet.</p>}
          {may && (
            <div className="flex flex-wrap gap-2">
              <Button icon={RiAddLine} onClick={() => setRows((rs) => [...rs, { address: '', label: '' }])}>Add address</Button>
              {myIp && !listed && (
                <Button icon={RiAddLine} onClick={() => setRows((rs) => [...rs, { address: myIp, label: 'This office' }])}>
                  Add my current address ({myIp})
                </Button>
              )}
            </div>
          )}
          {myIp && <HintText>You are signing in from {myIp}{p?.your_ip_allowed ? ', which is on the saved list.' : '.'}</HintText>}
        </div>

        {mayLockOut && may && !listError && (
          <Notice tone="warning">
            Your own address ({myIp ?? 'unknown'}) is not in the list. Add it first, or you would be signed out as soon as
            this is saved (saving is refused for that reason).
          </Notice>
        )}

        {may ? (
          <div className="flex justify-end gap-2">
            {dirty && p && <Button tone="ghost" disabled={busy} onClick={() => reset(p)}>Undo</Button>}
            <Button tone="primary" disabled={busy || !dirty} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</Button>
          </div>
        ) : <Notice>Only someone who may change the company settings can change this.</Notice>}
      </div>
    </Card>
  )
}
