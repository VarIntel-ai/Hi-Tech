import { RiAddLine, RiBox3Line, RiLockLine } from '@remixicon/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api, qs, type Page } from '../../api/client'
import type { Hsn, Item, Uom } from '../../api/types'
import { Lookup } from '../../components/Lookup'
import { Button, ErrorBanner, Field, fieldError, FormGrid, HintText, Modal, Notice, Select, TextInput, useDebounced } from '../../components/ui'

interface NewItemOptions {
  can_add: boolean
  item_types: { value: string; label: string }[]
}

/**
 * "Add new item" from the gate entry: a short item master form, so material that isn't in the item master yet can
 * still be entered at the gate. The button is always shown; whether the item can be saved is the user's role right
 * to add items (masters.add_item), checked here first and again by the server.
 */
export function NewItemDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (item: Item) => void }) {
  const options = useQuery({ queryKey: ['/masters/items/new-options'], queryFn: () => api<NewItemOptions>('/masters/items/new-options/') })
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [itemType, setItemType] = useState('')
  const [uom, setUom] = useState<number | null>(null)
  const [hsn, setHsn] = useState<number | null>(null)
  const types = options.data?.item_types ?? []
  const type = itemType || types[0]?.value || ''

  // Items already in the master that look like what is being typed, so the same material isn't entered twice.
  const words = useDebounced(name.trim() || code.trim(), 300)
  const similar = useQuery({
    queryKey: ['/masters/items/', 'similar', words],
    queryFn: () => api<Page<Item>>(`/masters/items/${qs({ search: words, is_active: 'true', page_size: 5 })}`),
    enabled: words.length >= 3 && Boolean(options.data?.can_add),
  })
  const matches = similar.data?.results ?? []

  const save = useMutation({
    mutationFn: () => api<Item>('/masters/items/', {
      method: 'POST',
      json: { code: code.trim(), name: name.trim(), item_type: type, uom, hsn, is_stocked: true, is_active: true },
    }),
    onSuccess: (item) => onCreated(item),
  })

  if (options.data && !options.data.can_add) {
    return (
      <Modal title="Add new item" icon={RiLockLine} onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
        <Notice tone="warning" className="mb-0">
          Your role can't add items to the item master. Ask the master-data team to add it, then search for it again.
        </Notice>
      </Modal>
    )
  }

  return (
    <Modal
      title="Add new item"
      description="Saved in the item master, then added to this gate entry."
      icon={RiBox3Line}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="primary" icon={RiAddLine} disabled={save.isPending || !options.data} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save and add'}
          </Button>
        </>
      }
    >
      <ErrorBanner error={save.error && !fieldError(save.error, 'code') && !fieldError(save.error, 'name') ? save.error : null} />
      <FormGrid>
        <Field label="Code" error={fieldError(save.error, 'code')}>
          <TextInput autoFocus value={code} maxLength={30} onChange={setCode} />
        </Field>
        <Field label="Type" error={fieldError(save.error, 'item_type')}>
          <Select value={type} options={types} onChange={setItemType} />
        </Field>
        <Field label="Name" wide error={fieldError(save.error, 'name')}>
          <TextInput value={name} maxLength={200} onChange={setName} />
        </Field>
        <Field label="Unit" error={fieldError(save.error, 'uom')}>
          <Lookup<Uom> endpoint="/masters/uoms/" value={uom} onChange={(id) => setUom(id)} display={(u) => `${u.code} - ${u.name}`} aria-label="Unit" />
        </Field>
        <Field label="HSN / SAC" error={fieldError(save.error, 'hsn')} hint="Decides the GST rate when this item is billed">
          <Lookup<Hsn> endpoint="/masters/hsn/" value={hsn} onChange={(id) => setHsn(id)}
            display={(h) => `${h.code} - ${h.description} (${h.current_rate ?? '?'}%)`} aria-label="HSN / SAC" />
        </Field>
      </FormGrid>
      {matches.length > 0 && (
        <div className="mt-4 rounded-lg bg-bg-weak-50 p-3">
          <HintText className="mb-2">Already in the item master. Use one of these if it's the same material:</HintText>
          <ul className="flex flex-col gap-1">
            {matches.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 text-paragraph-sm">
                <span><strong>{m.code}</strong> {m.name} <span className="text-text-sub-600">({m.uom_code}, HSN {m.hsn_code})</span></span>
                <Button size="xsmall" onClick={() => onCreated(m)}>Use this</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  )
}
