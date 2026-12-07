import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { api, qs, type Page } from '../api/client'
import { RiArrowDownSLine, RiCheckLine, RiCloseCircleLine, RiSearchLine } from '@remixicon/react'
import * as Input from '../alignui/input'
import { cn, useDebounced, useField } from './ui'

interface LookupProps<T extends { id: number }> {
  /** API list endpoint, e.g. "/masters/items/" */
  endpoint: string
  value: number | null
  onChange: (id: number | null, record: T | null) => void
  display: (record: T) => string
  params?: Record<string, string | number | undefined>
  placeholder?: string
  disabled?: boolean
  autoFocus?: boolean
  'aria-label'?: string
  id?: string
  size?: 'medium' | 'small' | 'xsmall'
  hasError?: boolean
}

/** Type-ahead picker over a searchable list endpoint (code or name). */
export function Lookup<T extends { id: number }>(props: LookupProps<T>) {
  const { endpoint, value, onChange, display, params, placeholder, disabled, autoFocus, size = 'small' } = props
  const field = useField()
  const id = props.id ?? field.id
  const hasError = props.hasError ?? field.hasError
  const listId = useId()
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const search = useDebounced(text, 250)
  const wrapper = useRef<HTMLDivElement>(null)

  const selected = useQuery({
    queryKey: [endpoint, 'one', value],
    queryFn: () => api<T>(`${endpoint}${value}/`),
    enabled: value != null,
    staleTime: 60_000,
  })
  const options = useQuery({
    queryKey: [endpoint, 'search', search, params],
    queryFn: () => api<Page<T>>(`${endpoint}${qs({ search, page_size: 20, ...params })}`),
    enabled: open,
    staleTime: 30_000,
  })

  useEffect(() => {
    if (!open) setText(selected.data && value != null ? display(selected.data) : '')
  }, [selected.data, value, open, display])

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (wrapper.current && !wrapper.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const rows = options.data?.results ?? []

  function choose(record: T | null) {
    onChange(record?.id ?? null, record)
    setOpen(false)
    setText(record ? display(record) : '')
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive((a) => Math.min(a + 1, rows.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter' && open && rows[active]) {
      e.preventDefault()
      choose(rows[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div className="relative min-w-0" ref={wrapper}>
      <Input.Root size={size} hasError={hasError}>
        <Input.Wrapper>
          <Input.Icon as={open ? RiSearchLine : RiArrowDownSLine} />
          <Input.Input
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-label={props['aria-label']}
            autoFocus={autoFocus}
            disabled={disabled}
            placeholder={placeholder ?? 'Type to search'}
            value={text}
            onFocus={() => {
              setOpen(true)
              setText('')
            }}
            onChange={(e) => {
              setText(e.target.value)
              setOpen(true)
              setActive(0)
            }}
            onKeyDown={onKey}
          />
        </Input.Wrapper>
      </Input.Root>
      {open && (
        <ul
          className="absolute left-0 top-full z-50 m-0 mt-2 max-h-72 w-full min-w-[300px] list-none overflow-y-auto rounded-2xl bg-bg-white-0 p-2 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200"
          id={listId}
          role="listbox"
        >
          {options.isLoading && <li className="px-2 py-2 text-paragraph-sm text-text-sub-600">Searching…</li>}
          {!options.isLoading && rows.length === 0 && <li className="px-2 py-2 text-paragraph-sm text-text-sub-600">No matches</li>}
          {rows.map((r, i) => (
            <li
              key={r.id}
              role="option"
              aria-selected={i === active}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-paragraph-sm text-text-strong-950',
                i === active && 'bg-bg-weak-50',
              )}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                choose(r)
              }}
            >
              <span className="min-w-0 flex-1 truncate">{display(r)}</span>
              {r.id === value && <RiCheckLine className="size-4 shrink-0 text-primary-base" />}
            </li>
          ))}
          {value != null && (
            <li
              className="mt-1 flex cursor-pointer items-center gap-2 rounded-lg border-t border-stroke-soft-200 px-2 py-1.5 text-paragraph-sm text-text-sub-600 hover:bg-bg-weak-50"
              onMouseDown={(e) => {
                e.preventDefault()
                choose(null)
              }}
            >
              <RiCloseCircleLine className="size-4" />
              Clear selection
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
