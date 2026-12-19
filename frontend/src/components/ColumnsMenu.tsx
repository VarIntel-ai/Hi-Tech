import { RiArrowDownSLine, RiArrowUpSLine, RiCheckLine, RiDraggable, RiLayoutColumnLine } from '@remixicon/react'
import { useState } from 'react'
import { cn } from '../alignui/utils/cn'
import { Button, Modal } from './ui'

export type ColumnDef = { key: string; label: string; /** Shown until the user changes it. */ on?: boolean; /** Always shown, always first, not in the menu. */ fixed?: boolean }

type Saved = { order: string[]; shown: string[] }

/** Which columns of a list are shown, and in what order. The choice is kept per list in this browser.
 *  `visible` is the keys to draw, in order: the fixed columns first, then the user's choice in the user's order. */
export function useColumns(listKey: string, cols: ColumnDef[]) {
  const storageKey = `columns:${listKey}`
  const defaults = (): Saved => ({ order: cols.map((c) => c.key), shown: cols.filter((c) => c.on !== false).map((c) => c.key) })
  const [state, setState] = useState<Saved>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Saved | string[] | null
      if (Array.isArray(saved)) return { order: cols.map((c) => c.key), shown: saved } // kept before ordering existed
      if (saved && Array.isArray(saved.order) && Array.isArray(saved.shown)) return saved
    } catch { /* fall back to the defaults */ }
    return defaults()
  })
  const save = (next: Saved) => { setState(next); localStorage.setItem(storageKey, JSON.stringify(next)) }
  // Columns added to the program after the user saved a choice go at the end, at their default.
  const known = new Set(state.order)
  const order = [...state.order.filter((k) => cols.some((c) => c.key === k)), ...cols.filter((c) => !known.has(c.key)).map((c) => c.key)]
  const shown = new Set([...state.shown, ...cols.filter((c) => !known.has(c.key) && c.on !== false).map((c) => c.key)])
  const def = (key: string) => cols.find((c) => c.key === key)
  const has = (key: string) => Boolean(def(key)?.fixed || shown.has(key))
  const toggle = (key: string) => { const next = new Set(shown); if (next.has(key)) next.delete(key); else next.add(key); save({ order, shown: [...next] }) }
  const choosable = order.filter((k) => !def(k)?.fixed)
  /** Moves a column to another place among the choosable ones. */
  const move = (key: string, to: number) => {
    const rest = choosable.filter((k) => k !== key)
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, key)
    save({ order: [...cols.filter((c) => c.fixed).map((c) => c.key), ...rest], shown: [...shown] })
  }
  const setAll = (on: boolean) => save({ order, shown: on ? [...order] : [] })
  const reset = () => { localStorage.removeItem(storageKey); setState(defaults()) }
  const visible = [...cols.filter((c) => c.fixed).map((c) => c.key), ...choosable.filter((k) => shown.has(k))]
  return { has, toggle, move, reset, setAll, cols, choosable: choosable.map((k) => def(k)!), visible, count: visible.length }
}

/** "Columns" button: opens a window to tick the columns to show and drag them (or use the arrows) into your order. */
export function ColumnsMenu({ columns }: { columns: ReturnType<typeof useColumns> }) {
  const list = columns.choosable
  const [open, setOpen] = useState(false)
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const shownCount = list.filter((c) => columns.has(c.key)).length
  const fixed = columns.cols.filter((c) => c.fixed)
  return (
    <>
      <Button icon={RiLayoutColumnLine} aria-label="Choose columns" onClick={() => setOpen(true)}>Columns</Button>
      {open && (
        <Modal title="Columns" icon={RiLayoutColumnLine} onClose={() => setOpen(false)}
          description="Tick the columns to show. Drag a row, or use the arrows, to change the order. Kept for this list in this browser."
          footer={<>
            <button type="button" onClick={columns.reset} className="mr-auto text-paragraph-sm text-text-sub-600 hover:text-text-strong-950">Back to default</button>
            <Button tone="primary" onClick={() => setOpen(false)}>Done</Button>
          </>}>
          <div className="mb-2 flex items-center gap-3 text-paragraph-xs text-text-sub-600">
            <span>{shownCount} of {list.length} shown{fixed.length ? ` · ${fixed.map((c) => c.label).join(', ')} always first` : ''}</span>
            <span className="flex-1" />
            <button type="button" onClick={() => columns.setAll(true)} className="font-medium text-primary-base hover:underline">Show all</button>
            <button type="button" onClick={() => columns.setAll(false)} className="font-medium text-primary-base hover:underline">Hide all</button>
          </div>
          <ol className="flex flex-col gap-1">
            {list.map((c, i) => {
              const on = columns.has(c.key)
              return (
                <li key={c.key} draggable data-column={c.key}
                  onDragStart={(e) => { setDragging(c.key); e.dataTransfer.effectAllowed = 'move' }}
                  onDragOver={(e) => { e.preventDefault(); setOver(i) }}
                  onDrop={(e) => { e.preventDefault(); if (dragging) columns.move(dragging, i); setDragging(null); setOver(null) }}
                  onDragEnd={() => { setDragging(null); setOver(null) }}
                  className={cn('flex items-center gap-2 rounded-xl bg-bg-white-0 px-2 py-1.5 ring-1 ring-inset ring-stroke-soft-200 transition',
                    dragging === c.key && 'opacity-40', over === i && dragging && dragging !== c.key && 'ring-2 ring-primary-base',
                    !on && 'bg-bg-weak-50')}>
                  <RiDraggable className="size-4 shrink-0 cursor-grab text-text-soft-400" aria-hidden />
                  <span className="w-5 shrink-0 text-right text-paragraph-xs tabular-nums text-text-soft-400">{i + 1}</span>
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-0.5">
                    <input type="checkbox" checked={on} onChange={() => columns.toggle(c.key)} className="sr-only" />
                    <span className={cn('flex size-[18px] shrink-0 items-center justify-center rounded-md ring-1 ring-inset',
                      on ? 'bg-primary-base text-static-white ring-primary-base' : 'bg-bg-white-0 ring-stroke-sub-300')}>
                      {on && <RiCheckLine className="size-3.5" />}
                    </span>
                    <span className={cn('truncate text-paragraph-sm', on ? 'text-text-strong-950' : 'text-text-sub-600')}>{c.label}</span>
                  </label>
                  <button type="button" aria-label={`Move ${c.label} up`} disabled={i === 0} onClick={() => columns.move(c.key, i - 1)}
                    className="rounded-md p-1 text-text-soft-400 hover:bg-bg-weak-50 hover:text-text-strong-950 disabled:invisible">
                    <RiArrowUpSLine className="size-4" />
                  </button>
                  <button type="button" aria-label={`Move ${c.label} down`} disabled={i === list.length - 1} onClick={() => columns.move(c.key, i + 1)}
                    className="rounded-md p-1 text-text-soft-400 hover:bg-bg-weak-50 hover:text-text-strong-950 disabled:invisible">
                    <RiArrowDownSLine className="size-4" />
                  </button>
                </li>
              )
            })}
          </ol>
        </Modal>
      )}
    </>
  )
}
