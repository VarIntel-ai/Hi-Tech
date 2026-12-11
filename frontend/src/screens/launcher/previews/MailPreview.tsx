/** Email preview: a mail list where new mail drops in, a reading pane and today's calendar. */
import {
  RiAttachmentLine, RiCalendarLine, RiFlagLine, RiInboxLine, RiMailSendLine, RiReplyLine, RiSearchLine, RiShareForwardLine,
  RiStarLine,
} from '@remixicon/react'
import { useState } from 'react'
import { cn } from '../../../components/ui'
import { Avatar, Panel, Pill, Stat, useTicker } from './kit'

interface Mail { from: string; subject: string; preview: string; body: string; tag?: string; attach?: string }

const POOL: Mail[] = [
  { from: 'Sample Motors Purchase', subject: 'PO SM/PO/8840 for zinc plating, January', preview: 'Please find our purchase order for 12,000 brackets…',
    body: 'Dear Sir,\n\nPlease find attached our purchase order SM/PO/8840 for zinc plating of 12,000 brackets, delivery in two lots in January.\n\nKindly confirm the schedule.\n\nRegards,\nPurchase team', tag: 'Order', attach: 'SM-PO-8840.pdf' },
  { from: 'Hi-Tech ERP', subject: 'Invoice SI/26-27/0142 sent to Demo Castings', preview: 'The invoice, e-invoice IRN and e-way bill were mailed…',
    body: 'Invoice SI/26-27/0142 for Rs. 2,48,320.00 was emailed to Demo Castings with its e-invoice QR code and e-way bill.\n\nThis mail was sent automatically by the ERP.', tag: 'ERP', attach: 'SI-26-27-0142.pdf' },
  { from: 'Demo Castings Accounts', subject: 'Payment advice: Rs. 4,12,000', preview: 'We have released payment against your bills of November…',
    body: 'Dear Sir,\n\nWe have released Rs. 4,12,000 by NEFT against your November bills. Details are in the attached advice.\n\nRegards,\nAccounts', tag: 'Payment', attach: 'Payment-advice.xlsx' },
  { from: 'Quality team', subject: 'Salt spray report, batch 2612', preview: 'All 12 samples passed 96 hours. Report attached…',
    body: 'All 12 samples from batch 2612 passed the 96-hour salt spray test. The report is attached for the customer file.', attach: 'SST-2612.pdf' },
  { from: 'Chemical supplier', subject: 'Revised rates from 1 January', preview: 'Please note the revised price list for brighteners…',
    body: 'Please note our revised price list for brighteners and passivates, valid from 1 January. The list is attached.', attach: 'Rates-Jan.pdf' },
]

const AGENDA = [['10:00', 'Quality review with Sample Motors', 'D-Meet'], ['12:30', 'Production planning', 'Conference room'], ['16:00', 'Supplier call: chemicals', 'Phone']] as const

export function MailPreview() {
  const tick = useTicker(4500)
  const list = Array.from({ length: 6 }, (_, i) => ({ ...POOL[((tick - i) % POOL.length + POOL.length) % POOL.length]!, id: tick - i }))
  const [openId, setOpenId] = useState<number | null>(null)
  const open = list.find((m) => m.id === openId) ?? list[0]!

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Unread" value={12} icon={RiInboxLine} sub="3 from customers" />
        <Stat label="Sent by the ERP today" value={27} icon={RiMailSendLine} sub="Invoices, POs and statements" tone="good" delay={60} />
        <Stat label="Flagged for follow-up" value={5} icon={RiFlagLine} sub="2 are due today" tone="warn" delay={120} />
        <Stat label="Meetings today" value={3} icon={RiCalendarLine} sub="Next at 10:00" delay={180} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_280px]">
        <Panel bodyClassName="p-0">
          <div className="flex items-center gap-2 border-b border-stroke-soft-200 px-3 py-2.5">
            <div className="flex flex-1 items-center gap-2 rounded-lg bg-bg-weak-50 px-2.5 py-1.5 text-paragraph-sm text-text-soft-400"><RiSearchLine className="size-4" /> Search mail</div>
          </div>
          <div className="flex gap-4 border-b border-stroke-soft-200 px-4 text-label-sm">
            <span className="pv-tab-on py-2">Focused</span><span className="py-2 text-text-sub-600">Other</span>
          </div>
          <ul className="m-0 list-none p-1.5">
            {list.map((m, i) => (
              <li key={m.id}>
                <button type="button" onClick={() => setOpenId(m.id)}
                  className={cn('flex w-full gap-3 rounded-xl px-2.5 py-2.5 text-left transition', i === 0 && 'pv-new', m.id === open.id ? 'pv-sel' : 'hover:bg-bg-weak-50')}>
                  <Avatar name={m.from} size={34} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={cn('flex-1 truncate text-label-sm', i < 3 ? 'text-text-strong-950' : 'text-text-sub-600')}>{m.from}</span>
                      <span className="text-paragraph-xs tabular-nums text-text-soft-400">{i === 0 ? 'now' : `${i * 7} min`}</span>
                    </span>
                    <span className={cn('block truncate text-paragraph-sm', i < 3 ? 'font-medium text-text-strong-950' : 'text-text-sub-600')}>{m.subject}</span>
                    <span className="block truncate text-paragraph-xs text-text-sub-600">{m.preview}</span>
                  </span>
                  {i < 3 && <span className="pv-unread mt-1.5 size-2 shrink-0 rounded-full" aria-label="unread" />}
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel bodyClassName="p-5" key={open.id}>
          <div className="pv-fade">
            <div className="flex items-start gap-3">
              <Avatar name={open.from} size={40} />
              <div className="min-w-0 flex-1">
                <h3 className="text-label-lg text-text-strong-950">{open.subject}</h3>
                <div className="text-paragraph-xs text-text-sub-600">{open.from} · to you</div>
              </div>
              {open.tag && <Pill tone="info">{open.tag}</Pill>}
            </div>
            <div className="mt-4 flex gap-2" aria-hidden>
              {[[RiReplyLine, 'Reply'], [RiShareForwardLine, 'Forward'], [RiStarLine, 'Star']].map(([I, l]) => {
                const Ico = I as typeof RiReplyLine
                return <span key={l as string} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200"><Ico className="size-3.5" />{l as string}</span>
              })}
            </div>
            <p className="mt-4 whitespace-pre-line text-paragraph-sm text-text-strong-950">{open.body}</p>
            {open.attach && (
              <div className="mt-4 inline-flex items-center gap-2 rounded-xl bg-bg-weak-50 px-3 py-2 text-label-sm text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
                <RiAttachmentLine className="size-4 text-text-sub-600" /> {open.attach}
              </div>
            )}
          </div>
        </Panel>

        <Panel title="Today" icon={RiCalendarLine} bodyClassName="p-2">
          <ul className="m-0 list-none p-0">
            {AGENDA.map(([t, what, where]) => (
              <li key={t} className="flex gap-3 rounded-xl px-2 py-2.5">
                <span className="pv-agenda w-1 shrink-0 rounded-full" />
                <span className="min-w-0">
                  <span className="block text-label-sm text-text-strong-950">{what}</span>
                  <span className="block text-paragraph-xs text-text-sub-600">{t} · {where}</span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  )
}
