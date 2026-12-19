import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, qs, type Page } from '../api/client'
import type { State } from '../api/types'
import { useSession } from '../auth/session'
import { Lookup } from './Lookup'
import { UnitTag } from './UnitTag'
import { AddressBox, ADDRESS_LINE, joinAddress, splitAddress } from './AddressBox'
import { RiAddLine, RiArrowLeftLine, RiArrowLeftSLine, RiArrowRightSLine, RiCloseLine, RiDeleteBinLine, RiSearchLine } from '@remixicon/react'
import { MENU } from '../menu'
import { BACK_EVENT } from '../platform/NativeBridge'
import { useIsPhone } from '../platform/screen'
import { CardList, Cards, ListCard, useLoadMore } from './CardList'
import { DataGrid, useGrid, type GridAction, type GridColumn, type GridFilter } from './DataGrid'
import {
  Button, Card, Checkbox, cn, ErrorBanner, Field, fieldError, IconButton, Modal, Notice, PageHeader, Select, TextArea, TextInput,
  useDebounced,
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
  /** The column's key: the same key in the view's grid_fields on the server (it filters and sorts by it). */
  key: string
  label: string
  render: (row: T) => ReactNode
  align?: 'right'
  strong?: boolean
  /** How the column's filter box works; leave out (or false) for none. */
  filter?: GridFilter | false
  /** Plain value for downloads when `render` gives more than text (a badge, a placeholder). */
  text?: (row: T) => string | number | null | undefined
  /** Starting width in px. */
  width?: number
  /** false: hidden until the user picks it (Columns). */
  on?: boolean
}

/** Yes / No options for a boolean column's filter. */
export const YES_NO: GridFilter = { options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] }

function gridColumns<T>(columns: Column<T>[]): GridColumn<T>[] {
  return columns.map((c, j) => {
    const strong = c.strong ?? j === 0
    const plain = (row: T) => {
      const v = c.render(row)
      return typeof v === 'string' || typeof v === 'number' ? v : ''
    }
    return {
      key: c.key, label: c.label, width: c.width, on: c.on, fixed: j === 0 || undefined, align: c.align,
      filter: c.filter ?? false, sortable: c.filter ? undefined : false,
      text: c.text ?? plain,
      cell: (row: T) => j === 0
        ? <span className={cn('inline-flex items-center gap-1.5', strong && 'font-medium')}>{c.render(row)}<UnitTag row={row} /></span>
        : strong ? <span className="font-medium">{c.render(row)}</span> : c.render(row),
    }
  })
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
  /** Content above the fields, e.g. a warning or a finder that fills them. */
  notice?: (form: Record<string, any>, set: (patch: Record<string, unknown>) => void) => ReactNode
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

// A record (or a new one) to open once the screen has switched to its unit; outside React state, because switching
// units redraws the whole screen.
let openAfterSwitch: { endpoint: string; id: number | 'new' } | null = null

export function MasterScreen<T extends { id: number }>({ config }: { config: MasterConfig<T> }) {
  const { can, company, units, setWorkingUnit } = useSession()
  const [askUnit, setAskUnit] = useState(false)
  const queryClient = useQueryClient()
  const states = useStates()
  // The grid's search box is the Find box: it searches when Enter is pressed, like the filters on every list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const columns = useMemo(() => gridColumns(config.columns), [config])
  const grid = useGrid(columns, {})
  const { page, size } = grid
  const [editing, setEditing] = useState<Record<string, any> | null>(null)
  const paginated = config.paginated !== false
  const isPhone = useIsPhone()
  // Phones have no grid: a Find box, and a paged list loads 30 cards at a time as you scroll; short lists come whole.
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const cards = useLoadMore<T>(config.endpoint, { search: debounced, ...config.filters }, isPhone && paginated)
  const whole = useQuery({
    enabled: isPhone && !paginated,
    queryKey: [config.endpoint, 'phone', debounced, config.filters],
    queryFn: async () => {
      const data = await api<Page<T> | T[]>(`${config.endpoint}${qs({ search: debounced, ...config.filters })}`)
      return Array.isArray(data) ? data : data.results
    },
    placeholderData: keepPreviousData,
  })

  const fetchPage = async (p: number, n: number): Promise<Page<T>> => {
    const data = await api<Page<T> | T[]>(`${config.endpoint}${qs({ ...grid.params, page: paginated ? p : undefined, page_size: paginated ? n : undefined, ...config.filters })}`, { allUnits: true })
    // A list the server sends whole is paged here, so the grid's footer works the same.
    return Array.isArray(data) ? { count: data.length, next: null, previous: null, results: data.slice((p - 1) * n, p * n) } : data
  }
  const list = useQuery({
    enabled: !isPhone,
    queryKey: [config.endpoint, 'list', grid.params, page, size, config.filters],
    queryFn: () => fetchPage(page, size),
    placeholderData: keepPreviousData,
  })
  const rows = (isPhone ? (paginated ? cards.items : whole.data) : list.data?.results) ?? []
  useEffect(() => {
    const p = openAfterSwitch
    if (!p || p.endpoint !== config.endpoint) return
    if (p.id === 'new') {
      openAfterSwitch = null
      open(null)
      return
    }
    if (!list.data) return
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

  // On a phone the form fills the screen, so the phone's Back closes it (as it closes the slide-in menu).
  const formOpen = isPhone && editing !== null
  useEffect(() => {
    if (!formOpen) return
    const onBack = (e: Event) => { e.preventDefault(); setEditing(null) }
    window.addEventListener(BACK_EVENT, onBack)
    return () => window.removeEventListener(BACK_EVENT, onBack)
  }, [formOpen])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // F3 opens the grid's search box, as Find did in the old program (the grid's own key for it is /).
      if (e.key === 'F3') {
        e.preventDefault()
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' }))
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
    if (isPhone) window.scrollTo(0, 0)
  }

  function move(step: number) {
    if (!editing?.id) return
    const index = rows.findIndex((r) => r.id === editing.id)
    const next = rows[index + step]
    if (next) open(next)
  }

  const actions: GridAction[] = canAdd
    ? [{ label: 'Add', icon: RiAddLine, primary: true, hotkey: 'n', onClick: () => (units.length > 1 ? setAskUnit(true) : open(null)) }]
    : []

  const icon = MENU.flatMap((g) => g.items).find((i) => i.code === config.code)?.icon
  const cardOf = (r: T) => {
    const c = config.card ? config.card(r) : cardFromColumns(config.columns, r)
    return <ListCard title={c.title} subtitle={c.subtitle} right={c.right} meta={c.meta} status={c.status} />
  }

  const formCard = editing && (
          <form
            className="xl:sticky xl:top-20"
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
              {config.notice && <div className="mb-4 flex flex-col gap-3 empty:hidden">{config.notice(editing, (patch) => setEditing((prev) => ({ ...prev!, ...patch })))}</div>}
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

  const unitQuestion = askUnit && (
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
          {canAdd && <Button tone="primary" icon={RiAddLine} onClick={() => (units.length > 1 ? setAskUnit(true) : open(null))}>Add</Button>}
        </PageHeader>
        {unitQuestion}
        <TextInput icon={RiSearchLine} className="mb-3 w-full" placeholder="Find" aria-label="Find" value={search} onChange={setSearch} />
        {paginated ? (
          <CardList list={cards} getKey={(r) => r.id} onOpen={open} render={cardOf} noun="records" />
        ) : (
          <>
            <ErrorBanner error={whole.error} />
            <Cards items={rows} getKey={(r) => r.id} onOpen={open} render={cardOf} empty={whole.isLoading ? 'Loading…' : 'Nothing found.'} />
          </>
        )}
      </div>
    )
  }

  return (
    <div>
      <PageHeader title={config.title} code={config.code} icon={icon} />
      {unitQuestion}
      <div className={cn('grid items-start gap-6', editing && 'xl:grid-cols-[minmax(0,1fr)_480px]')}>
        <DataGrid listKey={`master-${config.code}`} title={config.title} grid={grid} fetchPage={fetchPage} data={list.data}
          loading={list.isFetching} error={list.error} rowKey={(r) => r.id} onOpen={open} actions={actions} noun="records"
          onRefresh={() => void list.refetch()} />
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
