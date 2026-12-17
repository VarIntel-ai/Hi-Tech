/**
 * Administration › Group Branding: the group's name and logo, shown at the top left of every screen for every unit.
 * One setting for the whole group, not per unit. A logo is a PNG, JPG or WebP picture of up to 1 MB.
 */
import { RiDeleteBinLine, RiImageAddLine, RiPaletteLine } from '@remixicon/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ApiError, storage } from '../../api/client'
import { useSession } from '../../auth/session'
import { useBranding } from '../../components/Shell'
import { Button, Card, ErrorBanner, Field, Notice, PageHeader, TextInput } from '../../components/ui'
import { LoginNetworkCard } from './LoginNetwork'

async function save(data: FormData) {
  const res = await fetch('/api/branding/', {
    method: 'PUT', body: data, headers: { Authorization: `Token ${storage.token}`, 'X-Company': String(storage.company) },
  })
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => res.statusText))
}

export function BrandingScreen() {
  return (
    <div className="mx-auto max-w-[720px]">
      <PageHeader title="Group Branding" icon={RiPaletteLine}
        description="Your group's name and logo, shown at the top left of every screen, for every unit." />
      <div className="flex flex-col gap-6">
        <BrandingCard />
        <LoginNetworkCard />
      </div>
    </div>
  )
}

/** The logo and group name card; also shown in Company Setup. Its own buttons save it, apart from any form around it. */
export function BrandingCard() {
  const { can } = useSession()
  const branding = useBranding()
  const qc = useQueryClient()
  const file = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => { if (branding.data) setName(branding.data.name) }, [branding.data])
  const may = can('core.change_company')

  const run = async (fill: (d: FormData) => void) => {
    setBusy(true); setError(null); setSaved(false)
    try {
      const d = new FormData()
      fill(d)
      await save(d)
      await qc.invalidateQueries({ queryKey: ['/branding'] })
      setSaved(true)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
      if (file.current) file.current.value = ''
    }
  }

  const logo = branding.data?.logo
  return (
      <Card title="Group logo and name" description="Shown at the top left of every screen, for every unit">
        <div className="space-y-5 p-5">
          <ErrorBanner error={error} />
          {saved && <Notice tone="success">Saved. Everyone sees it the next time a screen opens.</Notice>}
          <div className="flex items-center gap-4">
            <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-bg-weak-50 ring-1 ring-inset ring-stroke-soft-200">
              {logo ? <img src={logo} alt="Group logo" className="size-full object-contain" /> : <RiImageAddLine className="size-7 text-text-soft-400" />}
            </div>
            <div className="space-y-2">
              <p className="text-paragraph-sm text-text-sub-600">PNG, JPG or WebP, up to 1 MB. A square picture looks best.</p>
              {may && (
                <div className="flex flex-wrap gap-2">
                  <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void run((d) => d.append('logo', f)) }} />
                  <Button icon={RiImageAddLine} disabled={busy} onClick={() => file.current?.click()}>{logo ? 'Change logo' : 'Upload logo'}</Button>
                  {logo && <Button tone="ghost" icon={RiDeleteBinLine} disabled={busy} onClick={() => void run((d) => d.append('remove_logo', '1'))}>Remove</Button>}
                </div>
              )}
            </div>
          </div>
          <Field label="Group name" hint="Empty: the header shows the unit's own name.">
            <TextInput value={name} onChange={setName} maxLength={60} disabled={!may} placeholder="e.g. Hi-Tech Group"
              onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} />
          </Field>
          {may ? (
            <div className="flex justify-end">
              <Button tone="primary" disabled={busy || name === (branding.data?.name ?? '')} onClick={() => void run((d) => d.append('name', name))}>Save name</Button>
            </div>
          ) : <Notice>Only someone who may change the company settings can change these.</Notice>}
        </div>
      </Card>
  )
}
