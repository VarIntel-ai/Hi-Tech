import { RiArrowDownSLine, RiArrowUpSLine, RiCheckLine, RiDraggable, RiLayoutColumnLine } from '@remixicon/react'
import { useState } from 'react'
import * as Dropdown from '../alignui/dropdown'
import { cn } from '../alignui/utils/cn'
import { Button } from './ui'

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
  const reset = () => { localStorage.removeItem(storageKey); setState(defaults()) }
  const visible = [...cols.filter((c) => c.fixed).map((c) => c.key), ...choosable.filter((k) => shown.has(k))]
  return { has, toggle, move, reset, cols, choosable: choosable.map((k) => def(k)!), visible, count: visible.length }
}

/** "Columns" button: tick the columns to show, and drag them (or use the arrows) to put them in your order. */
export function ColumnsMenu({ columns }: { columns: ReturnType<typeof useColumns> }) {
  const list = columns.choosable
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<number | null>(null)
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <Button icon={RiLayoutColumnLine} aria-label="Choose columns">Columns</Button>
      </Dropdown.Trigger>
      <Dropdown.Content align="end" className="w-64">
        <div className="px-2 pb-1 pt-1.5 text-paragraph-xs text-text-sub-600">Tick to show · drag to reorder</div>
        {list.map((c, i) => (
          <div key={c.key} draggable data-column={c.key}
            onDragStart={(e) => { setDragging(c.key); e.dataTransfer.effectAllowed = 'move' }}
            onDragOver={(e) => { e.preventDefault(); setOver(i) }}
            onDrop={(e) => { e.preventDefault(); if (dragging) columns.move(dragging, i); setDragging(null); setOver(null) }}
            onDragEnd={() => { setDragging(null); setOver(null) }}
            className={cn('flex items-center gap-1 rounded-lg pl-1', dragging === c.key && 'opacity-40',
              over === i && dragging && dragging !== c.key && 'shadow-[inset_0_2px_0_var(--color-primary-base)]')}>
            <RiDraggable className="size-4 shrink-0 cursor-grab text-text-soft-400" aria-hidden />
            <Dropdown.CheckboxItem checked={columns.has(c.key)}
              onSelect={(e) => e.preventDefault()} onCheckedChange={() => columns.toggle(c.key)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1.5 text-paragraph-sm text-text-strong-950 outline-none data-[highlighted]:bg-bg-weak-50">
              <span className={cn('flex size-4 shrink-0 items-center justify-center rounded ring-1 ring-inset',
                columns.has(c.key) ? 'bg-primary-base text-static-white ring-primary-base' : 'ring-stroke-sub-300')}>
                {columns.has(c.key) && <RiCheckLine className="size-3" />}
              </span>
              <span className="truncate">{c.label}</span>
            </Dropdown.CheckboxItem>
            {/* Arrows for keyboard and touch, where dragging doesn't work. */}
            <button type="button" aria-label={`Move ${c.label} up`} disabled={i === 0} onClick={() => columns.move(c.key, i - 1)}
              className="rounded p-0.5 text-text-soft-400 hover:bg-bg-weak-50 hover:text-text-strong-950 disabled:invisible">
              <RiArrowUpSLine className="size-4" />
            </button>
            <button type="button" aria-label={`Move ${c.label} down`} disabled={i === list.length - 1} onClick={() => columns.move(c.key, i + 1)}
              className="mr-1 rounded p-0.5 text-text-soft-400 hover:bg-bg-weak-50 hover:text-text-strong-950 disabled:invisible">
              <RiArrowDownSLine className="size-4" />
            </button>
          </div>
        ))}
        <Dropdown.Separator className="my-1 h-px bg-stroke-soft-200" />
        <Dropdown.Item onSelect={(e) => { e.preventDefault(); columns.reset() }}>Back to default</Dropdown.Item>
      </Dropdown.Content>
    </Dropdown.Root>
  )
}
