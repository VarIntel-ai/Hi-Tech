import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { RiAddLine, RiDatabase2Line, RiServerLine } from '@remixicon/react'
import * as Button from '@/alignui/button'
import { api, hasStats, type Me, type Org } from '../api'
import { date, limit, num } from '../format'
import { Card, PageHead, Pill, Problem, Spinner, actionWord, licenceTone, licenceWord } from '../ui'

export default function Organisations({ me }: { me: Me }) {
  const navigate = useNavigate()
  const orgs = useQuery({
    queryKey: ['organisations'],
    queryFn: () => api<Org[]>('organisations/'),
    refetchInterval: (q) => (q.state.data?.some((o) => o.busy) ? 3000 : false),
  })
  const list = orgs.data ?? []
  const own = list.filter((o) => o.storage === 'own').length

  return (
    <>
      <PageHead
        title="Organisations"
        sub={orgs.data ? `${list.length} client organisations · ${list.length - own} in the shared database · ${own} in their own` : 'Client organisations on the ERP'}
        action={
          <Button.Root size="small" onClick={() => navigate('/organisations/new')}>
            <Button.Icon as={RiAddLine} /> New organisation
          </Button.Root>
        }
      />
      {orgs.isPending && <Spinner />}
      {orgs.error && <Problem>{orgs.error.message}</Problem>}
      {orgs.data && (
        <Card className="overflow-hidden [&>div]:p-0">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-stroke-soft-200 bg-bg-weak-50 text-label-xs uppercase text-text-soft-400">
                <th className="px-5 py-2.5 font-medium">Organisation</th>
                <th className="px-3 py-2.5 font-medium">Storage</th>
                <th className="px-3 py-2.5 text-right font-medium">Units</th>
                <th className="px-3 py-2.5 text-right font-medium">Users</th>
                <th className="px-3 py-2.5 text-right font-medium">Bills</th>
                <th className="px-3 py-2.5 font-medium">Subscription</th>
                <th className="px-5 py-2.5 font-medium">State</th>
              </tr>
            </thead>
            <tbody>
              {list.map((o) => {
                const s = o.stats
                return (
                  <tr key={o.id} onClick={() => navigate(`/organisations/${o.id}`)} className="cursor-pointer border-b border-stroke-soft-200 last:border-0 hover:bg-bg-weak-50">
                    <td className="px-5 py-3">
                      <Link to={`/organisations/${o.id}`} className="text-label-sm text-text-strong-950 hover:underline" onClick={(e) => e.stopPropagation()}>
                        {o.name}
                      </Link>
                      <div className="font-mono text-paragraph-xs text-text-soft-400">
                        {o.address}
                        {o.domains.length > 0 && ` · ${o.domains.join(', ')}`}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <span className="inline-flex items-center gap-1.5 text-paragraph-sm text-text-sub-600">
                        {o.storage === 'own' ? <RiServerLine className="size-4" /> : <RiDatabase2Line className="size-4" />}
                        {o.storage === 'own' ? 'Own database' : 'Shared'}
                      </span>
                    </td>
                    {hasStats(s) ? (
                      <>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular">
                          {num(s.units)}
                          <span className="text-text-soft-400"> / {limit(s.plan.max_companies)}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular">
                          {num(s.users)}
                          <span className="text-text-soft-400"> / {limit(s.plan.max_users)}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular">{num(s.bills)}</td>
                        <td className="px-3 py-3">
                          <Pill tone={licenceTone(s.licence)}>{licenceWord(s.licence)}</Pill>
                          {s.plan.valid_until && <div className="mt-0.5 text-paragraph-xs text-text-soft-400">to {date(s.plan.valid_until)}</div>}
                        </td>
                      </>
                    ) : (
                      <td colSpan={4} className="px-3 py-3 text-paragraph-xs text-error-base">
                        {s.error}
                      </td>
                    )}
                    <td className="px-5 py-3">
                      {o.busy ? (
                        <Pill tone="blue">
                          {o.busy.kind_label}: {actionWord(o.busy.status)}
                        </Pill>
                      ) : o.is_active ? (
                        <Pill tone="green">Active</Pill>
                      ) : (
                        <Pill tone="gray">Switched off</Pill>
                      )}
                      {o.left_in_shared && <div className="mt-1"><Pill tone="orange">Old rows to remove</Pill></div>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Card>
      )}
      <p className="mt-4 text-paragraph-xs text-text-soft-400">
        Each organisation opens at <span className="font-mono">&lt;address&gt;.{me.base_domain}</span> or at its own domains.
      </p>
    </>
  )
}
