/** Surveillance preview: hanger loading against capacity, the effluent / sewage treatment plant, and theft alerts. */
import {
  RiAlarmWarningLine, RiCheckLine, RiErrorWarningLine, RiMailSendLine, RiNotification3Line, RiShieldKeyholeLine,
  RiSmartphoneLine, RiWaterFlashLine, RiWebcamLine,
} from '@remixicon/react'
import { type CSSProperties } from 'react'
import { cn } from '../../../components/ui'
import { Panel, Pill, Stat, useTicker } from './kit'

const CAPACITY = 10
const HANGERS = [10, 9, 10, 8, 10, 7, 4, 10, 9, 10, 3, 9] // parts on each hanger in the last round

const STAGES = ['Collection', 'Equalisation', 'Dosing', 'Clarifier', 'Filter', 'Treated water']
const TANKS = [['Equalisation tank', 72], ['Clarifier', 58], ['Sludge tank', 81], ['Treated water', 44]] as const
// value, limit (upper), unit; pH has a band
const READINGS = [
  { name: 'pH', value: 7.4, low: 6.5, high: 8.5, unit: '' },
  { name: 'Total suspended solids', value: 42, high: 100, unit: 'mg/L' },
  { name: 'COD', value: 180, high: 250, unit: 'mg/L' },
  { name: 'BOD', value: 27, high: 30, unit: 'mg/L' },
  { name: 'Hexavalent chromium', value: 0.04, high: 0.1, unit: 'mg/L' },
  { name: 'Zinc', value: 1.2, high: 5, unit: 'mg/L' },
]
const CAMERAS = ['Main gate', 'Raw material store', 'Scrap yard', 'Despatch bay']
const EVENTS = [
  { time: '02:14', what: 'Person in the scrap yard after hours', where: 'Scrap yard camera', level: 'bad', sent: ['Email', 'SMS', 'App'] },
  { time: '01:47', what: 'Truck left the gate without a gate pass', where: 'Main gate camera', level: 'bad', sent: ['Email', 'App'] },
  { time: '23:05', what: 'Store door open for 12 minutes', where: 'Raw material store', level: 'warn', sent: ['App'] },
  { time: '20:00', what: 'Night watch started: 4 cameras armed', where: 'System', level: 'info', sent: [] },
] as const

export function SurveillancePreview() {
  const tick = useTicker(1500)
  const scanning = tick % HANGERS.length
  const avg = Math.round((HANGERS.reduce((a, b) => a + b, 0) / (HANGERS.length * CAPACITY)) * 100)
  const under = HANGERS.filter((h) => h / CAPACITY < 0.7).length

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Hanger loading today" value={avg} suffix="%" icon={RiWebcamLine} sub="Target 90% of capacity" tone="warn" />
        <Stat label="Under-loaded hangers" value={under} icon={RiErrorWarningLine} sub="About 13 parts of space lost a round" tone="bad" delay={60} />
        <Stat label="Effluent readings in limit" value={5} suffix=" of 6" icon={RiWaterFlashLine} sub="BOD is close to its limit" tone="warn" delay={120} />
        <Stat label="Theft & intrusion alerts" value={2} icon={RiShieldKeyholeLine} sub="Last night, both emailed" tone="bad" delay={180} />
      </div>

      {/* Hangers */}
      <Panel title="Plating line hangers: parts loaded against capacity" icon={RiWebcamLine}
        action={<span className="text-paragraph-xs text-text-sub-600">Each hanger holds {CAPACITY} parts</span>}>
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-12">
          {HANGERS.map((n, i) => {
            const low = n / CAPACITY < 0.7
            return (
              <div key={i} className={cn('pv-hanger relative rounded-xl p-2.5 text-center ring-1 ring-inset', low ? 'pv-hanger-low' : 'ring-stroke-soft-200', i === scanning && 'pv-hanger-scan')}
                title={`Hanger H-${String(i + 1).padStart(2, '0')}: ${n} of ${CAPACITY} parts`}>
                <div className="text-label-xs text-text-sub-600">H-{String(i + 1).padStart(2, '0')}</div>
                <div className="pv-hook mx-auto my-1.5" aria-hidden />
                <div className="mx-auto grid w-fit grid-cols-2 gap-1" aria-hidden>
                  {Array.from({ length: CAPACITY }, (_, k) => (
                    <span key={k} className={cn('pv-slot size-2.5 rounded-sm', k < n ? (low ? 'pv-slot-low' : 'pv-slot-on') : 'pv-slot-off')}
                      style={{ '--delay': `${i * 40 + k * 25}ms` } as CSSProperties} />
                  ))}
                </div>
                <div className={cn('mt-2 text-label-sm tabular-nums', low ? 'text-warning-base' : 'text-text-strong-950')}>{n}/{CAPACITY}</div>
              </div>
            )
          })}
        </div>
        <div className="mt-4 flex flex-wrap items-start gap-3 rounded-xl bg-warning-lighter/60 px-3 py-2.5 text-paragraph-sm text-text-strong-950">
          <RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-warning-base" />
          <span className="flex-1">H-07 and H-11 went into the tank with only 4 and 3 parts this shift (capacity 10). The camera noted it on 12 rounds;
            the line supervisor got an email with the photos.</span>
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* Effluent / sewage treatment plant */}
        <Panel title="Effluent & sewage treatment plant" icon={RiWaterFlashLine} action={<span className="pv-live">Live</span>}>
          <div className="pv-flow flex items-center gap-1 overflow-x-auto pb-2">
            {STAGES.map((s, i) => (
              <div key={s} className="flex items-center gap-1">
                <span className="whitespace-nowrap rounded-lg bg-bg-weak-50 px-2.5 py-1.5 text-label-xs text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">{s}</span>
                {i < STAGES.length - 1 && <span className="pv-pipe" aria-hidden />}
              </div>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {TANKS.map(([name, level]) => (
              <div key={name} className="text-center" title={`${name}: ${level}% full`}>
                <div className="pv-tank relative mx-auto h-28 w-16 overflow-hidden rounded-xl ring-1 ring-inset ring-stroke-sub-300">
                  <div className="pv-water absolute inset-x-0 bottom-0" style={{ height: `${level}%` } as CSSProperties} />
                  <span className="absolute inset-x-0 top-2 text-label-xs tabular-nums text-text-strong-950">{level}%</span>
                </div>
                <div className="mt-1.5 text-paragraph-xs text-text-sub-600">{name}</div>
              </div>
            ))}
          </div>
          <ul className="m-0 mt-4 flex list-none flex-col gap-2.5 p-0">
            {READINGS.map((r) => {
              const share = Math.min(1, r.value / r.high)
              // pH must stay inside its band; the others only have an upper limit
              const near = r.low !== undefined ? r.value < r.low + 0.3 || r.value > r.high - 0.3 : share >= 0.85
              const band = r.low !== undefined ? `${r.low}–${r.high}` : `max ${r.high}`
              return (
                <li key={r.name} title={`${r.name}: ${r.value} ${r.unit} (limit ${band} ${r.unit})`}>
                  <div className="mb-1 flex items-baseline justify-between gap-2 text-paragraph-xs">
                    <span className="text-text-sub-600">{r.name}</span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums text-text-strong-950">{r.value} {r.unit}</span>
                      <span className="text-text-soft-400">limit {band}</span>
                      {near ? <Pill tone="warn">near limit</Pill> : <Pill tone="good"><RiCheckLine className="size-3" />ok</Pill>}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-bg-weak-50">
                    <div className={cn('pv-hbar h-1.5 rounded-full', near && 'pv-hbar-warn')} style={{ width: `${(r.low !== undefined ? r.value / 14 : share) * 100}%` }} />
                  </div>
                </li>
              )
            })}
          </ul>
        </Panel>

        {/* Theft */}
        <div className="flex flex-col gap-4">
          <Panel title="Theft & intrusion cameras" icon={RiShieldKeyholeLine} action={<Pill tone="info">Night watch on</Pill>}>
            <div className="grid grid-cols-2 gap-2">
              {CAMERAS.map((c, i) => (
                <div key={c} className="pv-cam relative aspect-video overflow-hidden rounded-lg">
                  <span className="pv-scan" aria-hidden />
                  {i === 2 && <span className="pv-detect" aria-label="Person detected"><span>Person 94%</span></span>}
                  <span className="absolute left-1.5 top-1.5 flex items-center gap-1 text-[10px] font-medium text-white/90"><span className="pv-rec" />REC</span>
                  <span className="absolute bottom-1.5 left-1.5 text-[10px] text-white/90">{c}</span>
                  <span className="absolute bottom-1.5 right-1.5 text-[10px] tabular-nums text-white/70">02:14:{String(5 + (tick % 50)).padStart(2, '0')}</span>
                </div>
              ))}
            </div>
          </Panel>
          <Panel title="Alerts sent" icon={RiAlarmWarningLine} bodyClassName="p-2">
            <ul className="m-0 list-none p-0">
              {EVENTS.map((e, i) => (
                <li key={e.time} className={cn('flex items-start gap-3 rounded-xl px-2 py-2.5', i === 0 && 'pv-alert')}>
                  <span className="w-10 pt-0.5 text-label-xs tabular-nums text-text-sub-600">{e.time}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-label-sm text-text-strong-950">{e.what}</span>
                    <span className="block text-paragraph-xs text-text-sub-600">{e.where}</span>
                    {e.sent.length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1.5">
                        {e.sent.map((s) => (
                          <span key={s} className="inline-flex items-center gap-1 rounded-md bg-bg-weak-50 px-1.5 py-0.5 text-[11px] text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">
                            {s === 'Email' ? <RiMailSendLine className="size-3" /> : s === 'SMS' ? <RiSmartphoneLine className="size-3" /> : <RiNotification3Line className="size-3" />} {s} sent
                          </span>
                        ))}
                      </span>
                    )}
                  </span>
                  <Pill tone={e.level === 'bad' ? 'bad' : e.level === 'warn' ? 'warn' : 'muted'}>{e.level === 'bad' ? 'Alert' : e.level === 'warn' ? 'Check' : 'Info'}</Pill>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  )
}
