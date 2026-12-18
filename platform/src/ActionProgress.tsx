import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { api, type Action } from './api'
import { when } from './format'
import { Pill, Spinner, actionTone, actionWord } from './ui'

/** A background task's state and log, followed until it ends. */
export default function ActionProgress({ id, onEnd }: { id: number; onEnd?: (a: Action) => void }) {
  const qc = useQueryClient()
  const action = useQuery({
    queryKey: ['action', id],
    queryFn: () => api<Action>(`actions/${id}/`),
    refetchInterval: (q) => (q.state.data && ['done', 'failed'].includes(q.state.data.status) ? false : 1500),
  })
  const ended = useRef(false)
  const a = action.data
  useEffect(() => {
    if (a && ['done', 'failed'].includes(a.status) && !ended.current) {
      ended.current = true
      void qc.invalidateQueries({ queryKey: ['organisations'] })
      void qc.invalidateQueries({ queryKey: ['organisation'] })
      void qc.invalidateQueries({ queryKey: ['actions'] })
      onEnd?.(a)
    }
  }, [a, qc, onEnd])
  if (!a) return <Spinner />
  const running = !['done', 'failed'].includes(a.status)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-paragraph-sm">
        {running && <Spinner />}
        <span className="text-label-sm">{a.kind_label}</span>
        <span className="font-mono text-text-soft-400">{a.target_slug}</span>
        <Pill tone={actionTone(a.status)}>{actionWord(a.status)}</Pill>
        <span className="ml-auto text-paragraph-xs text-text-soft-400">
          {a.by && `${a.by} · `}started {when(a.started_at ?? a.created_at)}
          {a.finished_at && ` · ended ${when(a.finished_at)}`}
        </span>
      </div>
      <Log text={a.log} />
    </div>
  )
}

export function Log({ text }: { text: string }) {
  const ref = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [text])
  return (
    <pre ref={ref} className="max-h-72 overflow-auto whitespace-pre-wrap rounded-xl bg-[#101114] p-3.5 font-mono text-[12px] leading-5 text-[#d6d9e0]">
      {text || 'Waiting for output…'}
    </pre>
  )
}
