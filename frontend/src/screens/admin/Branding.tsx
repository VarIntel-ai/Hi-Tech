/**
 * Administration › Group Branding: the group's name and logo, shown at the top left of every screen for every unit.
 * One setting for the whole group, not per unit. A logo is a PNG, JPG or WebP picture of up to 1 MB.
 */
import { apiUrl } from '../../platform/server'
import { RiDeleteBinLine, RiImageAddLine, RiPaletteLine } from '@remixicon/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError, storage } from '../../api/client'
import type { GroupSettings, SharedItemConflict } from '../../api/types'
import { useGroupSettings } from '../masters'
import { useSession } from '../../auth/session'
import { useBranding } from '../../components/Shell'
import { Button, Card, Checkbox, ErrorBanner, Field, HintText, Notice, PageHeader, Table, Td, TextInput, Th, Tr } from '../../components/ui'
import { LoginNetworkCard } from './LoginNetwork'

async function save(data: FormData) {
  const res = await fetch(apiUrl('/branding/'), {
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
        <ItemListCard />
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

/** STK-04: whether the group's units share one item list (each item ticked for the units that use it) or each unit
 * keeps its own. Switching on is refused, with the list, while a code means different items in different units. */
export function ItemListCard() {
  const { can } = useSession()
  const qc = useQueryClient()
  const settings = useGroupSettings()
  const [conflicts, setConflicts] = useState<SharedItemConflict[]>([])
  const may = can('core.change_company')
  const change = useMutation({
    mutationFn: (on: boolean) => api<GroupSettings>('/group-settings/', { method: 'PATCH', json: { shared_item_list: on } }),
    onMutate: () => setConflicts([]),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['/group-settings'] })
      void qc.invalidateQueries({ queryKey: ['/masters/items/'] })
    },
    // Refused: show which codes stand in the way.
    onError: () => void api<{ conflicts: SharedItemConflict[] }>('/group-settings/item-conflicts/').then((r) => setConflicts(r.conflicts)).catch(() => undefined),
  })
  const shared = Boolean(settings.data?.shared_item_list)
  return (
    <Card title="Item list across units" description="One item list for the whole group, or a separate list in each unit">
      <div className="space-y-4 p-5">
        <ErrorBanner error={change.error} />
        <Checkbox label="Units share one item list" checked={shared} disabled={!may || change.isPending || settings.isLoading}
          onChange={(on) => change.mutate(on)} />
        <HintText>
          {shared
            ? 'Each item is ticked for the units that use it (on the item\'s screen). Lookups in a unit show only the items ticked for it, and each unit keeps its own stock, rates of its customers and history. Switching off keeps every unit\'s items as they are; they are just no longer kept the same.'
            : 'Each unit keeps its own item list. Switching on joins items with the same code and the same details in several units into one shared item; each unit keeps its own stock and history of it.'}
        </HintText>
        {conflicts.length > 0 && (
          <div>
            <p className="mb-2 text-paragraph-sm text-text-sub-600">Give each of these one meaning first: make the details the same in every unit, or give one of them a new code.</p>
            <Table dense>
              <thead><tr><Th>Code</Th><Th>Units</Th><Th>Differs in</Th><Th>Names</Th></tr></thead>
              <tbody>
                {conflicts.map((c) => (
                  <Tr key={c.code}><Td className="font-medium">{c.code}</Td><Td>{c.units.join(', ')}</Td><Td>{c.fields.join(', ')}</Td><Td>{c.names.join(' / ')}</Td></Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
        {!may && <Notice>Only someone who may change the company settings can change this.</Notice>}
      </div>
    </Card>
  )
}
