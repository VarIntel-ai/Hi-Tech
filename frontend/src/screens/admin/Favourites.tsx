/**
 * Home screen favourites, at two levels.
 *
 * The organisation default (menu: Administration › Setup › Home Screen Favourites, for whoever may change the company
 * settings): the sections and screens everyone's home page starts from.
 *
 * Each person's own home screen: "Arrange my home screen" on the home page opens ArrangeMyHome, a window that starts
 * from the default (or their own, once saved). They can reorder, add and remove screens and sections, and save; it
 * then replaces the default for them alone, until "Restore default".
 *
 * Sections are the menu modules (Master, Material Management…): a starred screen goes under its own module by itself.
 * What is arranged is the order, with arrows: of the modules, and of the screens inside each. Nothing is saved until Save.
 */
import {
  RiArrowDownLine, RiArrowUpLine, RiCloseLine, RiHome5Line, RiLayoutGridLine, RiSearchLine, RiStarFill, RiStarLine,
} from '@remixicon/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { useModules } from '../../components/Shell'
import { Button, ButtonLink, cn, ErrorBanner, Modal, Notice, PageHeader } from '../../components/ui'
import { MODULES } from '../../menu'
import {
  cardFor, DEFAULT_LAYOUT, effectiveLayout, EXTRA_CARDS, groupByModule, LAYOUT_KEY, moduleOf, toneOf, useLayoutFeed, type LayoutFeed, type LayoutSection,
} from '../home/layout'

type Scope = 'mine' | 'company'
const copy = (l: LayoutSection[]) => l.map((s) => ({ label: s.label, items: [...s.items] }))
// Compared field by field: the database hands sections back with their keys in its own order.
const same = (a: LayoutSection[], b: LayoutSection[]) =>
  a.length === b.length && a.every((s, i) => s.label === b[i]!.label && s.items.join('\u0001') === b[i]!.items.join('\u0001'))

/** What a tab starts from: the saved layout of that level, or what the user sees today when there is none. */
function savedFor(scope: Scope, feed: LayoutFeed): LayoutSection[] {
  if (scope === 'company') return feed.company.length ? feed.company : DEFAULT_LAYOUT
  return feed.mine ?? effectiveLayout({ ...feed, mine: null }).layout
}

/** Administration: the home screen everyone starts from. */
export function Favourites() {
  const feed = useLayoutFeed()
  return (
    <div className="fav mx-auto min-w-0 max-w-[1200px]">
      <PageHeader title="Home screen favourites" code="FAV" icon={RiStarLine}
        description="The default home screen for everyone in the organisation: its sections, their screens and the order.">
        <ButtonLink to="/" icon={RiHome5Line}>See home screen</ButtonLink>
      </PageHeader>
      <ErrorBanner error={feed.error} />
      {feed.data && !feed.data.can_edit_company && (
        <Notice tone="information">Only an administrator sets the default home screen. To arrange your own, use “Arrange my home screen” on the home page.</Notice>
      )}
      {feed.data?.can_edit_company && <Editor scope="company" feed={feed.data} />}
    </div>
  )
}

/** The home page's "Arrange my home screen" window: this user's own layout, starting from the default. */
export function ArrangeMyHome({ onClose }: { onClose: () => void }) {
  const feed = useLayoutFeed()
  return (
    <Modal title="Arrange my home screen" icon={RiLayoutGridLine} wide onClose={onClose}
      description={feed.data?.mine ? 'Your own home screen. Only you see these changes.' : 'Starts from the default home screen. Only you see your changes.'}>
      <div className="fav is-modal">
        <ErrorBanner error={feed.error} />
        {feed.data && <Editor scope="mine" feed={feed.data} onSaved={onClose} />}
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------- editor */

function Editor({ scope, feed, onSaved }: { scope: Scope; feed: LayoutFeed; onSaved?: () => void }) {
  const qc = useQueryClient()
  const { can } = useSession()
  const mine = useModules()
  const saved = useMemo(() => groupByModule(savedFor(scope, feed)), [scope, feed])
  const [draft, setDraft] = useState<LayoutSection[]>(() => copy(saved))
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [moved, setMoved] = useState('')
  const dirty = !same(draft, saved)

  // The organisation's layout is for everyone, so its administrator picks from every screen; a user picks from theirs.
  const modules = scope === 'company' ? MODULES : mine
  const chosen = useMemo(() => new Set(draft.flatMap((s) => s.items)), [draft])

  const save = useMutation({
    mutationFn: (layout: LayoutSection[] | null) => api<LayoutFeed>('/home/layout/', { method: 'PUT', json: { scope, layout } }),
    onSuccess: (res, layout) => {
      qc.setQueryData(LAYOUT_KEY, res)
      if (onSaved) { onSaved(); return }
      setDraft(copy(groupByModule(savedFor(scope, res))))
      setNotice(layout === null ? 'Everyone is back on the built-in home screen.' : 'Saved. This is now the home screen for everyone who has not made their own.')
    },
  })
  useEffect(() => { if (dirty) setNotice('') }, [dirty])

  const update = (fn: (d: LayoutSection[]) => void) => setDraft((d) => { const next = copy(d); fn(next); return groupByModule(next) })
  // Star: the screen goes to the end of its own module's section (made if needed); unstar takes it off.
  const toggle = (code: string) => update((d) => {
    for (const s of d) {
      const i = s.items.indexOf(code)
      if (i >= 0) { s.items.splice(i, 1); return }
    }
    const module = moduleOf(code)
    const home = d.find((s) => s.label === module)
    if (home) home.items.push(code)
    else d.push({ label: module ?? '', items: [code] })
  })
  const moveSection = (si: number, dir: -1 | 1) => {
    setMoved(`s:${draft[si]!.label}`)
    update((d) => { d.splice(si + dir, 0, ...d.splice(si, 1)) })
  }
  const moveItem = (si: number, ii: number, dir: -1 | 1) => {
    setMoved(`i:${draft[si]!.items[ii]}`)
    update((d) => { const list = d[si]!.items; list.splice(ii + dir, 0, ...list.splice(ii, 1)) })
  }

  const q = query.trim().toLowerCase()
  const groups = modules
    .map((m) => ({
      label: m.label, icon: m.icon,
      items: m.sections.flatMap((s) => s.items).flatMap((it) => [
        { code: it.code, label: it.label, icon: it.icon, perm: it.perm, keywords: it.keywords ?? '' },
        ...(EXTRA_CARDS[it.code] ?? []).map((code) => { const c = cardFor(code)!; return { code, label: c.title, icon: c.icon, perm: it.perm, keywords: '' } }),
      ]).filter((it) => !q || `${it.label} ${it.code} ${it.keywords}`.toLowerCase().includes(q)),
    }))
    .filter((g) => g.items.length)

  const total = chosen.size
  return (
    <>
      {scope === 'company' && (
        <Notice tone="warning">
          This is the home screen for everyone in the organisation who has not made their own. Screens a person may not open are hidden for them.
        </Notice>
      )}
      {notice && <Notice tone="success">{notice}</Notice>}
      <ErrorBanner error={save.error} />

      <div className="fav-grid">
        {/* 1. pick: every screen, by menu module, with a star */}
        <section className="fav-panel" aria-label="Pick screens">
          <header className="fav-panel-head">
            <h2 className="fav-h2"><span className="fav-step">1</span>Pick screens</h2>
            <p className="fav-sub">Star a screen to put it on the home page. It goes under its own menu module.</p>
          </header>
          <div className="fav-tools">
            <label className="fav-search">
              <RiSearchLine className="size-4 shrink-0 text-text-soft-400" aria-hidden="true" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a screen by name or code" aria-label="Find a screen" />
              {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear"><RiCloseLine className="size-4" /></button>}
            </label>
          </div>
          <div className="fav-all">
            {groups.length === 0 && <p className="fav-empty">No screen matches “{query.trim()}”.</p>}
            {groups.map((g) => {
              const picked = g.items.filter((it) => chosen.has(it.code)).length
              return (
                <div key={g.label} className={cn('fav-group', toneOf(g.label))}>
                  <p className="fav-group-label">
                    <g.icon className="size-4" aria-hidden="true" />{g.label}
                    {picked > 0 && <span className="fav-group-count">{picked} picked</span>}
                  </p>
                  <ul className="fav-list">
                    {g.items.map((it) => {
                      const on = chosen.has(it.code)
                      const locked = scope === 'mine' && it.perm && !can(it.perm)
                      return (
                        <li key={it.code}>
                          <button type="button" className={cn('fav-pick', on && 'is-on')} onClick={() => toggle(it.code)} disabled={Boolean(locked)}
                            aria-pressed={on} title={on ? 'Take off the home screen' : 'Put on the home screen'}>
                            {on ? <RiStarFill className="fav-star" aria-hidden="true" /> : <RiStarLine className="fav-star" aria-hidden="true" />}
                            <span className="min-w-0 flex-1 text-left">{it.label}</span>
                            <span className="fav-code">{it.code}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )
            })}
          </div>
        </section>

        {/* 2. arrange: the home page as it will look, modules and screens in order */}
        <section className="fav-panel" aria-label="Arrange">
          <header className="fav-panel-head">
            <h2 className="fav-h2"><span className="fav-step">2</span>Arrange <span className="fav-total">{total} {total === 1 ? 'screen' : 'screens'}</span></h2>
            <p className="fav-sub">The arrows move a module, or a screen inside its module. Top comes first on the home page.</p>
          </header>
          <div className="fav-sections">
            {draft.length === 0 && <p className="fav-empty">Nothing yet. Star screens on the left and they show here.</p>}
            {draft.map((sec, si) => (
              <div key={sec.label} className={cn('fav-sec', toneOf(sec.label), moved === `s:${sec.label}` && 'is-moved')}>
                <div className="fav-sec-head">
                  <span className="fav-sec-dot" aria-hidden="true" />
                  <span className="fav-sec-name">{sec.label}</span>
                  <span className="fav-sec-btns">
                    <IconBtn label={`Move ${sec.label} up`} icon={RiArrowUpLine} disabled={si === 0} onClick={() => moveSection(si, -1)} />
                    <IconBtn label={`Move ${sec.label} down`} icon={RiArrowDownLine} disabled={si === draft.length - 1} onClick={() => moveSection(si, 1)} />
                  </span>
                </div>
                <ul className="fav-items">
                  {sec.items.map((code, ii) => {
                    const card = cardFor(code)
                    const Icon = card?.icon
                    return (
                      <li key={code} className={cn('fav-item', moved === `i:${code}` && 'is-moved')}>
                        <span className="fav-item-icon" aria-hidden="true">{Icon && <Icon className="size-[18px]" />}</span>
                        <span className="min-w-0 flex-1 truncate text-label-sm text-text-strong-950">{card?.title ?? code}</span>
                        <span className="fav-item-btns">
                          <IconBtn label="Move up" icon={RiArrowUpLine} disabled={ii === 0} onClick={() => moveItem(si, ii, -1)} />
                          <IconBtn label="Move down" icon={RiArrowDownLine} disabled={ii === sec.items.length - 1} onClick={() => moveItem(si, ii, 1)} />
                          <IconBtn label="Take off the home screen" icon={RiCloseLine} danger onClick={() => toggle(code)} />
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* save bar */}
      <div className={cn('fav-bar', dirty && 'is-dirty')}>
        <p className="min-w-0 flex-1 text-paragraph-sm text-text-sub-600">
          {dirty ? 'Not saved yet.'
            : scope === 'mine' ? (feed.mine ? 'This is your own home screen.' : 'This is the default home screen.')
              : feed.company.length ? 'The organisation’s home screen is saved.' : 'Everyone sees the built-in home screen.'}
        </p>
        {scope === 'mine' && (feed.mine || dirty) && (
          <Button onClick={() => (feed.mine ? save.mutate(null) : setDraft(copy(saved)))} disabled={save.isPending}>Restore default</Button>
        )}
        {scope === 'company' && feed.company.length > 0 && !dirty && (
          <Button onClick={() => save.mutate(null)} disabled={save.isPending}>Go back to the built-in one</Button>
        )}
        {scope === 'company' && dirty && <Button onClick={() => setDraft(copy(saved))} disabled={save.isPending}>Discard</Button>}
        {scope === 'mine' && onSaved && !dirty && <Button onClick={onSaved}>Close</Button>}
        <Button tone="primary" onClick={() => save.mutate(draft)} disabled={!dirty || save.isPending}>
          {save.isPending ? 'Saving…' : scope === 'mine' ? 'Save' : 'Save for everyone'}
        </Button>
      </div>
    </>
  )
}

function IconBtn({ label, icon: Icon, onClick, disabled, danger }: { label: string; icon: typeof RiArrowUpLine; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" className={cn('fav-icon-btn', danger && 'is-danger')} onClick={(e) => { e.stopPropagation(); onClick() }} disabled={disabled} aria-label={label} title={label}>
      <Icon className="size-4" aria-hidden="true" />
    </button>
  )
}
