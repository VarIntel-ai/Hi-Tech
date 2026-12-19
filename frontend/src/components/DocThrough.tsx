import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Field, TextButton, TextInput } from './ui'

/** "Doc. Through" (CMC DOCU_T), the same on bills, debit / credit notes and NRGPs: free text, and like CMC a new
 *  document starts with the value of the unit's last document of its kind. The carried value shows where it came from
 *  and can be typed over or cleared. */
export function DocThroughField({ base, isNew, value, onChange, kind, error }: {
  base: string
  isNew: boolean
  value: string | undefined
  onChange: (v: string) => void
  kind: string
  error?: string
}) {
  const last = useQuery({
    queryKey: [base, 'last-doc-through'],
    queryFn: () => api<{ doc_through: string }>(`${base}/last-doc-through/`),
    enabled: isNew,
    staleTime: 0,
  })
  const [touched, setTouched] = useState(false)
  const carried = last.data?.doc_through ?? ''
  useEffect(() => {
    if (isNew && !touched && carried && !value) onChange(carried)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, touched, carried])
  const fromLast = isNew && !touched && Boolean(carried) && value === carried
  return (
    <Field label="Doc. through" error={error} hint={fromLast ? `Carried from the last ${kind}` : 'Documents through, as typed'}>
      <TextInput value={value ?? ''} maxLength={100} onChange={(v) => { setTouched(true); onChange(v) }}
        suffix={fromLast ? <TextButton tone="gray" onClick={() => { setTouched(true); onChange('') }}>Clear</TextButton> : undefined} />
    </Field>
  )
}
