/** HR (HRMS) preview: sample staff numbers, a live punch-in feed, attendance and payroll. */
import {
  RiCalendarCheckLine, RiCheckLine, RiCloseLine, RiFingerprintLine, RiGroupLine, RiLoader4Line, RiMoneyRupeeCircleLine,
  RiTimerLine, RiUserStarLine,
} from '@remixicon/react'
import type { CSSProperties } from 'react'
import { Avatar, Panel, Pill, Stat, useTicker } from './kit'

const PUNCHES = [
  ['Ravi Kumar', 'Plating line 2', 'In'], ['Sunita Devi', 'Quality lab', 'In'], ['Amit Yadav', 'Stores', 'In'],
  ['Pooja Sharma', 'Accounts', 'In'], ['Deepak Singh', 'Plating line 1', 'Out'], ['Neha Gupta', 'Despatch', 'In'],
  ['Manoj Verma', 'Maintenance', 'In'], ['Kiran Bala', 'Plating line 3', 'In'],
] as const

const WEEK = [['Mon', 93], ['Tue', 91], ['Wed', 95], ['Thu', 89], ['Fri', 92], ['Sat', 84]] as const
const DEPTS = [['Production', 68], ['Office', 18], ['Quality', 14], ['Stores', 12], ['Security', 11], ['Despatch', 10], ['Maintenance', 9]] as const
const LEAVES = [
  ['Sunita Devi', 'Casual leave', '14–15 Dec'], ['Manoj Verma', 'Sick leave', '12 Dec'], ['Kiran Bala', 'Earned leave', '20–24 Dec'],
] as const
const PAYROLL = [['Attendance locked', 'done'], ['Overtime approved', 'done'], ['Salary sheet', 'now'], ['PF & ESI challans', 'next'], ['Bank transfer file', 'next']] as const

export function HrPreview() {
  const tick = useTicker(2400)
  const feed = Array.from({ length: 5 }, (_, i) => {
    const n = tick + 4 - i
    const p = PUNCHES[((n % PUNCHES.length) + PUNCHES.length) % PUNCHES.length]!
    const mins = 2 + ((n * 3) % 50)
    return { key: n, name: p[0], where: p[1], dir: p[2], time: `08:${String(mins).padStart(2, '0')}` }
  })
  const maxDept = Math.max(...DEPTS.map((d) => d[1]))

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Staff on roll" value={142} icon={RiGroupLine} sub="3 joined this month" tone="good" />
        <Stat label="Present today" value={128} icon={RiFingerprintLine} sub="90% of the roll" delay={60} />
        <Stat label="On leave today" value={6} icon={RiCalendarCheckLine} sub="2 requests waiting" tone="warn" delay={120} />
        <Stat label="Overtime this week" value={64} suffix=" h" icon={RiTimerLine} sub="Plating line 2 has the most" delay={180} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        <Panel title="Attendance this week" icon={RiTimerLine} action={<span className="text-paragraph-xs text-text-sub-600">% of staff present</span>}>
          <div className="flex h-48 items-end gap-3 sm:gap-6">
            {WEEK.map(([d, v], i) => (
              <div key={d} className="group flex h-full flex-1 flex-col items-center justify-end gap-2" title={`${d}: ${v}% present`}>
                <span className="text-label-xs tabular-nums text-text-sub-600 opacity-0 transition group-hover:opacity-100">{v}%</span>
                <div className="pv-bar w-full max-w-[44px] rounded-t-md" style={{ height: `${(v - 60) * 2.4}%`, '--delay': `${i * 70}ms` } as CSSProperties} />
                <span className="text-paragraph-xs text-text-sub-600">{d}</span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Punch machine, live" icon={RiFingerprintLine} action={<span className="pv-live">Live</span>} bodyClassName="p-2">
          <ul className="m-0 list-none p-0">
            {feed.map((f, i) => (
              <li key={f.key} className={`flex items-center gap-3 rounded-xl px-2 py-2 ${i === 0 ? 'pv-new' : ''}`}>
                <Avatar name={f.name} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-label-sm text-text-strong-950">{f.name}</div>
                  <div className="truncate text-paragraph-xs text-text-sub-600">{f.where}</div>
                </div>
                <Pill tone={f.dir === 'In' ? 'good' : 'muted'}>{f.dir}</Pill>
                <span className="w-11 text-right text-paragraph-xs tabular-nums text-text-sub-600">{f.time}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Staff by department" icon={RiGroupLine}>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {DEPTS.map(([d, n], i) => (
              <li key={d} title={`${d}: ${n} staff`}>
                <div className="mb-1 flex justify-between text-paragraph-xs"><span className="text-text-sub-600">{d}</span><span className="tabular-nums text-text-strong-950">{n}</span></div>
                <div className="h-2 rounded-full bg-bg-weak-50"><div className="pv-hbar h-2 rounded-full" style={{ width: `${(n / maxDept) * 100}%`, '--delay': `${i * 60}ms` } as CSSProperties} /></div>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Leave requests" icon={RiCalendarCheckLine} action={<Pill tone="warn">3 waiting</Pill>} bodyClassName="p-2">
          <ul className="m-0 list-none p-0">
            {LEAVES.map(([n, kind, when]) => (
              <li key={n} className="flex items-center gap-3 rounded-xl px-2 py-2.5">
                <Avatar name={n} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-label-sm text-text-strong-950">{n}</div>
                  <div className="truncate text-paragraph-xs text-text-sub-600">{kind} · {when}</div>
                </div>
                <span className="flex gap-1" aria-hidden>
                  <span className="flex size-7 items-center justify-center rounded-lg bg-success-lighter text-success-base"><RiCheckLine className="size-4" /></span>
                  <span className="flex size-7 items-center justify-center rounded-lg bg-bg-weak-50 text-text-sub-600"><RiCloseLine className="size-4" /></span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="December payroll" icon={RiMoneyRupeeCircleLine} action={<span className="text-label-sm tabular-nums text-text-strong-950">Rs. 18.6 lakh</span>}>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {PAYROLL.map(([step, state]) => (
              <li key={step} className="flex items-center gap-3 text-paragraph-sm">
                <span className={`flex size-6 shrink-0 items-center justify-center rounded-full ${state === 'done' ? 'bg-success-lighter text-success-base' : state === 'now' ? 'pv-tint-icon' : 'bg-bg-weak-50 text-text-soft-400 ring-1 ring-inset ring-stroke-soft-200'}`}>
                  {state === 'done' ? <RiCheckLine className="size-3.5" /> : state === 'now' ? <RiLoader4Line className="pv-spin size-3.5" /> : null}
                </span>
                <span className={state === 'next' ? 'text-text-sub-600' : 'text-text-strong-950'}>{step}</span>
                {state === 'now' && <span className="ml-auto text-paragraph-xs text-text-sub-600">in progress</span>}
              </li>
            ))}
          </ol>
          <div className="mt-4 flex items-center gap-2 rounded-xl bg-bg-weak-50 px-3 py-2 text-paragraph-xs text-text-sub-600">
            <RiUserStarLine className="size-4" /> 4 appraisals and 2 work anniversaries this month
          </div>
        </Panel>
      </div>
    </div>
  )
}
