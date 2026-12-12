/** STP Plant preview: the treatment plant stage by stage, tank levels and water readings against their limits. Sample data. */
import { RiAlarmWarningLine, RiCheckLine, RiDashboardLine, RiDropLine, RiFileTextLine, RiWaterFlashLine } from '@remixicon/react'
import { type CSSProperties } from 'react'
import { cn } from '../../../components/ui'
import { Panel, Pill, Stat } from './kit'

const STAGES = ['Collection', 'Screening', 'Equalisation', 'Aeration', 'Clarifier', 'Filter', 'Treated water']
const TANKS = [['Equalisation tank', 72], ['Aeration tank', 64], ['Clarifier', 58], ['Sludge tank', 81], ['Treated water', 44]] as const
// value, limit (upper), unit; pH has a band
export const STP_READINGS = [
  { name: 'pH', value: 7.4, low: 6.5, high: 8.5, unit: '' },
  { name: 'Total suspended solids', value: 42, high: 100, unit: 'mg/L' },
  { name: 'BOD', value: 27, high: 30, unit: 'mg/L' },
  { name: 'COD', value: 180, high: 250, unit: 'mg/L' },
  { name: 'Oil & grease', value: 4, high: 10, unit: 'mg/L' },
  { name: 'Ammonical nitrogen', value: 22, high: 50, unit: 'mg/L' },
]
const LOG = [
  ['10:30', 'BOD 27 mg/L, close to its limit of 30', 'warn'],
  ['08:00', 'Daily reading sent to the pollution board log', 'info'],
  ['06:15', 'Aeration blower 2 restarted after 9 minutes', 'warn'],
] as const

export function StpPreview() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Plant status" value={7} suffix=" of 7 stages" icon={RiDashboardLine} sub="All stages running" tone="good" />
        <Stat label="Readings within limit" value={5} suffix=" of 6" icon={RiWaterFlashLine} sub="BOD is close to its limit" tone="warn" delay={60} />
        <Stat label="Water treated today" value={186} suffix=" kL" icon={RiDropLine} sub="Design capacity 250 kL a day" delay={120} />
        <Stat label="Alerts today" value={2} icon={RiAlarmWarningLine} sub="Both sent to the plant in-charge" tone="warn" delay={180} />
      </div>

      <Panel title="Treatment plant, stage by stage" icon={RiWaterFlashLine} action={<span className="pv-live">Live</span>}>
        <div className="pv-flow flex items-center gap-1 overflow-x-auto pb-2">
          {STAGES.map((s, i) => (
            <div key={s} className="flex items-center gap-1">
              <span className="whitespace-nowrap rounded-lg bg-bg-weak-50 px-2.5 py-1.5 text-label-xs text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">{s}</span>
              {i < STAGES.length - 1 && <span className="pv-pipe" aria-hidden />}
            </div>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-5">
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
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Panel title="Water quality against limits" icon={RiDropLine}>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {STP_READINGS.map((r) => {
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
        <Panel title="Plant log" icon={RiFileTextLine} bodyClassName="p-2">
          <ul className="m-0 list-none p-0">
            {LOG.map(([time, what, level]) => (
              <li key={time} className="flex items-start gap-3 rounded-xl px-2 py-2.5">
                <span className="w-10 pt-0.5 text-label-xs tabular-nums text-text-sub-600">{time}</span>
                <span className="min-w-0 flex-1 text-label-sm text-text-strong-950">{what}</span>
                <Pill tone={level === 'warn' ? 'warn' : 'muted'}>{level === 'warn' ? 'Check' : 'Info'}</Pill>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  )
}
