import type { ReactNode } from 'react'
import * as Alert from '@/alignui/alert'
import * as Badge from '@/alignui/badge'
import * as Input from '@/alignui/input'
import * as Label from '@/alignui/label'
import { cn } from '@/alignui/utils/cn'
import { RiErrorWarningFill, RiInformationFill } from '@remixicon/react'

export function Card({ title, action, children, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200', className)}>
      {title && (
        <header className="flex items-center justify-between gap-3 border-b border-stroke-soft-200 px-5 py-3.5">
          <h2 className="text-label-md text-text-strong-950">{title}</h2>
          {action}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  )
}

export function PageHead({ title, sub, action }: { title: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-title-h5 text-text-strong-950">{title}</h1>
        {sub && <p className="mt-1 text-paragraph-sm text-text-sub-600">{sub}</p>}
      </div>
      {action}
    </div>
  )
}

type FieldProps = {
  label: string
  name: string
  value: string
  onChange: (v: string) => void
  error?: string
  hint?: ReactNode
  type?: string
  placeholder?: string
  required?: boolean
  autoComplete?: string
  className?: string
  mono?: boolean
}

export function Field({ label, name, value, onChange, error, hint, type = 'text', placeholder, required, autoComplete, className, mono }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <Label.Root htmlFor={name}>
        {label}
        {required && <Label.Asterisk />}
      </Label.Root>
      <Input.Root size="small" hasError={!!error}>
        <Input.Wrapper>
          <Input.Input
            id={name}
            name={name}
            type={type}
            value={value}
            placeholder={placeholder}
            autoComplete={autoComplete ?? 'off'}
            onChange={(e) => onChange(e.target.value)}
            className={mono ? 'font-mono' : undefined}
          />
        </Input.Wrapper>
      </Input.Root>
      {error ? (
        <p className="text-paragraph-xs text-error-base">{error}</p>
      ) : hint ? (
        <p className="text-paragraph-xs text-text-soft-400">{hint}</p>
      ) : null}
    </div>
  )
}

export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null
  return (
    <Alert.Root status="error" variant="lighter" size="small">
      <Alert.Icon as={RiErrorWarningFill} />
      <div className="min-w-0 flex-1">{children}</div>
    </Alert.Root>
  )
}

export function Note({ children, status = 'information' }: { children: ReactNode; status?: 'information' | 'warning' | 'success' }) {
  return (
    <Alert.Root status={status} variant="lighter" size="small">
      <Alert.Icon as={RiInformationFill} />
      <div className="min-w-0 flex-1">{children}</div>
    </Alert.Root>
  )
}

type Tone = 'gray' | 'blue' | 'orange' | 'red' | 'green' | 'purple'

export function Pill({ tone = 'gray', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <Badge.Root variant="lighter" color={tone} size="medium">
      {children}
    </Badge.Root>
  )
}

export const actionTone = (s: string): Tone => (s === 'done' ? 'green' : s === 'failed' ? 'red' : s === 'running' ? 'blue' : 'orange')
export const actionWord = (s: string) => ({ queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed' })[s] ?? s

export const licenceTone = (s: string): Tone => (s === 'ok' ? 'green' : s === 'expired' ? 'orange' : s === 'read_only' ? 'red' : 'gray')
export const licenceWord = (s: string) => ({ ok: 'Paid up', expired: 'Overdue', read_only: 'Read-only' })[s] ?? s

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-subheading-2xs uppercase text-text-soft-400">{label}</span>
      <span className="text-title-h6 tabular text-text-strong-950">{value}</span>
      {sub && <span className="text-paragraph-xs text-text-sub-600">{sub}</span>}
    </div>
  )
}

export function Spinner() {
  return <span className="inline-block size-4 animate-spin rounded-full border-2 border-stroke-soft-200 border-t-primary-base" />
}
