/**
 * Mobile App: not built yet. Shows the plan: a sketch of its home screen, then every feature in the order it will be
 * built. Features the client asked for are marked. No figures: nothing here is sample data.
 */
import {
  RiCalendarCheckLine, RiCameraLine, RiCheckLine, RiDashboardLine, RiDropLine, RiFileTextLine, RiMoonLine, RiNotification3Line,
  RiQrCodeLine, RiSmartphoneLine, RiCalendarLine, RiToolsLine, RiTruckLine, RiWebcamLine, RiWifiOffLine,
} from '@remixicon/react'
import type { CSSProperties } from 'react'
import type { App, IconType } from '../apps'
import { Panel, Pill } from './kit'

interface Feature { name: string; line: string; icon: IconType; asked?: boolean }
interface Phase { title: string; why: string; features: Feature[] }

const PHASES: Phase[] = [
  {
    title: 'Phase 1 · For owners',
    why: 'Mostly reading and one-tap answers on figures the ERP already has, so it can be in your hands first.',
    features: [
      { name: 'Dashboard', line: 'Sales against target, cash, overdue, rejection, what needs you. Each person sees what their rights allow; tap a figure to see who or what is behind it.', icon: RiDashboardLine, asked: true },
      { name: 'Approvals inbox', line: 'Work orders, purchase orders, customer material and held parts waiting on you, approved or refused in one tap.', icon: RiCalendarCheckLine },
      { name: 'Alerts', line: 'A payment late, customer parts near the 1-year GST limit, a lot on hold, stock below minimum. Only to the person who can act.', icon: RiNotification3Line },
      { name: 'Evening summary', line: 'One message at 7 pm: sales, collections, production, rejection and what is still open.', icon: RiMoonLine },
    ],
  },
  {
    title: 'Phase 2 · On the shop floor',
    why: 'Paper replaced at the gate, the line and despatch. PDI is a new report; the rest uses records the ERP keeps already.',
    features: [
      { name: 'Material check after the gate challan', line: 'The supervisor sees the challan lines, enters the counted quantity, marks short or damaged parts, takes photos, picks the rack and authorises. A mismatch reaches the customer the same day.', icon: RiTruckLine, asked: true },
      { name: 'PDI filled online', line: 'Pick the packing list and the item’s check sheet loads by itself. Each reading turns green or red against its limits. Photos and signature; the PDI report prints with the bill and can be emailed.', icon: RiFileTextLine, asked: true },
      { name: 'Shift schedule', line: 'Who works which shift and on which line, published to everyone’s phone. Swaps and leave asked for and approved in the app; the supervisor sees today’s roster and who has not turned up.', icon: RiCalendarLine, asked: true },
      { name: 'Output and rejection at the line', line: 'Pieces made and rejected, with the reason, entered where the work is done.', icon: RiToolsLine },
      { name: 'Photos at quality check', line: 'Photograph a defect; it stays with that lot.', icon: RiCameraLine },
    ],
  },
  {
    title: 'Phase 3 · Finding and proving',
    why: 'Needs labels printed and a few new habits on the floor.',
    features: [
      { name: 'QR labels on bins and lots', line: 'Scan a bin: whose parts, which challan, how old, quality result.', icon: RiQrCodeLine },
      { name: 'Tank and STP readings', line: 'Daily bath pH, concentration and temperature, and STP readings, against their limits.', icon: RiDropLine },
      { name: 'Despatch and delivery photos', line: 'The loaded vehicle and boxes at despatch; the signed copy at delivery.', icon: RiCameraLine },
    ],
  },
  {
    title: 'Phase 4 · Hanger efficiency, live',
    why: 'Comes with the cameras and the system that learns from them.',
    features: [
      { name: 'Hanger efficiency', line: 'A row loaded short or a part out of the tank before 5 minutes alerts the supervisor within seconds. Shift scores, the worst row, and who needs a word.', icon: RiWebcamLine, asked: true },
    ],
  },
]

const SKETCH = [['Sales today', '₹—'], ['Money due', '₹—'], ['Made today', '—'], ['Needs you', '—']] as const

export function MobilePreview(_: { app: App }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <Panel title="Home screen, as planned" icon={RiSmartphoneLine} bodyClassName="flex justify-center p-5">
          <div className="pv-phone w-[230px] rounded-[34px] p-2.5 ring-1 ring-inset ring-stroke-sub-300">
            <div className="overflow-hidden rounded-[26px] bg-bg-weak-50 ring-1 ring-inset ring-stroke-soft-200">
              <div className="mx-auto mt-2 h-1.5 w-16 rounded-full bg-stroke-sub-300" />
              <div className="px-4 pb-5 pt-4">
                <div className="text-paragraph-xs text-text-sub-600">Good morning</div>
                <div className="text-label-md text-text-strong-950">Your plant today</div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {SKETCH.map(([label, value]) => (
                    <div key={label} className="rounded-xl bg-bg-white-0 p-2.5 ring-1 ring-inset ring-stroke-soft-200">
                      <div className="text-[10px] text-text-sub-600">{label}</div>
                      <div className="text-label-md text-text-soft-400">{value}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-3 space-y-1.5">
                  {['3 approvals waiting', 'Your shift: Morning, Line 2', 'PDI due: 2 despatches'].map((t) => (
                    <div key={t} className="flex h-8 items-center rounded-lg bg-bg-white-0 px-2.5 text-[11px] text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">{t}</div>
                  ))}
                </div>
                <div className="pv-phone-cta mt-3 h-9 rounded-xl" />
              </div>
            </div>
          </div>
        </Panel>

        <Panel title="How it will be built" icon={RiCheckLine}>
          <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2">
            {[
              [RiSmartphoneLine, 'Android and iPhone', 'One app for both, with the same sign-in and rights as the ERP.'],
              [RiDashboardLine, 'Same figures as the ERP', 'It reads and writes the ERP’s own records, so nothing is entered twice.'],
              [RiNotification3Line, 'Notifications that arrive', 'Real phone notifications, on iPhone too.'],
              [RiWifiOffLine, 'Works with a weak signal', 'Entries on the shop floor are kept on the phone and sent when the signal returns.'],
            ].map(([Icon, title, line]) => {
              const I = Icon as IconType
              return (
                <li key={title as string} className="flex items-start gap-3 rounded-xl bg-bg-weak-50 p-3 ring-1 ring-inset ring-stroke-soft-200">
                  <span className="pv-tint-icon flex size-8 shrink-0 items-center justify-center rounded-lg"><I className="size-4" /></span>
                  <div className="min-w-0">
                    <div className="text-label-sm text-text-strong-950">{title as string}</div>
                    <div className="text-paragraph-xs text-text-sub-600">{line as string}</div>
                  </div>
                </li>
              )
            })}
          </ul>
          <p className="mt-4 flex items-center gap-2 text-paragraph-xs text-text-sub-600">
            <Pill tone="info">Your idea</Pill> marks the features you asked for.
          </p>
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {PHASES.map((p, i) => (
          <Panel key={p.title} title={p.title} icon={RiCheckLine} style={{ '--delay': `${i * 60}ms` } as CSSProperties}
            action={<Pill tone="muted">Planned</Pill>}>
            <p className="mb-3 text-paragraph-xs text-text-sub-600">{p.why}</p>
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {p.features.map((f) => (
                <li key={f.name} className="flex items-start gap-3">
                  <span className="pv-tint-icon flex size-8 shrink-0 items-center justify-center rounded-lg"><f.icon className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-label-sm text-text-strong-950">{f.name}{f.asked && <Pill tone="info">Your idea</Pill>}</div>
                    <div className="text-paragraph-xs text-text-sub-600">{f.line}</div>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        ))}
      </div>
    </div>
  )
}
