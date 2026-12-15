/** The filter line under a list's toolbar: one chip per filter in use, added one at a time.
 *
 *   [Period 01-04-2025 – 15-12-2026] [Status ▾]  (Party: tata ✕) (Value > 50,000 ✕)  [+ Add filter]     1 not applied · Clear all · Search
 *
 * Nothing is laid out until asked for: "+ Add filter" (or F) opens a type-ahead list of the columns, picking one drops
 * a chip and opens its small editor (how to match on the left, the value on the right). Enter searches. A chip whose
 * value has not been searched yet has a dashed amber edge. When the filters are folded the applied chips stay, so the
 * list always says how it is filtered; a click on one edits it there.
 */
import { RiAddLine, RiCloseLine, RiSearchLine } from '@remixicon/react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../alignui/utils/cn'
import { date } from '../format'

export type FilterKind = 'text' | 'number' | 'date' | { options: { value: string; label: string }[] }
export type FilterCol = { key: string; label: string; filter: FilterKind }
type Values = Record<string, string>
type FilterState = { draft: Values; applied: Values; set: (k: never) => (v: string) => void; apply: (changes?: never) => void; dirty: boolean }

/* ------------------------------------------------------------------ how to match (same syntax as the server, apps/core/grid.py) */

type Op = { id: string; label: string; short: string; compose: (v: string) => string; noInput?: boolean }
const TEXT_OPS: Op[] = [
  { id: 'contains', label: 'Contains', short: '', compose: (v) => v },
  { id: 'starts', label: 'Starts with', short: 'starts with', compose: (v) => `${v}*` },
  { id: 'ends', label: 'Ends with', short: 'ends with', compose: (v) => `*${v}` },
  { id: 'equals', label: 'Is exactly', short: 'is', compose: (v) => `=${v}` },
  { id: 'not', label: 'Does not contain', short: 'not', compose: (v) => `!${v}` },
  { id: 'notEquals', label: 'Is not', short: 'is not', compose: (v) => `!=${v}` },
  { id: 'blank', label: 'Is blank', short: 'is blank', compose: () => '=', noInput: true },
  { id: 'notBlank', label: 'Is not blank', short: 'is not blank', compose: () => '!=', noInput: true },
]
const NUMBER_OPS: Op[] = [
  { id: 'equals', label: 'Equals', short: '=', compose: (v) => v },
  { id: 'range', label: 'Between', short: '', compose: (v) => v },
  { id: 'gt', label: 'More than', short: '>', compose: (v) => `>${v}` },
  { id: 'lt', label: 'Less than', short: '<', compose: (v) => `<${v}` },
  { id: 'notEquals', label: 'Not equal', short: '≠', compose: (v) => `!=${v}` },
  { id: 'blank', label: 'Is blank', short: 'is blank', compose: () => '=', noInput: true },
]

function parseOp(value: string, ops: Op[]): { op: Op; text: string } {
  const v = value.trim()
  const find = (id: string) => ops.find((o) => o.id === id) ?? ops[0]
  if (!v) return { op: ops[0], text: '' }
  if (v === '=') return { op: find('blank'), text: '' }
  if (v === '!=') return { op: ops === TEXT_OPS ? find('notBlank') : find('notEquals'), text: '' }
  if (v.startsWith('!=')) return { op: find('notEquals'), text: v.slice(2) }
  if (v.startsWith('!')) return { op: find('not'), text: v.slice(1) }
  if (v.startsWith('>')) return { op: find('gt'), text: v.slice(1) }
  if (v.startsWith('<')) return { op: find('lt'), text: v.slice(1) }
  if (ops === NUMBER_OPS && v.includes('..')) return { op: find('range'), text: v }
  if (v.startsWith('=')) return { op: find('equals'), text: v.slice(1) }
  if (v.endsWith('*') && !v.startsWith('*')) return { op: find('starts'), text: v.slice(0, -1) }
  if (v.startsWith('*') && !v.endsWith('*')) return { op: find('ends'), text: v.slice(1) }
  return { op: ops[0], text: v }
}

const keysOf = (c: FilterCol) => (c.filter === 'date' ? [`f_${c.key}_from`, `f_${c.key}_to`] : [`f_${c.key}`])
const num = (s: string) => (s && !Number.isNaN(Number(s)) ? Number(s).toLocaleString('en-IN') : s)

/** What a chip says, e.g. "tata", "starts with GE/", "> 50,000", "01-04-2025 – 30-06-2025". */
function describe(c: FilterCol, v: Values): string {
  if (c.filter === 'date') {
    const from = v[`f_${c.key}_from`], to = v[`f_${c.key}_to`]
    if (!from && !to) return ''
    if (from && to) return `${date(from)} – ${date(to)}`
    return from ? `from ${date(from)}` : `up to ${date(to)}`
  }
  const raw = v[`f_${c.key}`] ?? ''
  if (!raw) return ''
  if (typeof c.filter === 'object') return c.filter.options.find((o) => o.value === raw)?.label ?? raw
  const ops = c.filter === 'number' ? NUMBER_OPS : TEXT_OPS
  const { op, text } = parseOp(raw, ops)
  if (op.noInput) return op.short
  const shown = c.filter === 'number' ? (text.includes('..') ? text.split('..').map(num).join(' – ') : num(text)) : text
  return op.short ? `${op.short} ${shown}` : shown
}

/* ------------------------------------------------------------------ a small panel pinned under a chip or button */

function Pop({ anchor, onClose, children, width = 320 }: { anchor: HTMLElement | null; onClose: () => void; children: ReactNode; width?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  useLayoutEffect(() => {
    if (!anchor) return
    const place = () => {
      const r = anchor.getBoundingClientRect()
      setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [anchor, width])
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node
      if (box.current?.contains(t) || anchor?.contains(t)) return
      onClose()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, true) }
  }, [anchor, onClose])
  // Put the cursor in the first box once the panel is placed (autoFocus fires before it is on screen).
  const placed = Boolean(pos)
  useEffect(() => {
    if (!placed) return
    const t = setTimeout(() => box.current?.querySelector<HTMLInputElement>('input:not([disabled])')?.focus(), 0)
    return () => clearTimeout(t)
  }, [placed])
  if (!anchor || !pos) return null
  return createPortal(
    <div ref={box} role="dialog" style={{ top: pos.top, left: pos.left, width }}
      className="fixed z-50 overflow-hidden rounded-xl bg-bg-white-0 text-paragraph-xs shadow-regular-md ring-1 ring-inset ring-stroke-soft-200">
      {children}
    </div>,
    document.body,
  )
}

/* ------------------------------------------------------------------ the column picker */

function Picker({ cols, inUse, onPick }: { cols: FilterCol[]; inUse: (c: FilterCol) => boolean; onPick: (c: FilterCol) => void }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const hits = cols.filter((c) => c.label.toLowerCase().includes(q.trim().toLowerCase()))
  useEffect(() => setAt(0), [q])
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 border-b border-stroke-soft-200 px-3">
        <RiSearchLine className="size-4 text-text-soft-400" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by…" aria-label="Find a column to filter by"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(hits.length - 1, i + 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(0, i - 1)) }
            if (e.key === 'Enter' && hits[at]) { e.preventDefault(); onPick(hits[at]) }
          }}
          className="h-9 min-w-0 flex-1 bg-transparent text-paragraph-sm text-text-strong-950 outline-none placeholder:text-text-soft-400" />
      </div>
      <ul role="listbox" className="max-h-72 overflow-y-auto p-1">
        {hits.map((c, i) => (
          <li key={c.key} role="option" aria-selected={i === at}>
            <button type="button" onMouseEnter={() => setAt(i)} onClick={() => onPick(c)}
              className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-paragraph-sm', i === at ? 'bg-bg-weak-50 text-text-strong-950' : 'text-text-strong-950')}>
              <span className="flex-1 truncate">{c.label}</span>
              {inUse(c) && <span className="text-paragraph-xs text-text-soft-400">in use</span>}
            </button>
          </li>
        ))}
        {!hits.length && <li className="px-2.5 py-2 text-text-sub-600">No column called “{q}”.</li>}
      </ul>
    </div>
  )
}

/* ------------------------------------------------------------------ the editor under a chip */

const box = 'h-8 w-full min-w-0 rounded-lg bg-bg-white-0 px-2.5 text-paragraph-sm text-text-strong-950 outline-none ring-1 ring-inset ring-stroke-soft-200 focus:ring-primary-base'

function Editor({ c, f, onDone, onRemove }: { c: FilterCol; f: FilterState; onDone: () => void; onRemove: () => void }) {
  const get = (k: string) => f.draft[k] ?? ''
  const put = (k: string, v: string) => f.set(k as never)(v)
  const search = () => { f.apply(); onDone() }
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); search() } }
  const foot = (
    <div className="flex items-center gap-2 border-t border-stroke-soft-200 px-3 py-2">
      <button type="button" onClick={onRemove} className="rounded-lg px-2 py-1 text-text-sub-600 hover:bg-bg-weak-50 hover:text-error-base">Remove</button>
      <span className="flex-1" />
      <button type="button" onClick={search} className="h-7 rounded-lg bg-primary-base px-3 font-medium text-static-white hover:bg-primary-darker">Search</button>
    </div>
  )

  if (typeof c.filter === 'object') {
    const cur = get(`f_${c.key}`)
    return (
      <div className="p-1">
        <div className="px-2.5 pb-1 pt-1.5 font-medium text-text-sub-600">{c.label}</div>
        {[{ value: '', label: 'Any' }, ...c.filter.options].map((o) => (
          <button key={o.value} type="button" onClick={() => { f.apply({ [`f_${c.key}`]: o.value } as never); onDone() }}
            className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-paragraph-sm hover:bg-bg-weak-50', cur === o.value ? 'font-medium text-primary-base' : 'text-text-strong-950')}>
            <span className={cn('size-2 rounded-full', cur === o.value ? 'bg-primary-base' : 'bg-transparent')} />{o.label}
          </button>
        ))}
      </div>
    )
  }

  if (c.filter === 'date') {
    return (
      <>
        <div className="flex flex-col gap-2 p-3">
          <div className="font-medium text-text-sub-600">{c.label}</div>
          <div className="flex items-center gap-2">
            <input type="date" autoFocus aria-label={`${c.label} from`} value={get(`f_${c.key}_from`)} onChange={(e) => put(`f_${c.key}_from`, e.target.value)} onKeyDown={enter} className={box} />
            <span className="text-text-soft-400">to</span>
            <input type="date" aria-label={`${c.label} to`} value={get(`f_${c.key}_to`)} onChange={(e) => put(`f_${c.key}_to`, e.target.value)} onKeyDown={enter} className={box} />
          </div>
        </div>
        {foot}
      </>
    )
  }

  const ops = c.filter === 'number' ? NUMBER_OPS : TEXT_OPS
  const key = `f_${c.key}`
  const { op, text } = parseOp(get(key), ops)
  return (
    <>
      <div className="flex">
        <ul className="flex w-36 shrink-0 flex-col border-r border-stroke-soft-200 p-1">
          {ops.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => put(key, o.noInput ? o.compose('') : o.compose(text))}
                className={cn('w-full rounded-md px-2 py-1 text-left', o.id === op.id ? 'bg-primary-alpha-10 font-medium text-primary-base' : 'text-text-sub-600 hover:bg-bg-weak-50')}>
                {o.label}
              </button>
            </li>
          ))}
        </ul>
        <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
          <div className="font-medium text-text-sub-600">{c.label}</div>
          {op.noInput ? (
            <div className="text-text-sub-600">No value needed.</div>
          ) : (
            <input autoFocus aria-label={`${c.label}: ${op.label}`} value={text} inputMode={c.filter === 'number' ? 'decimal' : undefined}
              placeholder={op.id === 'range' ? '10..50' : c.filter === 'number' ? '0' : 'Type…'}
              onChange={(e) => put(key, op.compose(e.target.value))} onKeyDown={enter} className={box} />
          )}
          <div className="text-[11px] leading-4 text-text-soft-400">
            {c.filter === 'number' ? 'Or type >50000, <100, 10..50' : 'Or type abc* (starts), =abc (exact), !abc (not), a,b (any of)'}
          </div>
        </div>
      </div>
      {foot}
    </>
  )
}

/* ------------------------------------------------------------------ the line itself */

export function FilterLine({ cols, f, open, toolbar, pickSignal }: {
  cols: FilterCol[]
  f: FilterState
  /** Filters shown (the screen's own controls, + Add filter, Search); folded shows only applied chips. */
  open: boolean
  toolbar?: ReactNode
  /** Bumped to open the column picker (the F key). */
  pickSignal: number
}) {
  const [added, setAdded] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const chipRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const addRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (pickSignal) setPicking(true) }, [pickSignal])

  const has = (v: Values, c: FilterCol) => keysOf(c).some((k) => v[k])
  const pending = (c: FilterCol) => keysOf(c).some((k) => (f.draft[k] ?? '') !== (f.applied[k] ?? ''))
  const inUse = (c: FilterCol) => has(f.draft, c) || has(f.applied, c) || added.includes(c.key)
  const chips = open ? cols.filter(inUse) : cols.filter((c) => has(f.applied, c))
  const pendingCount = cols.filter(pending).length

  const close = () => {
    // A filter added and left empty goes away again.
    setAdded((a) => a.filter((k) => { const c = cols.find((x) => x.key === k); return c ? has(f.draft, c) || has(f.applied, c) : false }))
    setEditing(null)
  }
  const remove = (c: FilterCol) => {
    setAdded((a) => a.filter((k) => k !== c.key))
    setEditing(null)
    f.apply(Object.fromEntries(keysOf(c).map((k) => [k, ''])) as never)
  }
  const clearAll = () => {
    setAdded([])
    const reset: Values = {}
    for (const c of cols) for (const k of keysOf(c)) reset[k] = ''
    f.apply(reset as never)
  }
  const anyOn = cols.some((c) => has(f.draft, c) || has(f.applied, c))
  const editCol = cols.find((c) => c.key === editing)

  if (!open && !chips.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-stroke-soft-200 px-3 py-2">
      {open && toolbar && <div className="flex flex-wrap items-center gap-2 pr-1">{toolbar}</div>}
      {chips.map((c) => {
        const text = describe(c, f.draft)
        const wait = pending(c)
        return (
          <span key={c.key}
            className={cn('inline-flex h-7 items-center rounded-full text-paragraph-xs ring-1 ring-inset transition',
              wait ? 'bg-warning-lighter/60 text-text-strong-950 ring-warning-base [--tw-ring-inset:inset] [box-shadow:inset_0_0_0_1px_transparent] outline-dashed outline-1 -outline-offset-1 outline-warning-base ring-transparent'
                : 'bg-primary-alpha-10 text-primary-base ring-primary-alpha-24')}>
            <button type="button" ref={(el) => { chipRefs.current[c.key] = el }} onClick={() => setEditing(editing === c.key ? null : c.key)}
              aria-expanded={editing === c.key} title={wait ? 'Not searched yet' : 'Change'}
              className="flex h-full items-center gap-1 rounded-l-full pl-2.5 pr-1 hover:underline">
              <span className="font-medium">{c.label}{text ? ':' : ''}</span>
              <span className={cn('max-w-56 truncate', !text && 'text-text-soft-400')}>{text || 'choose…'}</span>
            </button>
            <button type="button" aria-label={`Remove the ${c.label} filter`} onClick={() => remove(c)}
              className="mr-1 rounded-full p-0.5 hover:bg-primary-alpha-16"><RiCloseLine className="size-3.5" /></button>
          </span>
        )
      })}
      {open && (
        <button type="button" ref={addRef} onClick={() => setPicking(!picking)} aria-expanded={picking} title="Add a filter (F)"
          className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-paragraph-xs font-medium text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200 hover:bg-bg-weak-50 hover:text-text-strong-950">
          <RiAddLine className="size-3.5" />Add filter
        </button>
      )}
      <span className="flex-1" />
      {open && pendingCount > 0 && <span className="text-paragraph-xs text-warning-base">{pendingCount} not searched</span>}
      {(open ? anyOn : chips.length > 0) && (
        <button type="button" onClick={clearAll} className="h-7 rounded-lg px-2.5 text-paragraph-xs font-medium text-text-sub-600 hover:bg-bg-weak-50">Clear all</button>
      )}
      {open && (
        <button type="button" onClick={() => f.apply()}
          className={cn('h-7 rounded-lg px-3 text-paragraph-xs font-medium', f.dirty ? 'bg-primary-base text-static-white hover:bg-primary-darker' : 'text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200 hover:bg-bg-weak-50')}>
          Search
        </button>
      )}

      {picking && (
        <Pop anchor={addRef.current} onClose={() => setPicking(false)} width={260}>
          <Picker cols={cols} inUse={inUse} onPick={(c) => {
            setPicking(false)
            setAdded((a) => (a.includes(c.key) ? a : [...a, c.key]))
            setTimeout(() => setEditing(c.key))
          }} />
        </Pop>
      )}
      {editCol && (
        <Pop anchor={chipRefs.current[editCol.key] ?? null} onClose={close} width={typeof editCol.filter === 'object' ? 240 : editCol.filter === 'date' ? 340 : 380}>
          <Editor c={editCol} f={f} onDone={close} onRemove={() => remove(editCol)} />
        </Pop>
      )}
    </div>
  )
}
