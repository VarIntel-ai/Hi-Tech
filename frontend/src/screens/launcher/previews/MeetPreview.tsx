/** D-Meet preview: chats, a live video call where the speaker ring moves, and a chat that fills in. */
import {
  RiCalendarLine, RiChat3Line, RiMicLine, RiMicOffLine, RiPhoneFill, RiScreenshot2Line, RiSendPlaneLine, RiVideoOnLine,
} from '@remixicon/react'
import { cn } from '../../../components/ui'
import { Avatar, Panel, Pill, useTicker } from './kit'

const PEOPLE = ['Ravi Kumar', 'Pooja Sharma', 'Customer QA', 'Amit Yadav']
const CHATS = [
  ['Production team', 'Line 2 back up after filter change', 'on'], ['Pooja Sharma', 'Sent the salt spray report', 'on'],
  ['Despatch', 'Truck for Sample Motors at 4 pm', 'away'], ['Amit Yadav', 'Zinc anodes received', 'on'], ['Accounts', 'GST return filed', 'off'],
] as const
const THREAD = [
  ['Ravi Kumar', 'Batch 2612 is out of the oven, 1,200 pcs'],
  ['Pooja Sharma', 'Thickness check passed, avg 9.2 micron'],
  ['You', 'Great, pack it for the 4 pm truck'],
  ['Amit Yadav', 'Packing list PK-0318 is ready'],
] as const
const MEETINGS = [['10:00', 'Quality review: Sample Motors', 'now'], ['14:30', 'Weekly production planning', 'later'], ['17:00', 'Supplier: chemical rates', 'later']] as const

export function MeetPreview() {
  const tick = useTicker(1800)
  const speaker = tick % PEOPLE.length
  const shown = Math.min(THREAD.length, 1 + (tick % (THREAD.length + 2)))

  return (
    <div className="grid gap-4 xl:grid-cols-[280px_minmax(0,1fr)_320px]">
      <Panel title="Chat" icon={RiChat3Line} bodyClassName="p-2">
        <ul className="m-0 list-none p-0">
          {CHATS.map(([n, last, state], i) => (
            <li key={n} className={cn('flex items-center gap-3 rounded-xl px-2 py-2', i === 0 && 'pv-sel')}>
              <span className="relative">
                <Avatar name={n} size={34} />
                <span className={cn('absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2 ring-[var(--bg-white-0)]',
                  state === 'on' ? 'bg-success-base' : state === 'away' ? 'bg-warning-base' : 'bg-text-soft-400')} title={state === 'on' ? 'Available' : state === 'away' ? 'Away' : 'Offline'} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-label-sm text-text-strong-950">{n}</span>
                <span className="block truncate text-paragraph-xs text-text-sub-600">{last}</span>
              </span>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={<span className="flex items-center gap-2">Quality review: Sample Motors <span className="pv-live">Live</span></span>} icon={RiVideoOnLine}
        action={<span className="text-paragraph-xs tabular-nums text-text-sub-600">12:{String(41 + (tick % 18)).padStart(2, '0')}</span>}>
        <div className="grid grid-cols-2 gap-3">
          {PEOPLE.map((p, i) => (
            <div key={p} className={cn('pv-tile relative flex aspect-video items-center justify-center rounded-xl', i === speaker && 'pv-speaking')}>
              <Avatar name={p} size={56} ring={i === speaker} />
              <span className="absolute bottom-2 left-2 flex items-center gap-1 rounded-md bg-black/45 px-1.5 py-0.5 text-label-xs text-white">
                {i === 2 ? <RiMicOffLine className="size-3" /> : <RiMicLine className="size-3" />} {p}
              </span>
              {i === speaker && <span className="pv-eq absolute right-2 top-2" aria-hidden><i /><i /><i /></span>}
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-center gap-2" aria-hidden>
          {[RiMicLine, RiVideoOnLine, RiScreenshot2Line].map((I, i) => (
            <span key={i} className="flex size-10 items-center justify-center rounded-full bg-bg-weak-50 text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200"><I className="size-5" /></span>
          ))}
          <span className="flex h-10 items-center gap-1.5 rounded-full bg-error-base px-4 text-label-sm text-white"><RiPhoneFill className="size-4 rotate-[135deg]" /> Leave</span>
        </div>
      </Panel>

      <div className="flex flex-col gap-4">
        <Panel title="Production team" icon={RiChat3Line} bodyClassName="p-3">
          <ul className="m-0 flex min-h-[220px] list-none flex-col gap-2.5 p-0">
            {THREAD.slice(0, shown).map(([who, text], i) => (
              <li key={i} className={cn('pv-bubble-in flex gap-2', who === 'You' && 'flex-row-reverse')}>
                {who !== 'You' && <Avatar name={who} size={26} />}
                <span className={cn('max-w-[80%] rounded-2xl px-3 py-2 text-paragraph-sm', who === 'You' ? 'pv-bubble-me' : 'bg-bg-weak-50 text-text-strong-950')}>
                  {who !== 'You' && <span className="block text-label-xs text-text-sub-600">{who}</span>}
                  {text}
                </span>
              </li>
            ))}
            {shown < THREAD.length && THREAD[shown]![0] !== 'You' && (
              <li className="flex items-center gap-2 text-paragraph-xs text-text-sub-600"><span className="pv-typing" aria-hidden><i /><i /><i /></span> {THREAD[shown]![0]} is typing</li>
            )}
          </ul>
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-bg-weak-50 px-3 py-2 text-paragraph-sm text-text-soft-400">
            <span className="flex-1">Type a message</span><RiSendPlaneLine className="size-4" />
          </div>
        </Panel>
        <Panel title="Meetings today" icon={RiCalendarLine} bodyClassName="p-2">
          <ul className="m-0 list-none p-0">
            {MEETINGS.map(([t, what, state]) => (
              <li key={t} className="flex items-center gap-3 rounded-xl px-2 py-2">
                <span className="w-11 text-label-xs tabular-nums text-text-sub-600">{t}</span>
                <span className="min-w-0 flex-1 truncate text-label-sm text-text-strong-950">{what}</span>
                {state === 'now' ? <Pill tone="good">Join</Pill> : null}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  )
}
