/**
 * A panel that slides up from the bottom of a phone screen, over the page: for a short list to pick from
 * or one small form (a module's screens, one line of a bill). Back, the ✕ or a tap outside closes it.
 * Styles: "Home on a phone" block in index.css (.ph-sheet).
 */
import * as Dialog from '@radix-ui/react-dialog'
import { RiAddLine, RiCloseLine, type RemixiconComponentType } from '@remixicon/react'
import { useRef, useState, type PointerEvent, type ReactNode } from 'react'

interface SheetProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  icon?: RemixiconComponentType
  children: ReactNode
  /** Buttons kept in view under the content (e.g. Done, Remove). */
  footer?: ReactNode
}

export function Sheet({ open, onClose, title, icon: Icon, children, footer }: SheetProps) {
  const drag = useSwipeDown(onClose)
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="ph-sheet-overlay" />
        <Dialog.Content ref={drag.ref} className="ph-sheet" aria-describedby={undefined}>
          <div className="ph-sheet-grab" aria-hidden="true" {...drag.handlers}><span /></div>
          <div className="ph-sheet-head" {...drag.handlers}>
            {Icon && <span className="ph-module-icon" aria-hidden="true"><Icon className="size-5" /></span>}
            <Dialog.Title className="min-w-0 flex-1 truncate text-label-lg text-text-strong-950">{title}</Dialog.Title>
            <Dialog.Close className="flex size-10 items-center justify-center rounded-full text-text-sub-600" aria-label="Close">
              <RiCloseLine className="size-6" />
            </Dialog.Close>
          </div>
          <div className="ph-sheet-body">{children}</div>
          {footer && <div className="ph-sheet-foot">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/**
 * Which line's sheet is open on a phone. A line added with "Add line" and closed while still
 * empty was never really added, so it is dropped again.
 */
export function useLineSheet(isEmpty: (i: number) => boolean, removeLine: (i: number) => void) {
  const [open, setOpen] = useState<{ i: number; isNew: boolean } | null>(null)
  const close = () => {
    if (open?.isNew && isEmpty(open.i)) removeLine(open.i)
    setOpen(null)
  }
  return { open, setOpen, close }
}

/** The dashed "Add line" button under a list of line cards on a phone. */
export function AddLineButton({ onClick, label = 'Add line' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" onClick={onClick}
      className="mt-3 flex min-h-12 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stroke-sub-300 text-label-md text-text-sub-600 active:bg-primary-alpha-10 active:text-primary-base">
      <RiAddLine className="size-5" aria-hidden /> {label}
    </button>
  )
}

/** A label and amount row at the foot of a phone line list or sheet ("Total value  ₹1,200.00"). */
export function SheetTotal({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <p className="m-0 mt-3 flex items-baseline justify-between gap-3 px-1 text-label-md text-text-strong-950">
      <span className="text-text-sub-600">{label}</span><span className="tabular-nums">{value}</span>
    </p>
  )
}

/** Pull the sheet down by its top (the grab bar or the title) to close it; a short pull springs back. */
function useSwipeDown(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const start = useRef<{ y: number; t: number } | null>(null)
  const dy = useRef(0)
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const el = ref.current
    if (!start.current || !el) return
    const speed = dy.current / Math.max(1, e.timeStamp - start.current.t)
    start.current = null
    if (dy.current > 110 || (dy.current > 40 && speed > 0.6)) {
      el.style.transition = ''
      onClose() // the closing slide carries on from where the finger left it (index.css, ph-sheet-down)
    } else {
      el.style.transition = 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)'
      el.style.transform = ''
    }
    dy.current = 0
  }
  return {
    ref,
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return
        start.current = { y: e.clientY, t: e.timeStamp }
        dy.current = 0
        e.currentTarget.setPointerCapture(e.pointerId)
      },
      onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
        const el = ref.current
        if (!start.current || !el) return
        dy.current = Math.max(0, e.clientY - start.current.y)
        el.style.transition = 'none'
        el.style.transform = dy.current ? `translateY(${dy.current}px)` : ''
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  }
}
