import { RiArrowDownSLine, RiArrowRightLine, RiArrowRightSLine } from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import { cn } from '../alignui/utils/cn'

export type ChainKind = 'gate_entry' | 'jw_receipt' | 'purchase_receipt' | 'invoice' | 'nrgp'
type ChainDoc = { kind: string; id: number; number: string; sub: string; to: string; current: boolean }
type ChainStep = { label: string; docs: ChainDoc[]; empty: string }
type Chain = { flow: 'job_work' | 'purchase' | null; steps: ChainStep[] }

const OPEN_KEY = 'processChain.open'

/** The whole flow a document belongs to, order to invoice: the steps before it, its own, and the ones after it,
 *  each document a link. One card for every document page (gate entry, receipts, invoice).
 *  Collapsed to a one-line bar by default; opening or closing it is remembered for every page. */
export function ProcessChain({ kind, id, className }: { kind: ChainKind; id: number | undefined; className?: string }) {
  const chain = useQuery({
    queryKey: ['/gate/process-chain', kind, id],
    queryFn: () => api<Chain>(`/gate/process-chain/?kind=${kind}&id=${id}`),
    enabled: Boolean(id),
  })
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === '1')
  const steps = chain.data?.steps ?? []
  if (!steps.length) return null
  const here = steps.findIndex((s) => s.docs.some((d) => d.current))
  const toggle = () => {
    localStorage.setItem(OPEN_KEY, open ? '0' : '1')
    setOpen(!open)
  }
  return (
    <section aria-label="Process chain" className={cn('rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200', className)}>
      <button type="button" onClick={toggle} aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-2xl px-4 py-2.5 text-left hover:bg-bg-weak-50">
        <RiArrowDownSLine aria-hidden className={cn('size-5 shrink-0 text-text-sub-600 transition-transform', !open && '-rotate-90')} />
        <span className="shrink-0 text-label-sm text-text-strong-950">Process chain</span>
        {!open && (
          <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-paragraph-xs text-text-sub-600">
            {steps.map((step, i) => (
              <span key={step.label} className="flex min-w-0 items-center gap-1">
                {i > 0 && <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-text-soft-400" />}
                <span className={cn('truncate', i === here ? 'font-semibold text-primary-darker' : step.docs.length ? '' : 'text-text-soft-400')}>
                  {step.docs[0]?.number ?? step.empty ?? step.label}
                  {step.docs.length > 1 && ` +${step.docs.length - 1}`}
                </span>
              </span>
            ))}
          </span>
        )}
        <span className="ml-auto shrink-0 text-label-xs text-text-soft-400">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && (
        <nav className="flex flex-wrap items-stretch gap-2 px-3 pb-3">
          {steps.map((step, i) => {
            const where = i < here ? 'Before' : i === here ? 'This' : 'After'
            return (
              <div key={step.label} className="flex min-w-[180px] flex-1 items-center gap-2">
                {i > 0 && <RiArrowRightLine aria-hidden className="size-5 shrink-0 text-text-soft-400" />}
                <div className={cn('flex h-full flex-1 flex-col gap-1 rounded-xl px-4 py-2.5',
                  i === here ? 'bg-primary-alpha-10 ring-1 ring-inset ring-primary-base' : 'bg-bg-weak-50')}>
                  <span className="text-label-xs text-text-soft-400"><span className="font-semibold text-text-sub-600">{where}</span> · {step.label}</span>
                  {step.docs.length === 0 && <span className="text-label-md text-text-soft-400">{step.empty || '—'}</span>}
                  {step.docs.map((d) => {
                    const body = (
                      <>
                        <span className={cn('text-label-md', d.current ? 'text-primary-darker' : 'text-text-strong-950')}>{d.number}</span>
                        <span className="block text-paragraph-xs text-text-sub-600">{d.sub}</span>
                      </>
                    )
                    return d.current
                      ? <div key={`${d.kind}${d.id}`}>{body}</div>
                      : <Link key={`${d.kind}${d.id}`} to={d.to} className="-mx-1 rounded-md px-1 no-underline hover:bg-bg-white-0">{body}</Link>
                  })}
                </div>
              </div>
            )
          })}
        </nav>
      )}
    </section>
  )
}
