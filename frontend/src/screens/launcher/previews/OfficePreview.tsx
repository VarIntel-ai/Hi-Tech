/** Office preview: recent files, a letter the AI assistant writes as you watch, and a spreadsheet with an AI suggestion. */
import {
  RiAlignLeft, RiBold, RiTable2, RiSlideshowLine, RiFileTextLine, RiItalic, RiListUnordered, RiSparkling2Line,
  RiUnderline,
} from '@remixicon/react'
import { type CSSProperties } from 'react'
import { cn } from '../../../components/ui'
import { Panel, useTicker } from './kit'

const FILES = [
  ['Quotation: zinc plating, Sample Motors', 'doc', 'Edited 10 min ago'], ['Chemical consumption Dec', 'sheet', 'Edited 1 h ago'],
  ['Quality review deck', 'slides', 'Shared by Pooja'], ['SOP: rack loading', 'doc', 'Edited yesterday'],
] as const
const KIND = {
  doc: { icon: RiFileTextLine, tint: '43 87 214' }, sheet: { icon: RiTable2, tint: '16 124 65' }, slides: { icon: RiSlideshowLine, tint: '209 72 37' },
} as const

const PROMPT = 'Write a quotation letter for zinc plating of 12,000 brackets for Sample Motors'
const LETTER = 'Dear Sir,\n\nThank you for your enquiry. We are pleased to quote for zinc plating with trivalent blue passivation of 12,000 brackets (part no. BR-220) at Rs. 4.20 per piece, GST extra at 18%.\n\nDelivery: two lots of 6,000 within 7 days of receiving material. Salt spray tested to 96 hours.\n\nWe look forward to your order.\n\nFor High Tech Unit-I'

const SHEET = [
  ['Chemical', 'Opening', 'Received', 'Used', 'Closing'],
  ['Zinc anodes (kg)', '420', '300', '385', '335'],
  ['Brightener (L)', '96', '60', '88', '68'],
  ['Passivate (L)', '140', '0', '52', '88'],
  ['Caustic soda (kg)', '600', '500', '710', '390'],
]

export function OfficePreview() {
  const tick = useTicker(40)
  const len = LETTER.length
  const cycle = len + 90 // pause at the end, then write again
  const typed = LETTER.slice(0, Math.min(len, tick % cycle))
  const cell = Math.floor(tick / 30) % 4

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {FILES.map(([name, kind, when], i) => {
          const k = KIND[kind]
          return (
            <div key={name} className="pv-rise flex items-center gap-3 rounded-2xl bg-bg-white-0 p-3 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200"
              style={{ '--delay': `${i * 60}ms`, '--ft': k.tint } as CSSProperties}>
              <span className="pv-file flex size-10 shrink-0 items-center justify-center rounded-xl"><k.icon className="size-5" /></span>
              <span className="min-w-0">
                <span className="block truncate text-label-sm text-text-strong-950">{name}</span>
                <span className="block truncate text-paragraph-xs text-text-sub-600">{when}</span>
              </span>
            </div>
          )
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel bodyClassName="p-0">
          <div className="flex items-center gap-1 border-b border-stroke-soft-200 px-3 py-2 text-text-sub-600" aria-hidden>
            <RiFileTextLine className="mr-1 size-4" style={{ color: 'rgb(43 87 214)' }} />
            <span className="mr-3 text-label-sm text-text-strong-950">Quotation: zinc plating</span>
            {[RiBold, RiItalic, RiUnderline, RiAlignLeft, RiListUnordered].map((I, i) => <span key={i} className="flex size-7 items-center justify-center rounded-md"><I className="size-4" /></span>)}
          </div>
          <div className="bg-bg-weak-50 p-4 sm:p-6">
            <div className="mx-auto min-h-[300px] max-w-[620px] rounded-md bg-bg-white-0 p-6 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 sm:p-8">
              <p className="m-0 whitespace-pre-line font-serif text-[0.95rem] leading-relaxed text-text-strong-950">
                {typed}<span className="pv-caret" aria-hidden />
              </p>
            </div>
          </div>
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel title="AI assistant" icon={RiSparkling2Line}>
            <div className="flex justify-end"><span className="pv-bubble-me max-w-[90%] rounded-2xl px-3 py-2 text-paragraph-sm">{PROMPT}</span></div>
            <div className="mt-3 flex gap-2">
              <span className="pv-ai flex size-7 shrink-0 items-center justify-center rounded-full"><RiSparkling2Line className="size-4" /></span>
              <span className="rounded-2xl bg-bg-weak-50 px-3 py-2 text-paragraph-sm text-text-strong-950">
                {typed.length < len ? 'Writing your letter in the document…' : 'Done. I used your rate list and the last order for the price. Want a Hindi copy too?'}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {['Make it shorter', 'Add payment terms', 'Translate to Hindi'].map((t) => (
                <span key={t} className="rounded-full px-2.5 py-1 text-label-xs text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200">{t}</span>
              ))}
            </div>
          </Panel>

          <Panel title="Chemical consumption Dec" icon={RiTable2} bodyClassName="p-0">
            <div className="flex items-center gap-2 border-b border-stroke-soft-200 px-3 py-1.5 font-mono text-paragraph-xs text-text-sub-600">
              <span className="text-text-soft-400">fx</span> =B{cell + 2}+C{cell + 2}-D{cell + 2}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-paragraph-xs">
                <tbody>
                  {SHEET.map((row, r) => (
                    <tr key={r}>
                      {row.map((v, c) => (
                        <td key={c} className={cn('border border-stroke-soft-200 px-2 py-1.5', r === 0 ? 'bg-bg-weak-50 text-label-xs text-text-sub-600' : 'tabular-nums text-text-strong-950',
                          c > 0 && 'text-right', r === cell + 1 && c === 4 && 'pv-cell')}>{v}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center gap-2 px-3 py-2.5 text-paragraph-xs text-text-sub-600">
              <RiSparkling2Line className="size-4 text-[rgb(var(--tint))]" /> AI: caustic soda use is 42% above last month. Check line 3 dosing?
            </div>
          </Panel>
        </div>
      </div>
    </div>
  )
}
