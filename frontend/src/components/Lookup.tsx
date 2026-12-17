import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { api, qs, type Page } from '../api/client'
import { RiArrowDownSLine, RiCheckLine, RiCloseCircleLine, RiSearchLine } from '@remixicon/react'
import * as Input from '../alignui/input'
import { SlideText } from './SlideText'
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
  /** Choices from this ticked unit instead of the working unit (a dialog acting on another unit's row). */
  unit?: number
  /** Choices from this unit, ticked or not (a voucher line paying for another unit). */
  forUnit?: number
}

/** Type-ahead picker over a searchable list endpoint (code or name). */
export function Lookup<T extends { id: number }>(props: LookupProps<T>) {
  const { endpoint, value, onChange, display, params, placeholder, disabled, autoFocus, size = 'small' } = props
  const scope = props.forUnit ? { forUnit: props.forUnit } : props.unit ? { unit: props.unit } : { oneUnit: true }
  const field = useField()
  const id = props.id ?? field.id
  const hasError = props.hasError ?? field.hasError
  const listId = useId()
  const [text, setTextState] = useState('')
  const typed = useRef('')
  const setText = (v: string) => { typed.current = v; setTextState(v) }
  const [missed, setMissed] = useState<{ text: string; matches: number } | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const search = useDebounced(text, 250)
  const wrapper = useRef<HTMLDivElement>(null)

  const selected = useQuery({
    queryKey: [endpoint, 'one', value, props.forUnit ?? props.unit ?? 'working'],
    queryFn: () => api<T>(`${endpoint}${value}/`, scope),
    enabled: value != null,
    staleTime: 60_000,
  })
  // 20 rows a page; scrolling near the bottom of the list fetches the next page, so long lists are all reachable.
  const options = useInfiniteQuery({
    queryKey: [endpoint, 'search', search, params, props.forUnit ?? props.unit ?? 'working'],
    queryFn: ({ pageParam }) => api<Page<T>>(`${endpoint}${qs({ search, page_size: 20, page: pageParam > 1 ? pageParam : undefined, ...params })}`, scope),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (last.next ? all.length + 1 : undefined),
    enabled: open,
    staleTime: 30_000,
  })
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!open) setText(selected.data && value != null ? display(selected.data) : '')
  }, [selected.data, value, open, display])

  // Closing on click-away is done by the input's onBlur, which first keeps a typed match (commitTyped).

  const rows = options.data?.pages.flatMap((p) => p.results) ?? []
  const total = options.data?.pages[0]?.count ?? 0

  function loadMoreIfNear(el: HTMLElement) {
    if (options.hasNextPage && !options.isFetchingNextPage && el.scrollTop + el.clientHeight > el.scrollHeight - 80) void options.fetchNextPage()
  }

  // Keep the row picked with the arrow keys in view, and fetch more when it nears the end.
  useEffect(() => {
    if (!open) return
    listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: 'nearest' })
    if (active >= rows.length - 3 && options.hasNextPage && !options.isFetchingNextPage) void options.fetchNextPage()
  }, [active, open]) // eslint-disable-line react-hooks/exhaustive-deps

  function choose(record: T | null) {
    setMissed(null)
    onChange(record?.id ?? null, record)
    setOpen(false)
    setText(record ? display(record) : '')
  }

  /** Leaving the box with typed text but no pick: take the item if the text names it (code or full name) or only
   *  one item matches; otherwise say it was not found instead of silently clearing the box. */
  async function commitTyped() {
    const t = typed.current.trim()
    if (!t || (value != null && selected.data && display(selected.data) === t)) return
    let list = rows
    if (search !== typed.current) {
      try { list = (await api<Page<T>>(`${endpoint}${qs({ search: t, page_size: 20, ...params })}`, scope)).results } catch { list = [] }
    }
    const low = t.toLowerCase()
    const exact = list.find((r) => String((r as { code?: unknown }).code ?? '').toLowerCase() === low || display(r).toLowerCase() === low)
    const pick = exact ?? (list.length === 1 ? list[0] : null)
    if (pick) choose(pick)
    else setMissed({ text: t, matches: list.length })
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
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && text === '' && value != null && !disabled) {
      // Keyboard way to empty the box: Backspace on an empty search clears the current pick.
      e.preventDefault()
      choose(null)
    }
  }

  return (
    <div className="relative min-w-0" ref={wrapper}>
      <Input.Root size={size} hasError={hasError || missed != null}>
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
            placeholder={missed == null ? (placeholder ?? 'Type to search')
              : missed.matches ? `"${missed.text}": ${missed.matches}${missed.matches >= 20 ? '+' : ''} matches. Pick one from the list` : `"${missed.text}" not found. Pick from the list`}
            title={missed != null ? 'Type part of the code or name, then pick a row from the list (or press Enter).' : undefined}
            value={text}
            onFocus={() => {
              setOpen(true)
              setText('')
              setMissed(null)
            }}
            onBlur={() => {
              void commitTyped()
              setOpen(false)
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
          ref={listRef}
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
          onScroll={(e) => loadMoreIfNear(e.currentTarget)}
        >
          {options.isLoading && <li className="px-2 py-2 text-paragraph-sm text-text-sub-600">Searching…</li>}
          {!options.isLoading && rows.length === 0 && <li className="px-2 py-2 text-paragraph-sm text-text-sub-600">No matches</li>}
          {rows.map((r, i) => (
            <li
              key={r.id}
              data-row={i}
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
              <SlideText className="flex-1">{display(r)}</SlideText>
              {r.id === value && <RiCheckLine className="size-4 shrink-0 text-primary-base" />}
            </li>
          ))}
          {options.isFetchingNextPage && <li className="px-2 py-1.5 text-paragraph-sm text-text-sub-600">Loading more…</li>}
          {!options.isLoading && total > rows.length && !options.isFetchingNextPage && (
            <li className="px-2 py-1 text-paragraph-xs text-text-soft-400">Showing {rows.length} of {total}. Scroll for more, or type to narrow.</li>
          )}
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
              <span className="ml-auto text-paragraph-xs text-text-soft-400">Backspace</span>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
