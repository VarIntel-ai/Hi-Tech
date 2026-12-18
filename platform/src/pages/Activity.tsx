import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Action } from '../api'
import ActionProgress from '../ActionProgress'
import { when } from '../format'
import { Card, PageHead, Pill, Problem, Spinner, actionTone, actionWord } from '../ui'
import { describe } from './Organisation'

const KINDS: [string, string][] = [
  ['', 'Everything'], ['create', 'Made'], ['move', 'Moves'], ['remove_old', 'Removals'], ['edit', 'Details'],
  ['plan', 'Plans'], ['portal_login', 'Portal logins'], ['sign_in', 'Sign-ins'],
]

export default function Activity() {
  const [kind, setKind] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const acts = useQuery({
    queryKey: ['actions', { kind }],
    queryFn: () => api<Action[]>(`actions/${kind ? `?kind=${kind}` : ''}`),
    refetchInterval: (q) => (q.state.data?.some((a) => a.status === 'running' || a.status === 'queued') ? 3000 : false),
  })
  return (
    <>
      <PageHead title="Activity" sub="Everything done from this console, newest first (last 200)." />
      <div className="mb-4 flex flex-wrap gap-1.5">
        {KINDS.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={`rounded-full px-3 py-1 text-label-xs ring-1 ring-inset ${kind === k ? 'bg-text-strong-950 text-text-white-0 ring-text-strong-950' : 'bg-bg-white-0 text-text-sub-600 ring-stroke-soft-200 hover:text-text-strong-950'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {acts.isPending && <Spinner />}
      {acts.error && <Problem>{acts.error.message}</Problem>}
      {acts.data && (
        <Card className="[&>div]:p-0">
          {acts.data.length === 0 && <p className="p-5 text-paragraph-sm text-text-soft-400">Nothing yet.</p>}
          <ul>
            {acts.data.map((a) => (
              <li key={a.id} className="border-b border-stroke-soft-200 px-5 py-3 last:border-0">
                <button className="flex w-full items-center gap-3 text-left" onClick={() => setOpen(open === a.id ? null : a.id)}>
                  <span className="w-32 shrink-0 text-paragraph-xs text-text-soft-400">{when(a.created_at)}</span>
                  <span className="w-48 shrink-0 text-label-sm">{a.kind_label}</span>
                  <span className="w-28 shrink-0 font-mono text-paragraph-xs">
                    {a.target ? (
                      <Link to={`/organisations/${a.target}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>
                        {a.target_slug}
                      </Link>
                    ) : (
                      a.target_slug || '—'
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-paragraph-xs text-text-sub-600">{describe(a)}</span>
                  <span className="text-paragraph-xs text-text-soft-400">{a.by}</span>
                  <Pill tone={actionTone(a.status)}>{actionWord(a.status)}</Pill>
                </button>
                {open === a.id && a.log && (
                  <div className="mt-3">
                    <ActionProgress id={a.id} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}
