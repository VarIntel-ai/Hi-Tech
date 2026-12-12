/** Mobile App: not built yet. Shows what it is planned to do, with a phone sketch of its home screen. No figures. */
import { RiCheckLine, RiSmartphoneLine } from '@remixicon/react'
import type { App } from '../apps'
import { Panel, Pill } from './kit'

const SKETCH = [
  ['Sales today', '₹—'], ['Money due', '₹—'], ['Made today', '—'], ['Needs you', '—'],
] as const

export function MobilePreview({ app }: { app: App }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
      <Panel title="The home screen, as planned" icon={RiSmartphoneLine} bodyClassName="flex justify-center p-5">
        <div className="pv-phone w-[240px] rounded-[34px] p-2.5 ring-1 ring-inset ring-stroke-sub-300">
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
                {[0, 1, 2].map((i) => <div key={i} className="h-8 rounded-lg bg-bg-white-0 ring-1 ring-inset ring-stroke-soft-200" />)}
              </div>
              <div className="pv-phone-cta mt-3 h-9 rounded-xl" />
            </div>
          </div>
        </div>
      </Panel>

      <Panel title="What it will do" icon={RiCheckLine} action={<Pill tone="muted">Planned</Pill>}>
        <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2">
          {app.areas.map((a) => {
            const Icon = a.icon
            return (
              <li key={a.label} className="flex items-start gap-3 rounded-xl bg-bg-weak-50 p-3 ring-1 ring-inset ring-stroke-soft-200">
                <span className="pv-tint-icon flex size-8 shrink-0 items-center justify-center rounded-lg"><Icon className="size-4" /></span>
                <div className="min-w-0">
                  <div className="text-label-sm text-text-strong-950">{a.label}</div>
                  <div className="text-paragraph-xs text-text-sub-600">{a.line}</div>
                </div>
              </li>
            )
          })}
        </ul>
        <p className="mt-4 text-paragraph-sm text-text-sub-600">
          For Android and iPhone, with the same sign-in as the ERP. Each person sees only what their rights allow.
        </p>
      </Panel>
    </div>
  )
}
