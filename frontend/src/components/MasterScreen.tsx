import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, qs, type Page } from '../api/client'
import type { State } from '../api/types'
import { useSession } from '../auth/session'
import { Lookup } from './Lookup'
import { AddressBox, ADDRESS_LINE, joinAddress, splitAddress } from './AddressBox'
import { RiAddLine, RiArrowLeftLine, RiArrowLeftSLine, RiArrowRightSLine, RiCloseLine, RiDeleteBinLine, RiSearchLine } from '@remixicon/react'
import { MENU } from '../menu'
import { BACK_EVENT } from '../platform/NativeBridge'
import { useIsPhone } from '../platform/screen'
import { CardList, Cards, ListCard, useLoadMore } from './CardList'
import {
  Button, Card, Checkbox, cn, EmptyRow, ErrorBanner, Field, fieldError, IconButton, Notice, PageHeader, Pager, Select, Table, Td, TextArea,
  TextInput, Th, Tr, useDebounced, useParamState,
} from './ui'
import { useScreenActive } from './Tabs'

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
  /** How a record shows as a card on a phone. Without it the first column is the title, the second the line under it. */
  card?: (row: T) => PhoneCard
}

export interface PhoneCard { title: ReactNode; subtitle?: ReactNode; right?: ReactNode; meta?: ReactNode; status?: ReactNode }

const filled = (v: ReactNode) => v !== null && v !== undefined && v !== '' && v !== false

/** A phone card from the table columns: first column, second column, the first right-aligned one, the rest labelled. */
function cardFromColumns<T>(columns: Column<T>[], row: T): PhoneCard {
  const right = columns.slice(2).find((c) => c.align === 'right')
  const rest = columns.slice(2).filter((c) => c !== right).map((c) => [c.label, c.render(row)] as const).filter(([, v]) => filled(v))
  return {
    title: columns[0]?.render(row),
    subtitle: columns[1]?.render(row),
    right: right && filled(right.render(row)) ? <span className="text-paragraph-sm text-text-sub-600">{right.label} <b className="text-text-strong-950">{right.render(row)}</b></span> : undefined,
    meta: rest.length ? rest.map(([label, v], i) => <Fragment key={label}>{i > 0 && ' · '}{label}: {v}</Fragment>) : undefined,
  }
}

export function useStates() {
  return useQuery({ queryKey: ['states'], queryFn: () => api<State[]>('/states/'), staleTime: Infinity })
}

function permName(perm: string, action: string) {
  const [app, model] = perm.split('.')
  return `${app}.${action}_${model}`
}

export function MasterScreen<T extends { id: number }>({ config }: { config: MasterConfig<T> }) {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const states = useStates()
  const [search, setSearch] = useParamState('q')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<Record<string, any> | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const debounced = useDebounced(search, 300)
  const paginated = config.paginated !== false
  const isPhone = useIsPhone()
  // On a phone a paged list loads 30 cards at a time as you scroll; short lists come whole.
  const cards = useLoadMore<T>(config.endpoint, { search: debounced, ...config.filters }, isPhone && paginated)

  const list = useQuery({
    enabled: !(isPhone && paginated),
    queryKey: [config.endpoint, 'list', debounced, page, config.filters],
    queryFn: async () => {
      const data = await api<Page<T> | T[]>(`${config.endpoint}${qs({ search: debounced, page: paginated ? page : undefined, ...config.filters })}`)
      return Array.isArray(data) ? { count: data.length, next: null, previous: null, results: data } : data
    },
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.results ?? []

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

  // On a phone the form fills the screen, so the phone's Back closes it (as it closes the slide-in menu).
  const formOpen = isPhone && editing !== null
  useEffect(() => {
    if (!formOpen) return
    const onBack = (e: Event) => { e.preventDefault(); setEditing(null) }
    window.addEventListener(BACK_EVENT, onBack)
    return () => window.removeEventListener(BACK_EVENT, onBack)
  }, [formOpen])

  const screenActive = useScreenActive()
  const screenActiveRef = useRef(screenActive)
  screenActiveRef.current = screenActive
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F3' && screenActiveRef.current) {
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
    save.reset()
    remove.reset()
    setEditing(row ? { ...(row as Record<string, any>) } : { ...config.blank })
    if (isPhone) window.scrollTo(0, 0)
  }

  function move(step: number) {
    if (!editing?.id) return
    const index = rows.findIndex((r) => r.id === editing.id)
    const next = rows[index + step]
    if (next) open(next)
  }

  const icon = MENU.flatMap((g) => g.items).find((i) => i.code === config.code)?.icon
  const cardOf = (r: T) => {
    const c = config.card ? config.card(r) : cardFromColumns(config.columns, r)
    return <ListCard title={c.title} subtitle={c.subtitle} right={c.right} meta={c.meta} status={c.status} />
  }

  const formCard = editing && (
          <form
            className="xl:sticky xl:top-8"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate(editing)
            }}
          >
            <Card
              title={editing.id ? (isPhone ? 'Edit' : 'Edit record') : `New ${config.title.toLowerCase().replace(/s$/, '')}`}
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
              <div className={cn('mt-6 flex flex-wrap gap-3 border-t border-stroke-soft-200 pt-5',
                isPhone && 'sticky bottom-0 z-10 -mx-5 rounded-b-2xl bg-bg-white-0 px-5 pb-4')}>
                {(editing.id ? canChange : canAdd) && (
                  <Button tone="primary" type="submit" disabled={save.isPending}>
                    {save.isPending ? 'Saving…' : 'Save'}
                  </Button>
                )}
                <Button onClick={() => setEditing(null)}>{isPhone ? 'Back' : 'Cancel'}</Button>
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
  )

  // Phone, a record open: only its form, with a way back to the list.
  if (isPhone && editing) {
    return (
      <div>
        <button type="button" onClick={() => setEditing(null)}
          className="mb-3 flex min-h-11 items-center gap-1.5 text-label-md text-text-sub-600 active:text-primary-base">
          <RiArrowLeftLine className="size-5" aria-hidden /> {config.title}
        </button>
        {formCard}
      </div>
    )
  }

  // Phone, the list: one card per record.
  if (isPhone) {
    return (
      <div>
        <PageHeader title={config.title} code={config.code} icon={icon}>
          {canAdd && <Button tone="primary" icon={RiAddLine} onClick={() => open(null)}>Add</Button>}
        </PageHeader>
        <TextInput icon={RiSearchLine} className="mb-3 w-full" placeholder="Find" aria-label="Find" value={search}
          onChange={(v) => { setSearch(v); setPage(1) }} />
        <ErrorBanner error={list.error} />
        {paginated ? (
          <CardList list={cards} getKey={(r) => r.id} onOpen={open} render={cardOf} noun="records" />
        ) : (
          <Cards items={rows} getKey={(r) => r.id} onOpen={open} render={cardOf} empty={list.isLoading ? 'Loading…' : 'Nothing found.'} />
        )}
      </div>
    )
  }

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
          <Button tone="primary" icon={RiAddLine} onClick={() => open(null)}>
            Add
          </Button>
        )}
      </PageHeader>
      <ErrorBanner error={list.error} />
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
                      {c.render(row)}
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
        {formCard}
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

/** The right phone keyboard for a text field, from its name: digits for a PIN code, the dial pad for a phone number. */
function phoneKeyboard(name: string): { inputMode?: 'numeric' | 'tel' | 'email'; type?: string; autoComplete?: string } {
  if (/pincode|pin_code/.test(name)) return { inputMode: 'numeric', autoComplete: 'postal-code' }
  if (/phone|mobile/.test(name)) return { type: 'tel', inputMode: 'tel', autoComplete: 'tel' }
  if (/email/.test(name)) return { type: 'email', inputMode: 'email', autoComplete: 'email' }
  return {}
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
      control = <TextInput value={value} onChange={onChange} disabled={disabled} maxLength={def.maxLength} {...phoneKeyboard(def.name)} />
  }
  return (
    <Field label={def.label} error={error} wide={def.wide || def.type === 'textarea'} hint={def.hint}>
      {control}
    </Field>
  )
}
