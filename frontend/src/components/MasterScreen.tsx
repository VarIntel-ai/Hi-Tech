import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, qs, type Page } from '../api/client'
import type { State } from '../api/types'
import { useSession } from '../auth/session'
import { Lookup } from './Lookup'
import { UnitTag } from './UnitTag'
import { AddressBox, ADDRESS_LINE, joinAddress, splitAddress } from './AddressBox'
import { RiAddLine, RiArrowLeftSLine, RiArrowRightSLine, RiCloseLine, RiDeleteBinLine, RiSearchLine } from '@remixicon/react'
import { MENU } from '../menu'
import {
  Button, Card, Checkbox, cn, EmptyRow, ErrorBanner, Field, fieldError, IconButton, Modal, Notice, PageHeader, Pager, Select, Table, Td, TextArea,
  TextInput, Th, Tr, useDebounced, useParamState,
} from './ui'

export type FieldType = 'text' | 'number' | 'checkbox' | 'select' | 'lookup' | 'state' | 'textarea' | 'date' | 'address'

export interface FieldDef {
  name: string
  label: string
  type?: FieldType
  options?: { value: string | number; label: string }[]
  endpoint?: string
  display?: (record: any) => string
  wide?: boolean
  hint?: string
  readOnlyOnEdit?: boolean
  maxLength?: number
  /** Starts a titled group of fields, e.g. "GST" or "Billing address". */
  section?: string
  /** Other fields worked out from this one as it is typed, e.g. PAN and state from a GSTIN. */
  derive?: (value: any, record: Record<string, any>, states: State[]) => Record<string, unknown>
}

export interface Column<T> {
  label: string
  render: (row: T) => ReactNode
  align?: 'right'
  strong?: boolean
}

export interface MasterConfig<T extends { id: number }> {
  title: string
  code: string
  endpoint: string
  /** permission base, e.g. "masters.item" → masters.add_item / change_item / delete_item */
  perm: string
  columns: Column<T>[]
  fields: FieldDef[]
  blank: Record<string, unknown>
  /** Extra form content, e.g. a sub-grid of addresses or rates. */
  extra?: (form: Record<string, any>, set: (patch: Record<string, unknown>) => void, error: unknown) => ReactNode
  paginated?: boolean
  filters?: Record<string, string>
}

export function useStates() {
  return useQuery({ queryKey: ['states'], queryFn: () => api<State[]>('/states/'), staleTime: Infinity })
}

function permName(perm: string, action: string) {
  const [app, model] = perm.split('.')
  return `${app}.${action}_${model}`
}

// A record (or a new one) to open once the screen has switched to its unit; outside React state, because switching
// units redraws the whole screen.
let openAfterSwitch: { endpoint: string; id: number | 'new' } | null = null

export function MasterScreen<T extends { id: number }>({ config }: { config: MasterConfig<T> }) {
  const { can, company, units, setWorkingUnit } = useSession()
  const [askUnit, setAskUnit] = useState(false)
  const queryClient = useQueryClient()
  const states = useStates()
  const [search, setSearch] = useParamState('q')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<Record<string, any> | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const debounced = useDebounced(search, 300)
  const paginated = config.paginated !== false

  const list = useQuery({
    queryKey: [config.endpoint, 'list', debounced, page, config.filters],
    queryFn: async () => {
      const data = await api<Page<T> | T[]>(`${config.endpoint}${qs({ search: debounced, page: paginated ? page : undefined, ...config.filters })}`, { allUnits: true })
      return Array.isArray(data) ? { count: data.length, next: null, previous: null, results: data } : data
    },
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []
  useEffect(() => {
    const p = openAfterSwitch
    if (!p || p.endpoint !== config.endpoint || !list.data) return
    if (p.id === 'new') {
      openAfterSwitch = null
      open(null)
      return
    }
    const row = list.data.results.find((r) => r.id === p.id)
    if (row) {
      openAfterSwitch = null
      open(row)
      return
    }
    // Not on this page of the list: fetch it on its own (the screen now works in its unit).
    const id = p.id
    void api<T>(`${config.endpoint}${id}/`).then((r) => {
      if (openAfterSwitch?.endpoint === config.endpoint && openAfterSwitch.id === id) {
        openAfterSwitch = null
        open(r)
      }
    }).catch(() => { openAfterSwitch = null })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data, config.endpoint])

  const save = useMutation({
    mutationFn: (form: Record<string, any>) =>
      form.id
        ? api<T>(`${config.endpoint}${form.id}/`, { method: 'PUT', json: form })
        : api<T>(config.endpoint, { method: 'POST', json: form }),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: [config.endpoint] })
      setEditing({ ...(saved as Record<string, any>) })
    },
  })
  const remove = useMutation({
    mutationFn: (id: number) => api(`${config.endpoint}${id}/`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [config.endpoint] })
      setEditing(null)
    },
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F3') {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const canAdd = can(permName(config.perm, 'add'))
  const canChange = can(permName(config.perm, 'change'))
  const canDelete = can(permName(config.perm, 'delete'))

  function open(row: T | null) {
    // With several units ticked, another unit's record is opened in its own unit, so its pickers offer that unit's
    // choices and saving goes there.
    const unit = row ? (row as { _unit?: unknown })._unit : undefined
    if (row && typeof unit === 'number' && unit !== company?.id) {
      openAfterSwitch = { endpoint: config.endpoint, id: row.id }
      setWorkingUnit(unit)
      return
    }
    save.reset()
    remove.reset()
    setEditing(row ? { ...(row as Record<string, any>) } : { ...config.blank })
  }

  function move(step: number) {
    if (!editing?.id) return
    const index = rows.findIndex((r) => r.id === editing.id)
    const next = rows[index + step]
    if (next) open(next)
  }

  const icon = MENU.flatMap((g) => g.items).find((i) => i.code === config.code)?.icon

  return (
    <div>
      <PageHeader title={config.title} code={config.code} icon={icon}>
        <TextInput
          ref={searchRef}
          icon={RiSearchLine}
          className="w-64"
          placeholder="Find (F3)"
          aria-label="Find"
          value={search}
          onChange={(v) => {
            setSearch(v)
            setPage(1)
          }}
        />
        {canAdd && (
          <Button tone="primary" icon={RiAddLine} onClick={() => (units.length > 1 ? setAskUnit(true) : open(null))}>
            Add
          </Button>
        )}
      </PageHeader>
      <ErrorBanner error={list.error} />
      {askUnit && (
        <Modal title="Which unit is this for?" description="You have several units ticked. A new record belongs to one of them." onClose={() => setAskUnit(false)}>
          <div className="space-y-2">
            {units.map((u) => (
              <button key={u.id} type="button"
                onClick={() => {
                  setAskUnit(false)
                  if (u.id === company?.id) open(null)
                  else { openAfterSwitch = { endpoint: config.endpoint, id: 'new' }; setWorkingUnit(u.id) }
                }}
                className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-label-sm text-text-strong-950">{u.name}</span>
                  <span className="block truncate text-paragraph-xs text-text-sub-600">GSTIN {u.gstin || '—'}</span>
                </span>
              </button>
            ))}
          </div>
        </Modal>
      )}
      <div className={cn('grid items-start gap-6', editing && 'xl:grid-cols-[minmax(0,1fr)_480px]')}>
        <Card flush bodyClassName="p-2">
          <Table>
            <thead>
              <tr>
                {config.columns.map((c) => (
                  <Th key={c.label} align={c.align}>
                    {c.label}
                  </Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Tr key={row.id} selected={editing?.id === row.id} onClick={() => open(row)}>
                  {config.columns.map((c, j) => (
                    <Td key={c.label} align={c.align} strong={c.strong ?? j === 0} className="whitespace-nowrap">
                      {j === 0 ? <span className="inline-flex items-center gap-1.5">{c.render(row)}<UnitTag row={row} /></span> : c.render(row)}
                    </Td>
                  ))}
                </Tr>
              ))}
              {!list.isLoading && rows.length === 0 && <EmptyRow colSpan={config.columns.length} icon={icon} />}
            </tbody>
          </Table>
          {paginated && list.data && (
            <Pager page={page} count={list.data.count} hasPrev={Boolean(list.data.previous)} hasNext={Boolean(list.data.next)} onPage={setPage} />
          )}
        </Card>
        {editing && (
          <form
            className="xl:sticky xl:top-20"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate(editing)
            }}
          >
            <Card
              title={editing.id ? 'Edit record' : `New ${config.title.toLowerCase().replace(/s$/, '')}`}
              actions={
                <>
                  {editing.id && (
                    <>
                      <IconButton icon={RiArrowLeftSLine} label="Previous record" onClick={() => move(-1)} />
                      <IconButton icon={RiArrowRightSLine} label="Next record" onClick={() => move(1)} />
                    </>
                  )}
                  <IconButton icon={RiCloseLine} label="Close" onClick={() => setEditing(null)} />
                </>
              }
              bodyClassName="xl:max-h-[calc(100vh-180px)] xl:overflow-y-auto"
            >
              <ErrorBanner error={save.error ?? remove.error} />
              {save.isSuccess && !save.isPending && <Notice tone="success">Saved.</Notice>}
              <fieldset disabled={editing.id ? !canChange : !canAdd} className="m-0 grid min-w-0 grid-cols-1 gap-4 border-0 p-0 sm:grid-cols-2">
                {config.fields.map((f, i) => (
                  <Fragment key={f.name}>
                    {f.section && (
                      <h3 className={cn('col-span-full m-0 text-label-xs uppercase tracking-wide text-text-soft-400', i > 0 && 'mt-3 border-t border-stroke-soft-200 pt-5')}>{f.section}</h3>
                    )}
                    <FieldControl
                      def={f}
                      value={editing[f.name]}
                      record={editing}
                      error={f.type === 'address' ? [fieldError(save.error, 'address1'), fieldError(save.error, 'address2')].filter(Boolean).join(' ') || undefined : fieldError(save.error, f.name)}
                      onChange={(v) => setEditing((prev) => ({ ...prev!, [f.name]: v, ...(f.derive ? f.derive(v, prev!, states.data ?? []) : {}) }))}
                      onRecord={(patch) => setEditing((prev) => ({ ...prev!, ...patch }))}
                    />
                  </Fragment>
                ))}
              </fieldset>
              {config.extra?.(editing, (patch) => setEditing((prev) => ({ ...prev!, ...patch })), save.error)}
              <div className="mt-6 flex flex-wrap gap-3 border-t border-stroke-soft-200 pt-5">
                {(editing.id ? canChange : canAdd) && (
                  <Button tone="primary" type="submit" disabled={save.isPending}>
                    {save.isPending ? 'Saving…' : 'Save'}
                  </Button>
                )}
                <Button onClick={() => setEditing(null)}>Cancel</Button>
                {editing.id && canDelete && (
                  <Button
                    tone="danger"
                    icon={RiDeleteBinLine}
                    className="ml-auto"
                    disabled={remove.isPending}
                    onClick={() => {
                      if (window.confirm('Delete this record? This cannot be undone.')) remove.mutate(editing.id)
                    }}
                  >
                    Delete
                  </Button>
                )}
              </div>
            </Card>
          </form>
        )}
      </div>
    </div>
  )
}

interface ControlProps {
  def: FieldDef
  value: any
  record: Record<string, any>
  error?: string
  onChange: (value: unknown) => void
  onRecord: (patch: Record<string, unknown>) => void
}

export function FieldControl({ def, value, record, error, onChange, onRecord }: ControlProps) {
  const states = useStates()
  const disabled = Boolean(def.readOnlyOnEdit && record.id)
  let control: ReactNode
  switch (def.type ?? 'text') {
    case 'checkbox':
      return (
        <div className="flex flex-col justify-end">
          <Checkbox label={def.label} checked={Boolean(value)} onChange={onChange} disabled={disabled} />
          {error && <span className="text-paragraph-xs text-error-base">{error}</span>}
        </div>
      )
    case 'select':
      control = <Select value={value ?? ''} options={def.options ?? []} onChange={onChange} disabled={disabled} />
      break
    case 'state':
      control = (
        <Select
          value={value ?? ''}
          placeholder="Select state"
          options={(states.data ?? []).map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` }))}
          onChange={(v) => onChange(v ? Number(v) : null)}
          disabled={disabled}
        />
      )
      break
    case 'lookup':
      control = (
        <Lookup endpoint={def.endpoint!} value={value ?? null} display={def.display!} onChange={(id) => onChange(id)} disabled={disabled} aria-label={def.label} />
      )
      break
    case 'address': {
      // One box for the whole address; stored as address1 + address2.
      const text = joinAddress(record.address1, record.address2)
      const tooLong = splitAddress(text).address2.length > ADDRESS_LINE
      return (
        <Field label={def.label} error={error || (tooLong ? `Too long: keep the address within ${ADDRESS_LINE * 2} characters.` : undefined)} wide hint={def.hint}>
          <AddressBox address1={record.address1} address2={record.address2} disabled={disabled} onChange={onRecord} />
        </Field>
      )
    }
    case 'textarea':
      control = <TextArea value={value ?? ''} rows={3} onChange={(v) => onChange(v)} disabled={disabled} />
      break
    case 'number':
      control = <TextInput type="number" step="any" align="right" value={value} onChange={onChange} disabled={disabled} />
      break
    case 'date':
      control = <TextInput type="date" value={value} onChange={(v) => onChange(v || null)} disabled={disabled} />
      break
    default:
      control = <TextInput value={value} onChange={onChange} disabled={disabled} maxLength={def.maxLength} />
  }
  return (
    <Field label={def.label} error={error} wide={def.wide || def.type === 'textarea'} hint={def.hint}>
      {control}
    </Field>
  )
}
