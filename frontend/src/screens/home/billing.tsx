/**
 * The billing desk: the home screen of the person who makes the bills.
 *
 * Read top to bottom it answers the three questions of a billing day. What is waiting for me (packed goods with no
 * bill, bills saved but not finished, e-invoices that failed, bills that still need an e-way bill), each a large tile
 * that opens the screen where it is done. How much have I billed (today, the month, the last two weeks as bars).
 * And what went out last (the latest bills with their e-invoice and e-way bill state), so a missing IRN is seen
 * before the truck leaves.
 */
import {
  RiAddLine, RiAlertFill, RiArrowRightSLine, RiCheckboxCircleFill, RiDraftLine, RiFileWarningLine, RiInboxUnarchiveLine,
  RiTimeFill, RiTruckLine, type RemixiconComponentType,
} from '@remixicon/react'
import { Link } from 'react-router-dom'
import { ButtonLink, cn } from '../../components/ui'
import { useHomeCan } from './access'
import { DayBars } from './pieces'
import { PlainRow, Section, Stat, useMayOpen, useShowAll } from './shared'
import { num, onDay, plural, rupees, shortDate, shortRupees, tipDate, whole } from './story'
import type { BillingSection } from './types'
import { UnitTag } from '../../components/UnitTag'

type Tone = 'over' | 'warn' | 'calm' | 'good'

const TONE_COLOR: Record<Tone, string> = {
  over: 'var(--dash-over)',
  warn: 'var(--dash-warn)',
  calm: 'var(--dash-mark)',
  good: 'var(--success-base)',
}

interface Tile {
  key: string
  icon: RemixiconComponentType
  label: string
  count: number
  line: string
  tone: Tone
  to: string
  cta: string
}

/** The work waiting for the billing desk, as tiles. A tile with nothing in it turns green and says so. */
function queueTiles(b: BillingSection): Tile[] {
  const tiles: Tile[] = [
    {
      key: 'packed', icon: RiInboxUnarchiveLine, label: 'Packed, not billed', count: b.packed.count, to: '/despatch/autopack', cta: 'Make bills',
      tone: b.packed.count ? 'calm' : 'good',
      line: b.packed.count ? `${plural(b.packed.count, 'packing list', 'packing lists')} for ${plural(b.packed.customers, 'customer', 'customers')}` : 'Everything packed is billed',
    },
    {
      key: 'drafts', icon: RiDraftLine, label: 'Bills not finished', count: b.drafts.count, to: '/sales/invoices?status=D', cta: 'Finish them',
      tone: b.drafts.count ? 'warn' : 'good',
      line: b.drafts.count ? 'Saved as draft, not yet posted' : 'No half-done bills',
    },
  ]
  if (b.einvoice) {
    const { failed, waiting, late, done_today } = b.einvoice
    tiles.push({
      key: 'einvoice', icon: RiFileWarningLine, label: failed ? 'E-invoices failed' : 'E-invoices waiting', count: failed || waiting,
      to: failed ? '/gst/einvoices?status=FAILED' : '/gst/einvoices?status=PENDING', cta: failed ? 'Fix and retry' : 'Open queue',
      tone: failed || late ? 'over' : waiting ? 'warn' : 'good',
      line: failed ? `The portal refused ${failed === 1 ? 'it' : 'them'}${waiting ? ` · ${whole(waiting)} more waiting` : ''}`
        : late ? `${whole(late)} waiting over an hour` : waiting ? 'Being sent to the portal' : `${plural(done_today, 'IRN', 'IRNs')} made today`,
    })
  }
  if (b.ewb_missing !== undefined) {
    tiles.push({
      key: 'ewb', icon: RiTruckLine, label: 'Need an e-way bill', count: b.ewb_missing, to: '/sales/invoices?ewb=missing', cta: 'Make e-way bills',
      tone: b.ewb_missing ? 'warn' : 'good',
      line: b.ewb_missing ? 'Bills of the last 7 days without one' : 'Every bill of the week has one',
    })
  }
  return tiles
}

function QueueTile({ t }: { t: Tile }) {
  const may = useMayOpen()
  const Icon = t.count ? t.icon : RiCheckboxCircleFill
  const color = TONE_COLOR[t.tone]
  const body = (
    <>
      <span className="flex items-center justify-between gap-3">
        <span className="bill-tile-icon" style={{ color, background: `color-mix(in srgb, ${color} 12%, transparent)` }}>
          <Icon className="size-5" aria-hidden="true" />
        </span>
        {t.count > 0 && may(t.to) && (
          <span className="bill-tile-cta">{t.cta}<RiArrowRightSLine className="size-4" aria-hidden="true" /></span>
        )}
      </span>
      <span className="mt-4 block text-paragraph-sm text-text-sub-600">{t.label}</span>
      <span className={cn('bill-tile-count', !t.count && 'is-zero')}>{whole(t.count)}</span>
      <span className="mt-1 block text-paragraph-sm text-text-sub-600">{t.line}</span>
      <span className="bill-tile-bar" style={{ background: t.count ? color : 'transparent' }} aria-hidden="true" />
    </>
  )
  return may(t.to)
    ? <Link to={t.to} className="bill-tile dash-focus" data-tone={t.tone}>{body}</Link>
    : <PlainRow className="bill-tile" to={t.to}>{body}</PlainRow>
}

/** The state of a bill's e-invoice and e-way bill, as two small labels. */
function BillState({ einvoice, ewb, jobWork }: { einvoice: string | null; ewb: boolean; jobWork: boolean }) {
  const irn = einvoice === 'GENERATED' ? { tone: 'good' as Tone, text: 'IRN' } : einvoice === 'FAILED' ? { tone: 'over' as Tone, text: 'IRN failed' }
    : einvoice === 'PENDING' ? { tone: 'warn' as Tone, text: 'IRN waiting' } : null
  return (
    <span className="flex flex-wrap justify-end gap-1.5">
      {irn && <Chip tone={irn.tone}>{irn.text}</Chip>}
      {ewb ? <Chip tone="good">E-way</Chip> : jobWork || einvoice ? <Chip tone="warn">No e-way</Chip> : null}
    </span>
  )
}

function Chip({ tone, children }: { tone: Tone; children: string }) {
  const Icon = tone === 'good' ? RiCheckboxCircleFill : tone === 'over' ? RiAlertFill : RiTimeFill
  return (
    <span className="bill-chip">
      <Icon className="size-3.5 shrink-0" style={{ color: TONE_COLOR[tone] }} aria-hidden="true" />
      {children}
    </span>
  )
}

export function BillingDesk({ b, today }: { b: BillingSection; today: string }) {
  const can = useHomeCan()
  const may = useMayOpen()
  const tiles = queueTiles(b)
  const waiting = tiles.filter((t) => t.count > 0 && t.tone !== 'good').length
  const days = b.daily.map((x) => ({ date: x.date, value: num(x.value), note: plural(x.count, 'bill', 'bills') }))
  const todayValue = num(b.today.value)
  const drafts = useShowAll(b.drafts.rows, 4)
  const packed = useShowAll(b.packed.rows, 4)
  const mayBill = may('/sales/invoices')

  return (
    <div className="dash-stack">
      <Section title="Billing desk" note={waiting ? `${plural(waiting, 'thing', 'things')} waiting` : 'all clear'}>
        <div className="bill-tiles">
          {tiles.map((t) => <QueueTile key={t.key} t={t} />)}
        </div>
      </Section>

      <div className="dash-row">
        <section className="dash-span-8 grid" aria-label="Bills made">
          <div className="dash-card flex flex-col">
            <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-5">
              <div className="min-w-0">
                <p className="text-paragraph-sm text-text-sub-600">Billed today</p>
                <p className="dash-figure mt-1" title={rupees(todayValue)}>{shortRupees(todayValue)}</p>
                <p className="mt-2 text-paragraph-sm text-text-sub-600">
                  {b.today.count
                    ? <>{plural(b.today.count, 'bill', 'bills')}{b.today.mine ? <> · <span className="font-medium text-text-strong-950">{whole(b.today.mine)} by you</span></> : null}</>
                    : b.last_day ? `No bills yet today. ${onDay(b.last_day.date, today)}: ${plural(b.last_day.count, 'bill', 'bills')}, ${shortRupees(num(b.last_day.value))}` : 'No bills yet today'}
                </p>
              </div>
              <dl className="flex gap-10">
                <Stat label="This month" value={shortRupees(num(b.month.value))} title={rupees(num(b.month.value))}>{plural(b.month.count, 'bill', 'bills')}</Stat>
                <Stat label="Average bill" value={b.month.count ? shortRupees(num(b.month.value) / b.month.count) : '—'} />
              </dl>
            </div>
            <DayBars className="mt-auto pt-8" height={110} days={days} todayIso={today} format={rupees} caption={`Bills each day, last ${days.length} days`} />
          </div>
        </section>

        <section className="dash-span-4 grid" aria-labelledby="bill-next">
          <div className="dash-card dash-card-list flex flex-col">
            <h2 id="bill-next" className="dash-h3 mb-2">Pick up where you left off</h2>
            {b.drafts.rows.length === 0 && b.packed.rows.length === 0 && (
              <p className="flex items-start gap-2 py-3 text-paragraph-sm text-text-sub-600">
                <RiCheckboxCircleFill className="mt-0.5 size-[18px] shrink-0" style={{ color: 'var(--success-base)' }} aria-hidden="true" />
                Nothing half-done and nothing packed waiting. New bills start with the button below.
              </p>
            )}
            {b.drafts.rows.length > 0 && (
              <>
                <ul id={drafts.id} className="dash-list">
                  {drafts.shown.map((r) => {
                    const row = (
                      <>
                        <RiDraftLine className="mt-0.5 size-[18px] shrink-0" style={{ color: 'var(--dash-warn)' }} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-paragraph-sm font-medium text-text-strong-950">{r.party}</span>
                          <span className="block text-paragraph-sm text-text-sub-600">Draft<UnitTag row={r} className="ml-1.5" /> · {shortDate(r.date)}</span>
                        </span>
                        <span className="text-paragraph-sm tabular-nums text-text-strong-950">{shortRupees(num(r.value))}</span>
                      </>
                    )
                    return (
                      <li key={`d${r.id}`}>
                        {mayBill
                          ? <Link to={`/sales/invoices/${r.id}`} className="dash-rowlink dash-focus flex items-start gap-3 py-2.5" title={`Open the draft bill for ${r.party}`}>{row}</Link>
                          : <PlainRow className="flex items-start gap-3 py-2.5">{row}</PlainRow>}
                      </li>
                    )
                  })}
                </ul>
                {drafts.toggle}
              </>
            )}
            {b.packed.rows.length > 0 && (
              <>
                <ul id={packed.id} className={cn('dash-list', b.drafts.rows.length > 0 && 'mt-1 border-t border-[var(--dash-line)]')}>
                  {packed.shown.map((r) => {
                    const row = (
                      <>
                        <RiInboxUnarchiveLine className="mt-0.5 size-[18px] shrink-0" style={{ color: 'var(--dash-mark)' }} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-paragraph-sm font-medium text-text-strong-950">{r.party}</span>
                          <span className="block text-paragraph-sm text-text-sub-600">Packed {r.number}<UnitTag row={r} className="ml-1.5" /> · {shortDate(r.date)} · {plural(r.lines, 'line', 'lines')}</span>
                        </span>
                        <RiArrowRightSLine className="dash-chevron mt-0.5 size-[18px] shrink-0 text-text-soft-400" aria-hidden="true" />
                      </>
                    )
                    return (
                      <li key={`p${r.id}`}>
                        {may('/despatch/autopack')
                          ? <Link to="/despatch/autopack" className="dash-rowlink dash-focus flex items-start gap-3 py-2.5" title={`Bill packing list ${r.number} for ${r.party}`}>{row}</Link>
                          : <PlainRow className="flex items-start gap-3 py-2.5">{row}</PlainRow>}
                      </li>
                    )
                  })}
                </ul>
                {packed.toggle}
              </>
            )}
            {can('sales.add_salesinvoice') && (
              <div className="mt-auto pt-4">
                <ButtonLink tone="primary" to="/sales/invoices/new" icon={RiAddLine} className="w-full justify-center">New bill</ButtonLink>
              </div>
            )}
          </div>
        </section>
      </div>

      {b.recent.length > 0 && (
        <Section title="Latest bills" to="/sales/invoices" link="All bills">
          <div className="dash-card dash-card-list">
            <ul className="dash-list">
              {b.recent.map((r) => {
                const row = (
                  <>
                    <span className="bill-row-main min-w-0 flex-1">
                      <span className="block truncate text-paragraph-sm font-medium text-text-strong-950">{r.party}</span>
                      <span className="block truncate text-paragraph-sm text-text-sub-600"><span className="bill-no">{r.number}</span><UnitTag row={r} className="ml-1.5" /> · {tipDate(r.date)}{r.job_work ? ' · Job work' : ''}</span>
                    </span>
                    <span className="bill-row-state"><BillState einvoice={r.einvoice} ewb={r.ewb} jobWork={r.job_work} /></span>
                    <span className="bill-row-value text-right text-paragraph-sm font-medium tabular-nums text-text-strong-950" title={rupees(num(r.value))}>{shortRupees(num(r.value))}</span>
                  </>
                )
                return (
                  <li key={r.id}>
                    {mayBill
                      ? <Link to={`/sales/invoices/${r.id}`} className="bill-row dash-rowlink dash-focus">{row}</Link>
                      : <PlainRow className="bill-row">{row}</PlainRow>}
                  </li>
                )
              })}
            </ul>
          </div>
        </Section>
      )}
    </div>
  )
}
