import { RiCalendarScheduleLine, RiCheckLine } from '@remixicon/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api/client'
import { useSession } from '../auth/session'
import { Button, Card, ErrorBanner, HintText, Modal, Notice, StatusBadge, Table, Td, Th } from '../components/ui'
import { date } from '../format'

interface PlanRow {
  series: number; doc_type: string; doc_type_display: string; code: string; name: string; old_next: string; new_first: string
  restarts: boolean; exists: boolean; problem: string
}
interface Plan { from_year: string; name: string; start_date: string; end_date: string; year_exists: boolean; series: PlanRow[] }

/** "Start the next financial year": the year and a copy of every number series, with the year in the prefix moved on. */
export function NextYearCard() {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState('')
  const plan = useQuery({ queryKey: ['/financial-years/next-year'], queryFn: () => api<Plan>('/financial-years/next-year/') })
  const start = useMutation({
    mutationFn: () => api<{ year: { name: string }; created: boolean; series_added: string[] }>('/financial-years/start-next-year/', { method: 'POST', json: {} }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['/financial-years/'] })
      queryClient.invalidateQueries({ queryKey: ['/financial-years/next-year'] })
      queryClient.invalidateQueries({ queryKey: ['/number-series'] })
      queryClient.invalidateQueries({ queryKey: ['/number-series/'] })
      setDone(r.created || r.series_added.length
        ? `${r.year.name} is ready with ${r.series_added.length} number series.`
        : `${r.year.name} was already complete; nothing was added.`)
      setOpen(false)
    },
  })
  const p = plan.data
  if (!p || !can('core.add_financialyear')) return null
  const missing = p.series.filter((s) => !s.exists)
  const problems = missing.filter((s) => s.problem)
  const complete = p.year_exists && missing.length === 0
  return (
    <Card className="mt-4" icon={RiCalendarScheduleLine} title={`Next financial year: ${p.name}`}
      description={`${date(p.start_date)} to ${date(p.end_date)}`}
      actions={!complete && <Button tone="primary" icon={RiCalendarScheduleLine} onClick={() => setOpen(true)}>{p.year_exists ? 'Finish setting up' : `Start ${p.name}`}</Button>}>
      {done && <Notice tone="success" className="mb-3">{done}</Notice>}
      {complete
        ? <p className="text-paragraph-sm text-text-sub-600">{p.name} is set up with all its number series. From {date(p.start_date)} documents get the new year's numbers by themselves.</p>
        : <p className="text-paragraph-sm text-text-sub-600">
            Sets up {p.name} and copies the {missing.length} number series of {p.from_year}. Do it any time in March; documents dated
            in {p.from_year} keep using {p.from_year}'s numbers.
          </p>}
      {open && (
        <Modal wide title={`Start financial year ${p.name}`} icon={RiCalendarScheduleLine}
          description="Series with the year in their prefix start again at 1. Series without it keep counting, so no number repeats."
          onClose={() => setOpen(false)}
          footer={<><Button onClick={() => setOpen(false)}>Back</Button>
            <Button tone="primary" icon={RiCheckLine} disabled={start.isPending || problems.length > 0} onClick={() => start.mutate()}>Start {p.name}</Button></>}>
          <ErrorBanner error={start.error} />
          {problems.length > 0 && <Notice tone="error" className="mb-3">Shorten these prefixes under Number series first: {problems.map((s) => s.code).join(', ')}.</Notice>}
          <Table dense>
            <thead><tr><Th>Document</Th><Th>Series</Th><Th>Last year's next number</Th><Th>First number in {p.name}</Th><Th /></tr></thead>
            <tbody>
              {missing.map((s) => (
                <tr key={s.series}>
                  <Td>{s.doc_type_display}</Td><Td>{s.code}</Td>
                  <Td><code className="font-mono text-paragraph-xs">{s.old_next}</code></Td>
                  <Td><code className="font-mono text-paragraph-xs">{s.new_first}</code></Td>
                  <Td>{s.problem ? <span className="text-paragraph-xs text-error-base">{s.problem}</span>
                    : s.restarts ? <StatusBadge status="P" label="restarts at 1" /> : <StatusBadge status="D" label="keeps counting" />}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <HintText className="mt-3">Last year stays open for late entries. Lock it under "Lock entries up to" once the accounts are final.</HintText>
        </Modal>
      )}
    </Card>
  )
}
