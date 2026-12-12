/**
 * The ⓘ beside each figure on the management page: what the figure means and where it comes from, in plain words for
 * an owner. It opens on hover or focus, and on a tap for touch screens; Escape, a tap elsewhere or scrolling closes it.
 * It is drawn in a portal so a card's edges never cut it off.
 */
import { RiInformationLine } from '@remixicon/react'
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'

/** The words for each figure, found by the card's title. Titles that carry a month or a day are matched by pattern. */
const MEANINGS: [RegExp, string][] = [
  [/^today in short/i, 'A one-line summary of the page: how sales stand against this month’s target, how much customers owe you that is already late, and how many things need someone today.'],
  [/^needs attention$/i, 'Things that need someone to act on them: late deliveries, lots on hold in quality check, payments that are late, customer parts close to the 1-year GST limit, stock running low. Red is urgent, amber is due soon, grey is to do. Only things with something waiting are listed.'],
  [/^sales this month$/i, 'Total of all sales bills made this month, including GST. The arrow compares it with last month up to the same date, so a part-month is compared fairly.'],
  [/ target$/i, 'A sales target the ERP sets on its own: the average of your last 3 months’ sales, plus the growth on last year (those 3 months compared with the same 3 months a year ago, counted at most +100% or −50%). Example: average ₹9 lakh and 10% growth gives a target of ₹9.9 lakh. Without a year of history it is just the average. The ring shows how much is done; “on track” means you are ahead of the share of the month gone.'],
  [/^customer stock$/i, 'Value of customers’ parts lying at your plant on open job-work challans (received, not yet returned). Under GST these must go back within 1 year of the challan date.'],
  [/^processed today$/i, 'Pieces entered as finished in production today, across all processes. “Yesterday” shows the day before for comparison.'],
  [/^sales$/i, 'Sales for each day: the faded bars are last month, the bright bars this month, and the last bar is today. A gap means no bill was made that day (often a Sunday or holiday).'],
  [/^processed each day$/i, 'Pieces finished in production each day over the last two weeks.'],
  [/^finance/i, 'Money this month. Received: payments from customers. Paid out: payments to suppliers and expenses. To collect / to pay: bills falling due by month end. Late: bills already past their due date. On the right are cheques waiting to clear and the next customer payments due.'],
  [/^customer stock with us$/i, 'Each customer’s parts at your plant on open challans: their value, how many challans and pieces, and how old the oldest challan is. “Over limit” means it has crossed the GST limit of 1 year and must be returned or billed now.'],
  [/^challan age$/i, 'All open job-work challans by how long they have been open. Under 300 days is fine, 300 to 365 days needs planning, over 365 days has crossed the GST limit.'],
  [/(today in the plant|last activity in the plant)/i, 'Pieces received from customers, finished in production, and sent back to customers today. If nothing happened today, it shows the last day there was work.'],
  [/^rejected this month$/i, 'Share of this month’s production that failed quality check, counted two ways: by number of pieces and by value. The main reason is the defect seen most often.'],
  [/^low stock items$/i, 'Materials whose stock is below the minimum level set on the item. The bar shows how much is left against that minimum; “Order” starts a purchase order to the usual supplier.'],
  [/^customers not ordering$/i, 'Customers who bought from you in the last year but have not placed any order in the last 3 months. Worth a call before they move to someone else.'],
  [/^profit this year/i, 'Income minus expenses from your accounts for this financial year (from 1 April), the same as the Profit & Loss report. Stock in hand is not counted, so a month with heavy material buying can show a loss.'],
  [/^sales month by month$/i, 'Total sales bills for each month of the financial year, including GST. Faint bars behind are last year’s months, once there is a year of history.'],
  [/^money customers owe you$/i, 'All unpaid customer bills, split by how late they are past their due date. Green is not due yet; orange and red are late and need follow-up.'],
  [/^biggest customers this year$/i, 'Customers with the highest sales this financial year and their share of your total. If one customer is 30% or more, a warning shows: losing them would hurt.'],
  [/^across the plant$/i, 'Figures from the plant apps (HR, Hanger Watch, STP Plant). These are sample figures for now; they become live when the app is switched on for your company.'],
]

export function meaning(title: string): string | undefined {
  return MEANINGS.find(([re]) => re.test(title.trim()))?.[1]
}

/** The ⓘ button. Pass the card's title; nothing shows if there are no words for it. */
export function Info({ title, text }: { title: string; text?: string }) {
  const words = text ?? meaning(title)
  const id = useId()
  const btn = useRef<HTMLButtonElement>(null)
  const [pinned, setPinned] = useState(false)
  const [hover, setHover] = useState(false)
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  const open = pinned || hover

  useEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    const width = 288
    setAt({ top: r.bottom + 8, left: Math.max(12, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 12)) })
    // Scrolling or resizing closes it, whether it was opened by a tap or by hovering, so it never floats in the wrong place.
    const shut = () => { setPinned(false); setHover(false) }
    const close = (e: Event) => { if (!(e.target instanceof Node && btn.current?.contains(e.target))) setPinned(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') shut() }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    window.addEventListener('scroll', shut, true)
    window.addEventListener('resize', shut)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
      window.removeEventListener('scroll', shut, true)
      window.removeEventListener('resize', shut)
    }
  }, [open, pinned])

  if (!words) return null
  // Inside a card that is itself a link, the button must not open the link.
  const toggle = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setPinned((p) => !p)
  }
  return (
    <>
      <button ref={btn} type="button" aria-label={`What is “${title}”?`} aria-describedby={open ? id : undefined} aria-expanded={pinned}
        onClick={toggle} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}
        className="relative z-10 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-text-soft-400 transition-colors hover:bg-bg-soft-200 hover:text-text-strong-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-base">
        <RiInformationLine className="size-4" aria-hidden="true" />
      </button>
      {open && at && createPortal(
        <div id={id} role="tooltip" className="mg-info fixed z-[100] w-72 rounded-xl px-3.5 py-3 text-paragraph-sm text-text-strong-950" style={{ top: at.top, left: at.left }}>
          <p className="mb-1 text-label-sm">{title}</p>
          <p className="text-text-sub-600">{words}</p>
        </div>,
        document.body,
      )}
    </>
  )
}
