/**
 * The ERP's landing page: what this ERP is, how work moves through it, and every module the user may open.
 * It replaces the figures dashboard at "/". Nothing here is fetched: it is drawn from the menu and the user's rights,
 * so it opens at once and never shows a row of zeros.
 */
import { RiAddLine, RiArrowRightLine, RiArrowRightSLine, RiCommandLine, RiShoppingCart2Line } from '@remixicon/react'
import { Link } from 'react-router-dom'
import { useSession } from '../../auth/session'
import { useModules } from '../../components/Shell'
import { Reveal } from '../../components/motion'
import { ButtonLink, cn } from '../../components/ui'
import { today as localToday } from '../../format'
import { APPS, ErpIcon } from '../launcher/apps'
import { useIsPhone } from '../../platform/screen'
import { PhoneHome } from './PhoneHome'
import { GlobalSearch } from './search'
import { greeting, longDate } from './story'

const ERP = APPS.find((a) => a.key === 'erp')!

/** Home at "/": the phone version on phones, the landing page on tablets and computers. */
export function HomeScreen() {
  return useIsPhone() ? <PhoneHome /> : <Landing />
}

export function Landing() {
  const { user, company, can } = useSession()
  const modules = useModules()
  const login = user?.username?.trim() ?? ''
  const name = user?.first_name?.trim() || (login ? login.charAt(0).toUpperCase() + login.slice(1) : '')
  const screens = modules.reduce((n, m) => n + m.sections.reduce((k, s) => k + s.items.length, 0), 0)

  return (
    <div className="erp-landing mx-auto min-w-0 max-w-[1200px]">
      <div className="relative z-20 flex flex-wrap items-center gap-x-3 gap-y-3">
        <p className="text-paragraph-sm text-text-sub-600">{longDate(localToday())}</p>
        <div className="flex flex-[1_1_460px] flex-wrap items-center justify-end gap-2">
          <GlobalSearch className="min-w-[220px] flex-1 sm:max-w-[400px]" />
          {can('sales.add_customerorder') && <ButtonLink to="/sales/orders/new" icon={RiShoppingCart2Line}>New order</ButtonLink>}
          {can('sales.add_salesinvoice') && <ButtonLink tone="primary" to="/sales/invoices/new" icon={RiAddLine}>New bill</ButtonLink>}
        </div>
      </div>

      {/* Hero: what this is, for whom, and how much of it this user can reach. */}
      <Reveal>
        <section className="lp-hero mt-8" aria-labelledby="lp-title">
          <div className="lp-hero-glow" aria-hidden="true" />
          <div className="relative flex flex-wrap items-start justify-between gap-8">
            <div className="min-w-0 max-w-2xl">
              <p className="lp-eyebrow">
                <span className="lp-logo" aria-hidden="true"><ErpIcon className="size-5" /></span>
                {company?.name ? `${company.name} · ERP` : 'Hi-Tech ERP'}
              </p>
              <h1 id="lp-title" className="lp-title">{greeting(new Date().getHours())}{name ? `, ${name}` : ''}.</h1>
              <p className="lp-lead">
                Everything that runs the plant, in one place: from the challan at the gate, through production and quality,
                to the bill, the e-way bill and the books.
              </p>
            </div>
            <dl className="lp-stats">
              <div><dt>Modules</dt><dd>{modules.length}</dd></div>
              <div><dt>Screens for you</dt><dd>{screens}</dd></div>
              {company?.gstin && <div><dt>GSTIN</dt><dd className="lp-mono">{company.gstin}</dd></div>}
            </dl>
          </div>
          <p className="lp-tip">
            <RiCommandLine className="size-4 shrink-0" aria-hidden="true" />
            Press <kbd>⌘</kbd> <kbd>K</kbd> to jump to any screen by its name or old menu code.
          </p>
        </section>
      </Reveal>

      {/* How work moves: the six stages of the plant, left to right. */}
      <Reveal index={1}>
        <section className="mt-10" aria-labelledby="lp-flow">
          <h2 id="lp-flow" className="lp-h2">How work moves</h2>
          <p className="lp-sub">Each stage hands its work to the next, so nothing is entered twice.</p>
          <ol className="lp-flow">
            {ERP.areas.map((a, i) => {
              const ok = !a.perm || can(a.perm)
              const body = (
                <>
                  <span className="lp-flow-num" aria-hidden="true">{i + 1}</span>
                  <span className="lp-flow-icon" aria-hidden="true"><a.icon className="size-5" /></span>
                  <span className="block text-label-sm text-text-strong-950">{a.label}</span>
                  <span className="block text-paragraph-sm text-text-sub-600">{a.line}</span>
                </>
              )
              return (
                <li key={a.label} className="lp-flow-step">
                  {ok && a.to
                    ? <Link to={a.to} className="lp-flow-card dash-focus">{body}</Link>
                    : <div className="lp-flow-card is-locked" title="Not in your rights">{body}</div>}
                  {i < ERP.areas.length - 1 && <RiArrowRightLine className="lp-flow-arrow" aria-hidden="true" />}
                </li>
              )
            })}
          </ol>
        </section>
      </Reveal>

      {/* Every module this user may open, with its first screens. */}
      <Reveal index={2}>
        <section className="mt-10" aria-labelledby="lp-mods">
          <h2 id="lp-mods" className="lp-h2">Modules</h2>
          <p className="lp-sub">Open a module from here or from the buttons at the foot of the menu.</p>
          {modules.length === 0 ? (
            <p className="dash-card mt-4 text-paragraph-md text-text-sub-600">No screens are in your rights yet. Ask the administrator for access to the screens you use.</p>
          ) : (
            <ul className="lp-mod-grid">
              {modules.map((m) => {
                const items = m.sections.flatMap((s) => s.items)
                const first = items[0]
                return (
                  <li key={m.label} className="lp-mod">
                    <Link to={first.path} className="lp-mod-head dash-focus group">
                      <span className="lp-mod-icon" aria-hidden="true"><m.icon className="size-5" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-label-md text-text-strong-950">{m.label}</span>
                        <span className="block text-paragraph-xs text-text-sub-600">
                          {items.length} {items.length === 1 ? 'screen' : 'screens'} · {m.sections.map((s) => s.label).slice(0, 3).join(', ')}
                        </span>
                      </span>
                      <RiArrowRightSLine className="size-5 shrink-0 text-text-soft-400 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
                    </Link>
                    <ul className="lp-mod-links">
                      {items.slice(0, 4).map((it) => (
                        <li key={it.code}>
                          <Link to={it.path} className={cn('lp-mod-link dash-focus')}>
                            <it.icon className="size-4 shrink-0 text-text-soft-400" aria-hidden="true" />
                            <span className="truncate">{it.label}</span>
                          </Link>
                        </li>
                      ))}
                      {items.length > 4 && (
                        <li><Link to={first.path} className="lp-mod-more dash-focus">and {items.length - 4} more</Link></li>
                      )}
                    </ul>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </Reveal>
    </div>
  )
}
