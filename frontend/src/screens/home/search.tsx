/** The one search box, in the header of every screen: a screen name or old menu code (S5052), or any bill, challan,
 *  vehicle, customer or item, and go straight to it. ⌘K / Ctrl+K or "/" puts the cursor in it from anywhere. */
import { RiArrowRightUpLine, RiCornerDownLeftLine, RiSearchLine } from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import * as Kbd from '../../alignui/kbd'
import { api, qs } from '../../api/client'
import { useSession } from '../../auth/session'
import { SlideText } from '../../components/SlideText'
import { cn, useDebounced } from '../../components/ui'
import { MENU } from '../../menu'
import type { SearchHit } from './types'

export function HeaderSearch({ className }: { className?: string }) {
  const { can, company } = useSession()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const debounced = useDebounced(q.trim(), 250)

  const remote = useQuery({
    queryKey: ['/home/search', company?.id, debounced],
    queryFn: () => api<SearchHit[]>(`/home/search/${qs({ q: debounced })}`, { allUnits: true }),
    enabled: debounced.length >= 2,
    staleTime: 30_000,
  })

  const screens = useMemo<SearchHit[]>(() => {
    const needle = debounced.toLowerCase()
    if (needle.length < 1) return []
    return MENU.flatMap((g) => g.items)
      .filter((i) => (!i.perm || can(i.perm)) && `${i.label} ${i.code} ${i.keywords ?? ''}`.toLowerCase().includes(needle))
      .slice(0, 6)
      .map((i) => ({ kind: 'Screen', label: i.label, sub: i.code, to: i.path }))
  }, [debounced, can])

  const hits = useMemo(() => [...screens, ...(remote.data ?? [])], [screens, remote.data])
  const groups = useMemo(() => {
    const m = new Map<string, { hit: SearchHit; index: number }[]>()
    hits.forEach((hit, index) => m.set(hit.kind, [...(m.get(hit.kind) ?? []), { hit, index }]))
    return [...m.entries()]
  }, [hits])

  useEffect(() => { setActive(0) }, [hits.length, debounced])

  // ⌘K / Ctrl+K from anywhere, or "/" when not typing elsewhere, puts the cursor in the box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
      const cmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'
      if (cmdK || (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const go = (hit: SearchHit) => {
    setOpen(false)
    setQ('')
    navigate(hit.to)
  }

  const showList = open && debounced.length >= 1
  return (
    <div className={cn('relative', className)}>
      <div className={cn('head-search flex h-9 items-center gap-2 rounded-xl bg-bg-white-0 px-3 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 transition-shadow focus-within:shadow-regular-md focus-within:ring-stroke-sub-300')}>
        <RiSearchLine className="size-5 shrink-0 text-text-soft-400" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
            else if (e.key === 'Enter' && hits[active]) go(hits[active])
            else if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur() }
          }}
          placeholder="Search screens, bills, challans, vehicles, parties"
          aria-label="Search screens, bills, challans, vehicles, customers and items"
          aria-expanded={showList}
          aria-controls="home-search-results"
          role="combobox"
          aria-autocomplete="list"
          className="min-w-0 flex-1 text-ellipsis bg-transparent text-paragraph-sm text-text-strong-950 outline-none placeholder:text-text-soft-400"
        />
        {!q && <Kbd.Root aria-hidden className="head-kbd hidden text-label-sm sm:flex">{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} K</Kbd.Root>}
      </div>
      {showList && (
        <div id="home-search-results" role="listbox" className="dash-pop glass-pop absolute left-0 top-full z-30 mt-2 max-h-[420px] w-full min-w-[min(440px,calc(100vw-48px))] overflow-y-auto rounded-2xl bg-bg-white-0 p-2 shadow-regular-md ring-1 ring-inset ring-stroke-soft-200" style={{ animationDuration: '220ms' }}>
          {hits.length === 0 && (
            <div className="px-3 py-6 text-center text-paragraph-sm text-text-sub-600">
              {remote.isFetching || debounced.length < 2 ? (debounced.length < 2 ? 'Keep typing…' : 'Searching…') : `Nothing matches “${debounced}”.`}
            </div>
          )}
          {groups.map(([kind, rows]) => (
            <div key={kind} className="mb-1 last:mb-0">
              <div className="px-3 pb-1 pt-2 text-paragraph-sm text-text-soft-400">{kind}</div>
              {rows.map(({ hit, index }) => (
                <button
                  key={`${hit.kind}-${hit.to}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => go(hit)}
                  className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors', index === active ? 'bg-bg-weak-50' : 'hover:bg-bg-weak-50')}
                >
                  <div className="min-w-0 flex-1">
                    <SlideText className="text-label-sm text-text-strong-950">{hit.label}</SlideText>
                    {hit.sub && <SlideText className="text-paragraph-sm text-text-sub-600">{hit.sub}</SlideText>}
                  </div>
                  {index === active ? <RiCornerDownLeftLine className="size-4 shrink-0 text-text-soft-400" /> : <RiArrowRightUpLine className="size-4 shrink-0 text-text-disabled-300" />}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
