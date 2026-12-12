/** Website preview: the company's own site, enquiries from it landing in the ERP, and who visited. Sample data. */
import { RiArrowRightUpLine, RiEditLine, RiGlobalLine, RiInboxLine, RiPagesLine, RiSearchEyeLine, RiUserReceivedLine } from '@remixicon/react'
import { Panel, Pill, Stat } from './kit'

const PAGES = [
  ['Home', 'Updated 3 days ago', 'Live'],
  ['Services & finishes', 'Zinc, nickel, chrome, passivation', 'Live'],
  ['Our plant', '12 photos · capacity and line details', 'Live'],
  ['Certificates', 'ISO 9001 · IATF 16949', 'Live'],
  ['Contact us', 'Map, phone and enquiry form', 'Live'],
  ['Careers', 'Draft, not published yet', 'Draft'],
] as const

const ENQUIRIES = [
  { who: 'Sharma Auto Components, Pune', what: 'Zinc plating, 20,000 brackets a month', when: 'Today 10:42', state: 'New' },
  { who: 'Metro Fasteners, Faridabad', what: 'Trivalent passivation on bolts, sample first', when: 'Yesterday', state: 'Quoted' },
  { who: 'Apex Engineering, Rajkot', what: 'Nickel-chrome on handles, price per piece', when: '10 Dec', state: 'Called' },
  { who: 'Gupta Electricals, Delhi', what: 'Tin plating on copper lugs', when: '8 Dec', state: 'Order' },
] as const

const SOURCES = [['Google search', 58], ['IndiaMART link', 21], ['Typed the address', 14], ['LinkedIn', 7]] as const

const STATE_TONE = { New: 'info', Quoted: 'warn', Called: 'muted', Order: 'good' } as const

export function WebsitePreview() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Visitors this month" value={1284} icon={RiSearchEyeLine} sub="▲ 18% on last month" tone="good" />
        <Stat label="Enquiries this month" value={23} icon={RiInboxLine} sub="4 new, not yet answered" tone="warn" delay={60} />
        <Stat label="Turned into orders" value={5} icon={RiUserReceivedLine} sub="₹6.8 lakh of new business" tone="good" delay={120} />
        <Stat label="Pages live" value={5} suffix=" of 6" icon={RiPagesLine} sub="Careers page is still a draft" delay={180} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Panel title="Your website" icon={RiGlobalLine} action={<Pill tone="good">Online</Pill>} bodyClassName="p-3">
          <div className="overflow-hidden rounded-xl ring-1 ring-inset ring-stroke-soft-200">
            <div className="flex items-center gap-1.5 border-b border-stroke-soft-200 bg-bg-weak-50 px-3 py-2">
              {[0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-stroke-sub-300" />)}
              <span className="ml-2 flex-1 truncate rounded-md bg-bg-white-0 px-2 py-0.5 text-paragraph-xs text-text-sub-600">www.yourplant.in</span>
            </div>
            <div className="pv-web-hero px-5 py-6">
              <div className="text-label-xs uppercase tracking-wider text-text-sub-600">Electroplating since 1998</div>
              <div className="mt-1 text-title-h6 text-text-strong-950">Zinc, nickel and chrome plating for auto parts</div>
              <div className="mt-1 text-paragraph-sm text-text-sub-600">5 lakh pieces a month · IATF 16949 approved</div>
              <span className="mt-3 inline-flex rounded-lg bg-primary-base px-3 py-1.5 text-label-sm text-static-white">Send an enquiry</span>
            </div>
            <div className="grid grid-cols-3 gap-2 p-3">
              {['Zinc plating', 'Nickel-chrome', 'Passivation'].map((s) => (
                <div key={s} className="rounded-lg bg-bg-weak-50 p-2 text-center text-label-xs text-text-strong-950">
                  <div className="pv-web-pic mb-1.5 h-10 rounded-md" />{s}
                </div>
              ))}
            </div>
          </div>
        </Panel>

        <Panel title="Pages" icon={RiPagesLine} action={<span className="inline-flex items-center gap-1 text-paragraph-xs text-text-sub-600"><RiEditLine className="size-3.5" /> Edit any page yourself</span>}>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {PAGES.map(([name, line, state]) => (
              <li key={name} className="flex items-center gap-3 rounded-lg px-1 py-1">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-label-sm text-text-strong-950">{name}</div>
                  <div className="truncate text-paragraph-xs text-text-sub-600">{line}</div>
                </div>
                <Pill tone={state === 'Live' ? 'good' : 'muted'}>{state}</Pill>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel title="Enquiries from the website" icon={RiInboxLine} action={<span className="text-paragraph-xs text-text-sub-600">Each one becomes a lead in the ERP</span>}>
          <ul className="m-0 flex list-none flex-col divide-y divide-stroke-soft-200 p-0">
            {ENQUIRIES.map((e) => (
              <li key={e.who} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-label-sm text-text-strong-950">{e.who}</div>
                  <div className="truncate text-paragraph-xs text-text-sub-600">{e.what}</div>
                </div>
                <span className="hidden text-paragraph-xs text-text-soft-400 sm:block">{e.when}</span>
                <Pill tone={STATE_TONE[e.state]}>{e.state}</Pill>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Where visitors came from" icon={RiArrowRightUpLine}>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {SOURCES.map(([name, pct]) => (
              <li key={name}>
                <div className="flex justify-between text-paragraph-sm"><span className="text-text-strong-950">{name}</span><span className="tabular-nums text-text-sub-600">{pct}%</span></div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-soft-200"><div className="pv-web-bar h-full rounded-full" style={{ width: `${pct}%` }} /></div>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  )
}
