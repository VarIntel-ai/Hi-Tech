import { useQuery } from '@tanstack/react-query'
import { api, type Admins as AdminsData } from '../api'
import { ago } from '../format'
import { Card, Note, PageHead, Pill, Problem, Spinner } from '../ui'

export default function Admins() {
  const q = useQuery({ queryKey: ['admins'], queryFn: () => api<AdminsData>('admins/') })
  return (
    <>
      <PageHead title="Platform admins" sub="Who can use this console and work across organisations." />
      {q.isPending && <Spinner />}
      {q.error && <Problem>{q.error.message}</Problem>}
      {q.data && (
        <div className="flex flex-col gap-5">
          <Note>
            Platform admins are the superusers named in <span className="font-mono">PLATFORM_ADMINS</span> in the server's settings
            {q.data.named.length > 0 && <> (now: <span className="font-mono">{q.data.named.join(', ')}</span>)</>}. Any other superuser is just
            its own organisation's top login. Changing the list is a server setting, on purpose: nobody can make themselves a platform admin from a screen.
          </Note>
          {q.data.missing.length > 0 && (
            <Problem>
              Named in PLATFORM_ADMINS but no such superuser: <span className="font-mono">{q.data.missing.join(', ')}</span>
            </Problem>
          )}
          <Card title="Superusers" className="[&>div]:p-0">
            <table className="w-full text-left text-paragraph-sm">
              <thead>
                <tr className="border-b border-stroke-soft-200 bg-bg-weak-50 text-label-xs uppercase text-text-soft-400">
                  <th className="px-5 py-2.5 font-medium">Username</th>
                  <th className="px-3 py-2.5 font-medium">Name</th>
                  <th className="px-3 py-2.5 font-medium">Home organisation</th>
                  <th className="px-3 py-2.5 font-medium">Last sign-in</th>
                  <th className="px-5 py-2.5 font-medium">Role</th>
                </tr>
              </thead>
              <tbody>
                {q.data.superusers.map((u) => (
                  <tr key={u.username} className="border-b border-stroke-soft-200 last:border-0">
                    <td className="px-5 py-3 font-mono">{u.username}</td>
                    <td className="px-3 py-3">{u.name || '—'}</td>
                    <td className="px-3 py-3 text-text-sub-600">{u.home ?? '—'}</td>
                    <td className="px-3 py-3 text-text-sub-600">{ago(u.last_login)}</td>
                    <td className="px-5 py-3">
                      {!u.is_active ? <Pill>Switched off</Pill> : u.platform_admin ? <Pill tone="purple">Platform admin</Pill> : <Pill tone="gray">Own organisation only</Pill>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card title="Console addresses">
            <p className="text-paragraph-sm text-text-sub-600">
              {q.data.platform_hosts.length ? (
                <>
                  Answers at <span className="font-mono text-text-strong-950">{q.data.platform_hosts.join(', ')}</span> (PLATFORM_HOSTS). Every client address refuses it.
                </>
              ) : (
                'PLATFORM_HOSTS is not set on the server.'
              )}
            </p>
          </Card>
        </div>
      )}
    </>
  )
}
