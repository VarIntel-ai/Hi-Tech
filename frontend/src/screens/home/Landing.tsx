/**
 * The ERP's home page at "/", made for the people who use the program all day in the plant and the office: gate staff,
 * billing clerks, store and despatch hands. Figures for management live on /management, not here.
 *
 * Rules for this page: one look tells you what to do. Big work cards in sections, each with a plain verb ("New entry",
 * "List") and the old menu code people already know. No money, no charts, no long sentences. Which cards, in which
 * sections, comes from the favourites (layout.ts): the user's own, else the organisation's, else the built-in one.
 * A card shows only with the right to open it, so a gate man sees the gate and nothing else.
 */
import { RiAddLine, RiArrowRightLine, RiErrorWarningFill, RiLayoutGridLine } from '@remixicon/react'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useSession } from '../../auth/session'
import { cn } from '../../components/ui'
import { today as localToday } from '../../format'
import { ArrangeMyHome } from '../admin/Favourites'
import { useIsPhone } from '../../platform/screen'
import { cardFor, effectiveLayout, toneOf, useLayoutFeed, type Card } from './layout'
import { PhoneHome } from './PhoneHome'
import { longDate } from './story'
import type { AttentionItem, HomeData } from './types'

/* ---------------------------------------------------------------------- page */

/** Home at "/": the phone version on phones, the landing page on tablets and computers. */
export function HomeScreen() {
  return useIsPhone() ? <PhoneHome /> : <Landing />
}

export function Landing() {
  const { user, company, can } = useSession()
  const login = user?.username?.trim() ?? ''
  const name = user?.first_name?.trim() || (login ? login.charAt(0).toUpperCase() + login.slice(1) : '')
  // Only for the attention marks on the cards (the same request the figures dashboard makes, shared in cache). The server
  // sends only the rows this user may see.
  const home = useQuery({
    queryKey: ['/home', ''],
    queryFn: () => api<HomeData>('/home/', { allUnits: true }),
    refetchInterval: 60_000, refetchOnWindowFocus: true,
  })
  const feed = useLayoutFeed()
  const [arranging, setArranging] = useState(false)
  const { layout } = effectiveLayout(feed.data)
  const sections = layout
    .map((sec, i) => ({
      key: `${i}-${sec.label}`,
      label: sec.label,
      tone: toneOf(sec.label),
      cards: sec.items.map(cardFor).filter((c): c is Card => c !== null && (!c.list.perm || can(c.list.perm))),
    }))
    .filter((sec) => sec.cards.length)

  return (
    <div className="erp-landing lp mx-auto min-w-0 max-w-[1200px]">
      <header className="lp-head">
        <div className="min-w-0">
          <h1 className="lp-hello">Namaste{name ? `, ${name}` : ''}</h1>
          <p className="lp-date">{longDate(home.data?.today ?? localToday())}{company?.name ? ` · ${company.name}` : ''}</p>
        </div>
        <button type="button" onClick={() => setArranging(true)} className="lp-customise dash-focus"><RiLayoutGridLine className="size-4" aria-hidden="true" />Arrange my home screen</button>
      </header>
      {arranging && <ArrangeMyHome onClose={() => setArranging(false)} />}


      {feed.isLoading ? null : sections.length === 0 ? (
        <p className="lp-none">You have no screens yet. Ask the office to give you access.</p>
      ) : (
        sections.map((sec) => (
          <section key={sec.key} className={cn('lp-dept', sec.tone)} aria-label={sec.label}>
            <h2 className="lp-dept-title"><span className="lp-dept-dot" aria-hidden="true" />{sec.label}</h2>
            <ul className="lp-cards">
              {sec.cards.map((c) => <WorkCard key={c.code} work={c} can={can} alerts={c.watch && home.data ? home.data.attention.filter((a) => a.tone !== 'information' && c.watch!.includes(a.key)) : []} />)}
            </ul>
          </section>
        ))
      )}
    </div>
  )
}

function WorkCard({ work: w, can, alerts }: { work: Card; can: (p: string) => boolean; alerts: AttentionItem[] }) {
  const news = w.news.filter((a) => !a.perm || can(a.perm))
  // Something to look at: one small mark, red when anything is overdue, else amber. Nothing at all when all is well.
  const count = alerts.reduce((n, a) => n + a.count, 0)
  const tone = alerts.some((a) => a.tone === 'error') ? 'is-error' : 'is-warning'
  return (
    <li className="lp-row">
      <Link to={w.list.to} className="lp-row-main dash-focus" title={`${w.title} (${w.menuCode})`}>
        <span className="lp-row-icon" aria-hidden="true"><w.icon className="size-5" /></span>
        <span className="lp-row-title">{w.title}</span>
      </Link>
      {count > 0 && (
        <Link to={alerts[0]!.to} className={cn('lp-alert dash-focus', tone)} title={alerts.map((a) => `${a.label}: ${a.count}`).join('\n')}
          aria-label={`Needs attention: ${alerts.map((a) => `${a.label} ${a.count}`).join(', ')}`}>
          <RiErrorWarningFill className="size-4" aria-hidden="true" />{count}
        </Link>
      )}
      {news.length > 0
        ? news.map((a) => (
          <Link key={a.to} to={a.to} className="lp-new dash-focus" aria-label={a.label} title={a.label}>
            <RiAddLine className="size-5" aria-hidden="true" />
          </Link>
        ))
        : <RiArrowRightLine className="lp-row-go" aria-hidden="true" />}
    </li>
  )
}
