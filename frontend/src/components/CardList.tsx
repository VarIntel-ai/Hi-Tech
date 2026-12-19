/**
 * The phone version of a list screen: one card per row instead of a wide table, loading
 * 30 rows at a time. More rows load by themselves as you scroll near the end; a
 * "Show more" button does the same for anyone who prefers to tap.
 *
 * Usage on a list screen (tables stay on tablets and computers):
 *
 *   const isPhone = useIsPhone()
 *   const bills = useLoadMore<Invoice>('/sales/invoices/', { search, status }, isPhone)
 *   if (isPhone) return (
 *     <CardList list={bills} noun="bills" getKey={(b) => b.id} onOpen={(b) => navigate(`/sales/invoices/${b.id}`)}
 *       render={(b) => <ListCard title={b.number} right={rupees(b.total)} subtitle={b.customer_name} status={<StatusBadge status={b.status} />} meta={b.date} />} />
 *   )
 */
import { RiArrowDownSLine, RiCheckLine, RiInboxLine } from '@remixicon/react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useRef, type ReactNode } from 'react'
import { api, qs, type Page } from '../api/client'
import { Button, ErrorBanner, Loading, cn } from './ui'

/** Rows per load. Small enough for a cheap phone on mobile data, big enough to fill a few screens. */
export const LOAD_SIZE = 30

type Params = Record<string, string | number | boolean | null | undefined>

export interface LoadMoreList<T> {
  items: T[]
  /** How many rows match on the server, also those not loaded yet. */
  count: number
  hasMore: boolean
  loadMore: () => void
  loading: boolean
  loadingMore: boolean
  refreshing: boolean
  error: unknown
  refresh: () => Promise<unknown>
}

/**
 * Loads a paged API list 30 rows at a time. `path` is the list's API address ("/sales/invoices/");
 * `params` are its filters (a change starts again from the first 30). `enabled` lets a screen
 * load only on phones while tablets and computers keep their table.
 */
export function useLoadMore<T>(path: string, params: Params = {}, enabled = true): LoadMoreList<T> {
  const query = useInfiniteQuery({
    queryKey: [path, 'load-more', params],
    queryFn: ({ pageParam, signal }) => api<Page<T>>(`${path}${qs({ ...params, page: pageParam, page_size: LOAD_SIZE })}`, { signal }),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (last.next ? all.length + 1 : undefined),
    enabled,
  })
  const pages = query.data?.pages ?? []
  return {
    items: pages.flatMap((p) => p.results),
    count: pages[0]?.count ?? 0,
    hasMore: Boolean(query.hasNextPage),
    loadMore: () => { if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage() },
    loading: query.isPending && enabled,
    loadingMore: query.isFetchingNextPage,
    refreshing: query.isRefetching && !query.isFetchingNextPage,
    error: query.error,
    refresh: () => query.refetch(),
  }
}

interface CardListProps<T> {
  list: LoadMoreList<T>
  render: (item: T) => ReactNode
  getKey: (item: T) => string | number
  /** Tapping a card opens the row (usually its detail screen). */
  onOpen?: (item: T) => void
  /** Plural word for the count line: "bills", "gate entries". */
  noun?: string
  empty?: ReactNode
  className?: string
}

export function CardList<T>({ list, render, getKey, onOpen, noun = 'records', empty = 'Nothing found.', className }: CardListProps<T>) {
  const sentinel = useRef<HTMLDivElement>(null)
  const { hasMore, loadMore } = list

  // Load the next 30 when the end of the list comes within about one screen.
  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasMore) return
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) loadMore() }, { rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, loadMore])

  if (list.loading) return <Loading />
  if (list.error && !list.items.length) return <ErrorBanner error={list.error} />

  if (!list.items.length) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-12 text-center text-paragraph-sm text-text-sub-600">
        <RiInboxLine className="size-8 text-text-disabled-300" />
        {empty}
      </div>
    )
  }

  return (
    <div className={cn('card-list', className)}>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {list.items.map((item) => (
          <li key={getKey(item)}>
            {onOpen ? (
              <button type="button" className="list-card is-button" onClick={() => onOpen(item)}>{render(item)}</button>
            ) : (
              <div className="list-card">{render(item)}</div>
            )}
          </li>
        ))}
      </ul>
      <div ref={sentinel} className="flex flex-col items-center gap-2 py-4 text-paragraph-sm text-text-sub-600">
        <span>Showing {list.items.length} of {list.count} {noun}</span>
        {hasMore && (
          <Button icon={RiArrowDownSLine} onClick={loadMore} disabled={list.loadingMore}>
            {list.loadingMore ? 'Loading…' : 'Show more'}
          </Button>
        )}
        {list.error ? <ErrorBanner error={list.error} /> : null}
      </div>
    </div>
  )
}

/**
 * The usual inside of a card: what the row is (title, with the amount or status on the right),
 * who it is for, and one quiet line of dates or numbers.
 */
export function ListCard({ title, right, subtitle, status, meta }: { title: ReactNode; right?: ReactNode; subtitle?: ReactNode; status?: ReactNode; meta?: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-1 text-left">
      <span className="flex items-baseline justify-between gap-3">
        <span className="truncate text-label-md text-text-strong-950">{title}</span>
        {right != null && <span className="shrink-0 text-label-md tabular-nums text-text-strong-950">{right}</span>}
      </span>
      {subtitle != null && <span className="truncate text-paragraph-sm text-text-sub-600">{subtitle}</span>}
      {(status != null || meta != null) && (
        <span className="flex items-center justify-between gap-3">
          <span className="truncate text-paragraph-sm text-text-sub-600">{meta}</span>
          {status != null && <span className="shrink-0 whitespace-nowrap">{status}</span>}
        </span>
      )}
    </span>
  )
}

/**
 * Cards for a short list that comes whole from the server (a report, the lines of one document):
 * no loading more. Tapping a card calls onOpen; with `picked`, a card shows a tick and tapping ticks it.
 */
export function Cards<T>({ items, render, getKey, onOpen, picked, marked, empty = 'Nothing here.', className }: {
  items: T[]; render: (item: T) => ReactNode; getKey: (item: T) => string | number; onOpen?: (item: T) => void
  picked?: (item: T) => boolean
  /** Shows a card as chosen (blue edge) without a tick, e.g. a line that has a quantity. */
  marked?: (item: T) => boolean
  empty?: ReactNode; className?: string
}) {
  if (!items.length) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-paragraph-sm text-text-sub-600">
        <RiInboxLine className="size-8 text-text-disabled-300" />
        {empty}
      </div>
    )
  }
  return (
    <ul className={cn('m-0 flex list-none flex-col gap-2 p-0', className)}>
      {items.map((item) => {
        const on = picked ? picked(item) : marked?.(item)
        const inside = picked ? (
          <span className="flex items-start gap-3">
            <span className="pick-tick mt-0.5" aria-hidden><RiCheckLine className="size-4" /></span>
            <span className="min-w-0 flex-1">{render(item)}</span>
          </span>
        ) : render(item)
        return (
          <li key={getKey(item)}>
            {onOpen ? (
              <button type="button" aria-pressed={picked ? Boolean(on) : undefined}
                className={cn('list-card is-button', on && 'is-picked')} onClick={() => onOpen(item)}>{inside}</button>
            ) : <div className="list-card">{inside}</div>}
          </li>
        )
      })}
    </ul>
  )
}

/** Label and value side by side, for the figures inside a card ("Packed 1,200"). */
export function CardFigures({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <span className="mt-1 grid grid-cols-3 gap-2">
      {items.map(([label, value], i) => (
        <span key={i} className="flex min-w-0 flex-col">
          <span className="truncate text-paragraph-sm text-text-sub-600">{label}</span>
          <span className="truncate text-label-md tabular-nums text-text-strong-950">{value}</span>
        </span>
      ))}
    </span>
  )
}
