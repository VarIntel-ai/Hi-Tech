/** Excel-style list grid with one tidy toolbar, in the manner of the best list screens:
 *
 *   ┌ toolbar: [🔍] [Filters 2] Period 01-04-2025 – 15-12-2026      [View ▾] [⤓] [⟳] [Photo tray] [+ New] ┐
 *   │ filter line (FilterLine): period, status, then a chip per filter in use · + Add filter · Search       │
 *   ├ coloured headings: click to sort ▴▾, drag an edge to resize, double-click to fit; a dot marks a filter ┤
 *   │ rows: click (or ↑↓ Enter) to open                                                                     │
 *   └ footer: 1–50 of 3,697 entries · ? shortcuts                         Rows 50 ▾   « ‹ Page 1 of 74 › »  ┘
 *
 * Filtering and sorting run on the server (apps/core/grid.py), so they cover every record, not only the page shown.
 * Filters typed in boxes wait for Search (or Enter); a dropdown filter and a heading click apply at once. Everything
 * searched is kept in the page address, so a refresh or a shared link shows the same list. Columns shown, their
 * order and widths, and the zoom are kept per list in this browser.
 */
import {
  RiCheckLine, RiCloseLine, RiDownload2Line, RiEqualizerLine, RiFilter3Line, RiLinkM, RiMailLine, RiRefreshLine, RiSearchLine,
  RiShare2Line, RiWhatsappLine,
  type RemixiconComponentType,
} from '@remixicon/react'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as Dropdown from '../alignui/dropdown'
import { cn } from '../alignui/utils/cn'
import type { Page } from '../api/client'
import { ColumnsMenu, useColumns, type ColumnDef } from './ColumnsMenu'
import { FilterLine } from './FilterLine'
import { ErrorBanner, Loading, Modal, useFilters, usePage } from './ui'

export type GridFilter = 'text' | 'number' | 'date' | { options: { value: string; label: string }[] }

export type GridColumn<T> = {
  key: string
  label: string
  /** Starting width in px; the user can drag it. */
  width?: number
  align?: 'left' | 'right'
  /** How the column's filter box works; false for none. The server must know the column (grid_columns). */
  filter?: GridFilter | false
  /** Click the heading to sort; on when the column has a filter. */
  sortable?: boolean
  /** Shown until the user changes it (Columns button). */
  on?: boolean
  /** Always shown, first. */
  fixed?: boolean
  cell: (row: T) => ReactNode
  /** The value written to a downloaded file; when left out, a plain text or number cell is used as it is. */
  text?: (row: T) => string | number | null | undefined
}

export type GridAction = {
  label: string
  icon?: RemixiconComponentType
  onClick: () => void
  primary?: boolean
  disabled?: boolean
  /** Alt + this letter runs it (shown in the shortcut list). */
  hotkey?: string
}

/* ------------------------------------------------------------------ state: filters, sort, page in the address */

/** The grid's filters, sort and page. `extra` are the screen's own filters (dates, status) kept with them. */
export function useGrid<T, E extends Record<string, string>>(columns: GridColumn<T>[], extra: E, defaultSort = '') {
  const keys: Record<string, string> = { q: '', sort: defaultSort }
  for (const c of columns) {
    if (!c.filter) continue
    if (c.filter === 'date') { keys[`f_${c.key}_from`] = ''; keys[`f_${c.key}_to`] = '' } else keys[`f_${c.key}`] = ''
  }
  const f = useFilters({ ...keys, ...extra } as Record<string, string> & E)
  const paging = usePage()
  /** What to send to the list API (non-empty only). */
  const params = useMemo(() => {
    const p: Record<string, string> = {}
    for (const [k, v] of Object.entries(f.applied)) if (v) p[k === 'q' ? 'search' : k] = v
    return p
  }, [f.applied])
  return { f, ...paging, params, columns }
}

/* ------------------------------------------------------------------ density and widths, kept per list */

const DENSITY = {
  compact: { label: 'Compact', text: 'text-[11px]', py: 'py-1', px: 'px-2' },
  normal: { label: 'Normal', text: 'text-paragraph-xs', py: 'py-2', px: 'px-3' },
  roomy: { label: 'Roomy', text: 'text-paragraph-sm', py: 'py-3', px: 'px-3.5' },
} as const
type Density = keyof typeof DENSITY

function useStored<V>(key: string, initial: V): [V, (v: V) => void] {
  const [value, setValue] = useState<V>(() => {
    try { const s = localStorage.getItem(key); return s ? (JSON.parse(s) as V) : initial } catch { return initial }
  })
  return [value, (v: V) => { setValue(v); localStorage.setItem(key, JSON.stringify(v)) }]
}

const iconBtn = 'flex size-8 shrink-0 items-center justify-center rounded-lg text-text-sub-600 transition hover:bg-bg-weak-50 hover:text-text-strong-950 disabled:opacity-40'

/* ------------------------------------------------------------------ the grid */

type Grid<T> = ReturnType<typeof useGrid<T, Record<string, string>>>

export function DataGrid<T>({ listKey, title, grid, data, loading, error, rowKey, onOpen, actions = [], toolbar, summary, noun = 'records', empty, onRefresh, fetchPage }: {
  listKey: string
  /** Names the downloaded file and the shared link ("Gate inward register"). */
  title?: string
  grid: Grid<T>
  data?: Page<T>
  loading?: boolean
  error?: unknown
  rowKey: (row: T) => string | number
  onOpen?: (row: T) => void
  /** The screen's buttons, at the right of the toolbar; the primary one last. */
  actions?: GridAction[]
  /** The screen's own filters (period, status), shown when Filters is open. */
  toolbar?: ReactNode
  /** One line saying what those filters are, seen while Filters is folded. */
  summary?: ReactNode
  noun?: string
  empty?: ReactNode
  onRefresh?: () => void
  /** Loads one page of the list as filtered now, for "Download all". */
  fetchPage?: (page: number, size: number) => Promise<Page<T>>
}) {
  const { f, page, size, setPage, setSize, columns: all } = grid
  const columns = useColumns(listKey, all.map((c): ColumnDef => ({ key: c.key, label: c.label, on: c.on, fixed: c.fixed })))
  const shown = columns.visible.map((k) => all.find((c) => c.key === k)!).filter(Boolean)
  const [widths, setWidths] = useStored<Record<string, number>>(`grid:${listKey}:widths`, {})
  const [density, setDensity] = useStored<Density>(`grid:${listKey}:density`, 'normal')
  // Filters are folded away until asked for (the Filters button, Ctrl/⌘ G); the choice is kept.
  const [showFilters, setShowFilters] = useStored<boolean>(`grid:${listKey}:filters-open`, false)
  const [pickSignal, setPickSignal] = useState(0)
  const [searchOpen, setSearchOpen] = useState(Boolean(f.applied.q))
  const [focus, setFocus] = useState(-1)
  const [help, setHelp] = useState(false)
  const [live, setLive] = useState<{ key: string; width: number } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // The table window runs from where it starts down to just above the bottom of the screen, and follows the screen
  // size and anything above it opening or folding (the filters).
  const sheet = useRef<HTMLDivElement>(null)
  const [sheetHeight, setSheetHeight] = useState<number>()
  useLayoutEffect(() => {
    const el = sheet.current
    if (!el) return
    const fit = () => setSheetHeight(Math.max(320, Math.floor(window.innerHeight - el.getBoundingClientRect().top - 16)))
    fit()
    const ro = new ResizeObserver(fit)
    if (el.parentElement) ro.observe(el.parentElement)
    window.addEventListener('resize', fit)
    return () => { ro.disconnect(); window.removeEventListener('resize', fit) }
  }, [])
  const searchBox = useRef<HTMLInputElement>(null)
  const d = DENSITY[density] ?? DENSITY.normal
  const rows = data?.results ?? []
  const count = data?.count ?? 0
  const pages = Math.max(1, Math.ceil(count / size))
  const n = (v: number) => v.toLocaleString('en-IN')
  const width = (c: GridColumn<T>) => (live?.key === c.key ? live.width : widths[c.key] ?? c.width ?? 140)

  useEffect(() => { setFocus(-1) }, [data])

  const sort = f.applied.sort
  const sortBy = (c: GridColumn<T>) => {
    if (!(c.sortable ?? Boolean(c.filter))) return
    f.apply({ sort: sort === c.key ? `-${c.key}` : sort === `-${c.key}` ? '' : c.key } as never)
  }

  /* resize: drag an edge; double-click fits the widest cell on this page */
  const startResize = (e: React.MouseEvent, c: GridColumn<T>) => {
    e.preventDefault(); e.stopPropagation()
    const x0 = e.clientX, w0 = width(c)
    let last = w0
    const move = (ev: MouseEvent) => { last = Math.min(600, Math.max(50, w0 + ev.clientX - x0)); setLive({ key: c.key, width: last }) }
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up)
      setLive(null); setWidths({ ...widths, [c.key]: last })
    }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }
  const autoFit = (c: GridColumn<T>) => {
    const cells = scroller.current?.querySelectorAll<HTMLElement>(`[data-col="${CSS.escape(c.key)}"]`)
    if (!cells?.length) return
    const probe = document.createElement('div')
    Object.assign(probe.style, { position: 'absolute', left: '-99999px', top: '0', visibility: 'hidden' })
    const clones = Array.from(cells, (cell) => {
      const clone = cell.cloneNode(true) as HTMLElement
      Object.assign(clone.style, { display: 'block', width: 'max-content', whiteSpace: 'nowrap', font: getComputedStyle(cell).font, padding: getComputedStyle(cell).padding })
      probe.appendChild(clone); return clone
    })
    document.body.appendChild(probe)
    const widest = Math.max(...clones.map((el) => el.offsetWidth))
    probe.remove()
    setWidths({ ...widths, [c.key]: Math.min(600, Math.max(50, Math.ceil(widest) + 4)) })
  }

  /* Download: this page, or every record that matches, in the columns and order on screen. Opens in Excel. */
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const flash = (m: string) => { setNote(m); window.setTimeout(() => setNote(''), 2500) }
  const cellText = (c: GridColumn<T>, r: T) => {
    const v = c.text ? c.text(r) : c.cell(r)
    return v == null || typeof v === 'boolean' ? '' : typeof v === 'string' || typeof v === 'number' ? String(v) : ''
  }
  const fileName = (what: string) => `${(title ?? listKey).replace(/[^\w-]+/g, '-')}-${what}-${new Date().toISOString().slice(0, 10)}.csv`
  const writeCsv = (list: T[], name: string) => {
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
    const lines = [shown.map((c) => esc(c.label)).join(','), ...list.map((r) => shown.map((c) => esc(cellText(c, r).trim())).join(','))]
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    a.download = name
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const downloadAll = async () => {
    if (!fetchPage || busy) return
    if (count > 20000 && !window.confirm(`${n(count)} ${noun} is a big file. Download them all?`)) return
    const all: T[] = []
    try {
      for (let p = 1; ; p++) {
        setBusy(`Preparing ${n(all.length)} of ${n(count)}…`)
        const res = await fetchPage(p, 1000)
        all.push(...res.results)
        if (!res.next) break
      }
      writeCsv(all, fileName('all'))
      flash(`Downloaded ${n(all.length)} ${noun}`)
    } catch {
      flash('The download stopped. Try again.')
    } finally {
      setBusy('')
    }
  }

  /* Share: a link to this very view (filters, sort and page are in the address) */
  const link = window.location.href
  const shareText = `${title ?? 'List'}: ${n(count)} ${noun}`
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(link); flash('Link copied') } catch { window.prompt('Copy this link', link) }
  }

  // How many column filters are on, so folded filters still say the list is filtered.
  const activeCount = new Set(Object.entries(f.applied).filter(([k, v]) => v && k.startsWith('f_')).map(([k]) => k.replace(/_(from|to)$/, ''))).size

  /* keyboard: the same shortcuts on every list */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const a = actions.find((x) => x.hotkey && e.code === `Key${x.hotkey.toUpperCase()}`)
        if (a && !a.disabled) { e.preventDefault(); a.onClick(); return }
        if (e.code === 'KeyR') { e.preventDefault(); onRefresh?.(); return }
        if (e.code === 'KeyF') { e.preventDefault(); setSearchOpen(true); setTimeout(() => searchBox.current?.focus()); return }
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyG') { e.preventDefault(); setShowFilters(!showFilters); return }
      if (typing) return
      if (e.key === '/') { e.preventDefault(); setSearchOpen(true); setTimeout(() => searchBox.current?.focus()); return }
      if (e.key === '?') { e.preventDefault(); setHelp(true) }
      if (e.key === 'f' && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setShowFilters(true); setPickSignal((n) => n + 1); return }
      if (!rows.length) return
      if (e.key === 'ArrowDown') { e.preventDefault(); setFocus((i) => Math.min(rows.length - 1, i + 1)) }
      if (e.key === 'ArrowUp') { e.preventDefault(); setFocus((i) => Math.max(0, i - 1)) }
      if (e.key === 'Enter' && focus >= 0 && rows[focus]) { e.preventDefault(); onOpen?.(rows[focus]) }
      if (e.key === 'PageDown' && page < pages) { e.preventDefault(); setPage(page + 1) }
      if (e.key === 'PageUp' && page > 1) { e.preventDefault(); setPage(page - 1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => {
    scroller.current?.querySelector(`tbody tr:nth-child(${focus + 1})`)?.scrollIntoView({ block: 'nearest' })
  }, [focus])

  const tableWidth = shown.reduce((sum, c) => sum + width(c), 0)
  const first = count ? (page - 1) * size + 1 : 0
  const last = Math.min(count, page * size)

  return (
    <div className="grid-view flex flex-col gap-3">
      {/* Card 1. Toolbar, and the filters when open */}
      <div className="app-card rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
        <form role="search" className="flex flex-wrap items-center gap-2 px-3 py-2" onSubmit={(e) => { e.preventDefault(); f.apply() }}>
          {searchOpen || f.draft.q ? (
            <div className="relative w-72 max-w-full">
              <RiSearchLine className="pointer-events-none absolute left-2.5 top-2 size-4 text-text-soft-400" />
              <input ref={searchBox} autoFocus={!f.draft.q} aria-label="Search" value={f.draft.q ?? ''} onChange={(e) => f.set('q' as never)(e.target.value)}
                onBlur={() => { if (!f.draft.q) setSearchOpen(false) }}
                onKeyDown={(e) => { if (e.key === 'Escape') { f.apply({ q: '' } as never); setSearchOpen(false) } }}
                placeholder="Search, then Enter" className="h-8 w-full rounded-lg bg-bg-white-0 pl-8 pr-7 text-paragraph-xs text-text-strong-950 outline-none ring-1 ring-inset ring-stroke-soft-200 focus:ring-primary-base" />
              {f.draft.q && <button type="button" aria-label="Clear the search" onClick={() => { f.apply({ q: '' } as never); setSearchOpen(false) }}
                className="absolute right-1.5 top-1.5 rounded p-0.5 text-text-soft-400 hover:text-text-strong-950"><RiCloseLine className="size-4" /></button>}
            </div>
          ) : (
            <button type="button" className={iconBtn} aria-label="Search (/)" title="Search (/)" onClick={() => { setSearchOpen(true); setTimeout(() => searchBox.current?.focus()) }}>
              <RiSearchLine className="size-[18px]" />
            </button>
          )}
          <button type="button" onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters} title="Filters (Ctrl/⌘ G)"
            className={cn('flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-paragraph-xs font-medium ring-1 ring-inset transition',
              showFilters || activeCount ? 'bg-primary-alpha-10 text-primary-base ring-primary-alpha-24' : 'text-text-sub-600 ring-stroke-soft-200 hover:bg-bg-weak-50')}>
            <RiFilter3Line className="size-4" />Filters
            <span className={cn('min-w-4 rounded-full px-1.5 text-center text-[10px] font-semibold leading-4 tabular-nums',
              activeCount ? 'bg-primary-base text-static-white' : 'bg-bg-soft-200 text-text-sub-600')}
              aria-label={`${activeCount} filters on`}>{activeCount}</span>
          </button>
          {summary && !showFilters && (
            <button type="button" onClick={() => setShowFilters(true)} title="Change" className="truncate rounded-lg px-2 py-1 text-paragraph-xs text-text-sub-600 hover:bg-bg-weak-50">{summary}</button>
          )}
          {f.dirty && <button type="submit" className="h-8 rounded-lg bg-primary-base px-3 text-paragraph-xs font-medium text-static-white hover:bg-primary-darker">Search</button>}
          <span className="flex-1" />
          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button type="button" className={iconBtn} aria-label="Row size" title="Row size"><RiEqualizerLine className="size-[18px]" /></button>
            </Dropdown.Trigger>
            <Dropdown.Content align="end" className="w-44">
              <div className="px-2 pb-1 pt-1.5 text-paragraph-xs text-text-sub-600">Row size</div>
              {(Object.keys(DENSITY) as Density[]).map((k) => (
                <Dropdown.Item key={k} onSelect={() => setDensity(k)}>
                  <RiCheckLine className={cn('size-4', density === k ? 'text-primary-base' : 'invisible')} />{DENSITY[k].label}
                </Dropdown.Item>
              ))}
            </Dropdown.Content>
          </Dropdown.Root>
          <div className="[&_button]:h-8 [&_button]:text-paragraph-xs"><ColumnsMenu columns={columns} /></div>
          {(busy || note) && <span className="text-paragraph-xs text-text-sub-600" aria-live="polite">{busy || note}</span>}
          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button type="button" disabled={Boolean(busy)} title="Download or share this list"
                className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-paragraph-xs font-medium text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200 transition hover:bg-bg-weak-50 hover:text-text-strong-950 disabled:opacity-50">
                <RiShare2Line className="size-4" />Share
              </button>
            </Dropdown.Trigger>
            <Dropdown.Content align="end" className="w-72">
              <div className="px-2 pb-1 pt-1.5 text-paragraph-xs text-text-sub-600">Download (opens in Excel, columns as shown)</div>
              <Dropdown.Item disabled={!rows.length} onSelect={() => writeCsv(rows, fileName(`page${page}`))}>
                <RiDownload2Line className="size-4" />This page <span className="ml-auto text-text-soft-400 tabular-nums">{n(rows.length)}</span>
              </Dropdown.Item>
              {fetchPage && (
                <Dropdown.Item disabled={!count} onSelect={() => void downloadAll()}>
                  <RiDownload2Line className="size-4" />All matching {noun} <span className="ml-auto text-text-soft-400 tabular-nums">{n(count)}</span>
                </Dropdown.Item>
              )}
              <div className="mx-2 my-1 border-t border-stroke-soft-200" />
              <div className="px-2 pb-1 pt-0.5 text-paragraph-xs text-text-sub-600">Send a link to this view (they need their own login)</div>
              {typeof navigator.share === 'function' && (
                <Dropdown.Item onSelect={() => void navigator.share({ title: title ?? 'List', text: shareText, url: link }).catch(() => undefined)}>
                  <RiShare2Line className="size-4" />Share…
                </Dropdown.Item>
              )}
              <Dropdown.Item onSelect={() => window.open(`https://wa.me/?text=${encodeURIComponent(`${shareText}\n${link}`)}`, '_blank', 'noopener')}>
                <RiWhatsappLine className="size-4" />WhatsApp
              </Dropdown.Item>
              <Dropdown.Item onSelect={() => { window.location.href = `mailto:?subject=${encodeURIComponent(shareText)}&body=${encodeURIComponent(link)}` }}>
                <RiMailLine className="size-4" />Email
              </Dropdown.Item>
              <Dropdown.Item onSelect={() => void copyLink()}><RiLinkM className="size-4" />Copy link</Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Root>
          <button type="button" className={iconBtn} onClick={() => onRefresh?.()} aria-label="Refresh (Alt+R)" title="Refresh (Alt+R)">
            <RiRefreshLine className={cn('size-[18px]', loading && 'animate-spin')} />
          </button>
          {actions.map((a) => (
            <button key={a.label} type="button" onClick={a.onClick} disabled={a.disabled} title={a.hotkey ? `${a.label} (Alt+${a.hotkey.toUpperCase()})` : a.label}
              className={cn('flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-paragraph-xs font-medium transition disabled:opacity-50',
                a.primary ? 'bg-primary-base text-static-white hover:bg-primary-darker' : 'text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200 hover:bg-bg-weak-50')}>
              {a.icon && <a.icon className="size-4" aria-hidden />}{a.label}
            </button>
          ))}
        </form>
        <FilterLine open={showFilters} f={f as never} toolbar={toolbar} pickSignal={pickSignal}
          cols={all.filter((c) => c.filter).map((c) => ({ key: c.key, label: c.label, filter: c.filter as GridFilter }))} />
      </div>

      <ErrorBanner error={error} />

      {/* Card 2. The table as a fixed window, like a spreadsheet: headings at the top, the footer at the bottom, only
          the rows scroll between them. The window fills the screen below the toolbar. */}
      <div ref={sheet} style={{ height: sheetHeight }} className="app-card flex min-h-80 flex-col overflow-hidden rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
        <div ref={scroller} className="relative min-h-0 flex-1 overflow-auto">
          <table className="border-separate border-spacing-0" style={{ width: tableWidth, minWidth: '100%', tableLayout: 'fixed' }}>
            <colgroup>{shown.map((c) => <col key={c.key} style={{ width: width(c) }} />)}</colgroup>
            <thead className="sticky top-0 z-10">
              <tr className={cn('grid-head bg-primary-base text-static-white', d.text)}>
                {shown.map((c) => {
                  const canSort = c.sortable ?? Boolean(c.filter)
                  const dir = sort === c.key ? 'asc' : sort === `-${c.key}` ? 'desc' : null
                  return (
                    <th key={c.key} data-col={c.key} aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
                      className={cn('group relative select-none border-r border-white/15 py-2 font-semibold last:border-r-0', d.px, c.align === 'right' ? 'text-right' : 'text-left')}>
                      <button type="button" onClick={() => sortBy(c)} disabled={!canSort} title={canSort ? 'Click to sort' : undefined}
                        className={cn('inline-flex max-w-full items-center gap-1 truncate', c.align === 'right' && 'flex-row-reverse', canSort ? 'cursor-pointer' : 'cursor-default')}>
                        <span className="truncate">{c.label}</span>
                        {(f.applied as Record<string, string>)[`f_${c.key}`] || (f.applied as Record<string, string>)[`f_${c.key}_from`] || (f.applied as Record<string, string>)[`f_${c.key}_to`]
                          ? <span title="Filtered" className="size-1.5 shrink-0 rounded-full bg-static-white" /> : null}
                        <span className="text-[10px] opacity-90">{dir === 'asc' ? '▴' : dir === 'desc' ? '▾' : ''}</span>
                      </button>
                      <span role="separator" aria-orientation="vertical" title="Drag to resize · double-click to fit"
                        onMouseDown={(e) => startResize(e, c)} onDoubleClick={() => autoFit(c)}
                        className={cn('absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize bg-white/50 transition-opacity', live?.key === c.key ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')} />
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={rowKey(r)} data-row={rowKey(r)} onClick={() => onOpen?.(r)}
                  className={cn('grid-row cursor-pointer transition-colors hover:bg-primary-alpha-10', d.text,
                    focus === i && 'bg-primary-alpha-10 outline outline-1 -outline-offset-1 outline-primary-base')}>
                  {shown.map((c) => (
                    <td key={c.key} data-col={c.key} className={cn('truncate border-b border-stroke-soft-200 text-text-strong-950', d.px, d.py, c.align === 'right' && 'text-right tabular-nums')}>
                      {c.cell(r)}
                    </td>
                  ))}
                </tr>
              ))}
              {loading && rows.length === 0 && (
                <tr><td colSpan={shown.length}><Loading /></td></tr>
              )}
              {!loading && rows.length === 0 && (
                <tr><td colSpan={shown.length} className="py-12 text-center text-paragraph-sm text-text-sub-600">{empty ?? 'No records match.'}</td></tr>
              )}
            </tbody>
          </table>
          {loading && <div className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-primary-base" aria-label="Loading" />}
        </div>


        {/* Footer, fixed at the bottom of the window: what is shown on the left; rows per page and the page buttons on the right */}
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-stroke-soft-200 px-4 py-2 text-paragraph-xs text-text-sub-600">
          <span aria-live="polite">
            {loading && !data ? 'Loading…' : <><b className="font-medium text-text-strong-950 tabular-nums">{n(first)}–{n(last)}</b> of <b className="font-medium text-text-strong-950 tabular-nums">{n(count)}</b> {noun}</>}
          </span>
          <button type="button" onClick={() => setHelp(true)} className="hidden text-text-soft-400 hover:text-text-strong-950 sm:inline">
            <kbd className="rounded bg-bg-weak-50 px-1 font-mono ring-1 ring-stroke-soft-200">?</kbd> shortcuts
          </button>
          <span className="flex-1" />
          <label className="flex items-center gap-1.5">Rows
            <select aria-label="Rows per page" value={size} onChange={(e) => setSize(Number(e.target.value))}
              className="h-7 rounded-md bg-bg-white-0 px-1.5 text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
              {[25, 50, 100, 200, 500].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-1">
            {([['«', 'First page', 1, page > 1], ['‹', 'Previous page', page - 1, page > 1]] as const).map(([s, label, to, ok]) => (
              <button key={label} type="button" aria-label={label} title={label} disabled={!ok} onClick={() => setPage(to)} className={cn(iconBtn, 'size-7 text-paragraph-sm')}>{s}</button>
            ))}
            <span className="px-1.5">Page <b className="font-medium text-text-strong-950 tabular-nums">{n(page)}</b> of {n(pages)}</span>
            {([['›', 'Next page', page + 1, page < pages], ['»', 'Last page', pages, page < pages]] as const).map(([s, label, to, ok]) => (
              <button key={label} type="button" aria-label={label} title={label} disabled={!ok} onClick={() => setPage(to)} className={cn(iconBtn, 'size-7 text-paragraph-sm')}>{s}</button>
            ))}
          </div>
        </div>
      </div>

      {help && (
        <Modal title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-paragraph-sm">
            {[...actions.filter((a) => a.hotkey).map((a) => [`Alt ${a.hotkey!.toUpperCase()}`, a.label]),
              ['/ or Alt F', 'Search'], ['F', 'Add a filter'], ['Ctrl/⌘ G', 'Open or fold the filters'], ['Alt R', 'Refresh'],
              ['↑ ↓', 'Move between rows'], ['Enter', 'Open the highlighted row · search (in a box)'],
              ['Page Up / Down', 'Previous / next page'], ['Esc', 'Clear the search'], ['?', 'This list']].map(([k, v]) => (
              <Fragment key={k}><dt><kbd className="rounded bg-bg-weak-50 px-1.5 py-0.5 font-mono text-paragraph-xs ring-1 ring-stroke-soft-200">{k}</kbd></dt><dd>{v}</dd></Fragment>
            ))}
          </dl>
          <p className="mt-4 text-paragraph-xs text-text-sub-600">In a filter's value box: abc* starts with · =abc exactly · !abc not · a,b any of · 10..50 range · &gt;10 &lt;10.</p>
        </Modal>
      )}
    </div>
  )
}
