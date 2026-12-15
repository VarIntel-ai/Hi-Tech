import { RiArrowRightLine } from '@remixicon/react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import { cn } from '../alignui/utils/cn'

export type ChainKind = 'gate_entry' | 'jw_receipt' | 'purchase_receipt' | 'invoice'
type ChainDoc = { kind: string; id: number; number: string; sub: string; to: string; current: boolean }
type ChainStep = { label: string; docs: ChainDoc[]; empty: string }
type Chain = { flow: 'job_work' | 'purchase' | null; steps: ChainStep[] }

/** The whole flow a document belongs to, order to invoice: the steps before it, its own, and the ones after it,
 *  each document a link. One card for every document page (gate entry, receipts, invoice). */
export function ProcessChain({ kind, id, className }: { kind: ChainKind; id: number | undefined; className?: string }) {
  const chain = useQuery({
    queryKey: ['/gate/process-chain', kind, id],
    queryFn: () => api<Chain>(`/gate/process-chain/?kind=${kind}&id=${id}`),
    enabled: Boolean(id),
  })
  const steps = chain.data?.steps ?? []
  if (!steps.length) return null
  const here = steps.findIndex((s) => s.docs.some((d) => d.current))
  return (
    <nav aria-label="Process chain" className={cn('flex flex-wrap items-stretch gap-2 rounded-2xl bg-bg-white-0 p-3 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200', className)}>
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
  )
}
