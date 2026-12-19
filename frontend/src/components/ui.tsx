/**
 * App-wide building blocks on top of the AlignUI components in src/alignui.
 * Screens use these instead of raw HTML so the look stays consistent.
 */
import {
  RiAlertFill, RiArrowLeftSLine, RiSearchLine, RiArrowRightSLine, RiCheckboxCircleFill, RiErrorWarningFill, RiInformationFill,
  type RemixiconComponentType,
} from '@remixicon/react'
import {
  createContext, useCallback, useContext, useEffect, useId, useState,
  type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref,
  type TdHTMLAttributes, type ThHTMLAttributes,
} from 'react'
import { Link, useLocation, useSearchParams, type LinkProps } from 'react-router-dom'
import { findMenuItem } from '../menu'
import * as Alert from '../alignui/alert'
import * as AButton from '../alignui/button'
import * as ACheckbox from '../alignui/checkbox'
import * as CompactButton from '../alignui/compact-button'
import * as Input from '../alignui/input'
import * as Label from '../alignui/label'
import * as LinkButton from '../alignui/link-button'
import * as AModal from '../alignui/modal'
import * as ASelect from '../alignui/select'
import * as ABadge from '../alignui/status-badge'
import * as Textarea from '../alignui/textarea'
import * as Tooltip from '../alignui/tooltip'
import { cn } from '../alignui/utils/cn'
import { SlideText } from './SlideText'
import { ApiError } from '../api/client'
import { PHONE_QUERY, useMediaQuery } from '../platform/screen'

export { cn }

/* ------------------------------------------------------------------ touch */

/**
 * On a phone, the usual "small" buttons, boxes and drop-downs grow to "medium" (40px) so a finger
 * hits them easily. Smaller sizes (dense grids, chips) stay as they are.
 */
function useTouchSize<S extends string>(size: S): S | 'medium' {
  const touch = useMediaQuery(`${PHONE_QUERY} and (pointer: coarse)`)
  return touch && size === 'small' ? 'medium' : size
}

/* ------------------------------------------------------------------ buttons */

type Tone = 'primary' | 'neutral' | 'danger' | 'ghost' | 'soft'
type Size = 'medium' | 'small' | 'xsmall' | 'xxsmall'

function buttonProps(tone: Tone) {
  switch (tone) {
    case 'primary': return { variant: 'primary', mode: 'filled' } as const
    case 'danger': return { variant: 'error', mode: 'stroke' } as const
    case 'ghost': return { variant: 'neutral', mode: 'ghost' } as const
    case 'soft': return { variant: 'primary', mode: 'lighter' } as const
    default: return { variant: 'neutral', mode: 'stroke' } as const
  }
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: Tone
  size?: Size
  icon?: RemixiconComponentType
  iconRight?: RemixiconComponentType
}

export function Button({ tone = 'neutral', size = 'small', icon: Icon, iconRight: IconRight, children, type = 'button', className, ...rest }: ButtonProps) {
  const touch = useTouchSize(size)
  return (
    <AButton.Root type={type} size={touch} className={cn('btn-press', className)} {...buttonProps(tone)} {...rest}>
      {Icon && <AButton.Icon as={Icon} />}
      {children}
      {IconRight && <AButton.Icon as={IconRight} />}
    </AButton.Root>
  )
}

/** A router link that looks like a button. */
export function ButtonLink({ tone = 'neutral', size = 'small', icon: Icon, children, className, ...rest }: LinkProps & { tone?: Tone; size?: Size; icon?: RemixiconComponentType }) {
  return (
    <AButton.Root asChild size={size} className={cn('btn-press no-underline hover:no-underline', className)} {...buttonProps(tone)}>
      <Link {...rest}>
        {Icon && <AButton.Icon as={Icon} />}
        {children}
      </Link>
    </AButton.Root>
  )
}

/** Small inline text action (e.g. "Remove", "JSON"). */
export function TextButton({ tone = 'primary', children, className, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'primary' | 'gray' | 'danger' }) {
  return (
    <LinkButton.Root
      type={type}
      variant={tone === 'gray' ? 'gray' : tone === 'danger' ? 'error' : 'primary'}
      size="medium"
      className={className}
      {...rest}
    >
      {children}
    </LinkButton.Root>
  )
}

/** Square icon-only button with a tooltip. */
export function IconButton({ icon: Icon, label, onClick, disabled, tone = 'ghost', className }: { icon: RemixiconComponentType; label: string; onClick?: () => void; disabled?: boolean; tone?: 'ghost' | 'stroke' | 'danger'; className?: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <CompactButton.Root
          type="button"
          variant={tone === 'stroke' ? 'stroke' : 'ghost'}
          size="large"
          aria-label={label}
          onClick={onClick}
          disabled={disabled}
          className={cn(tone === 'danger' && 'hover:text-error-base', className)}
        >
          <CompactButton.Icon as={Icon} />
        </CompactButton.Root>
      </Tooltip.Trigger>
      <Tooltip.Content size="small">{label}</Tooltip.Content>
    </Tooltip.Root>
  )
}

/* ---------------------------------------------------------------- feedback */

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null
  const message = error instanceof Error ? error.message : String(error)
  return <Notice tone="error">{message}</Notice>
}

const NOTICE_ICON = { error: RiErrorWarningFill, success: RiCheckboxCircleFill, warning: RiAlertFill, information: RiInformationFill }

export function Notice({ tone = 'information', children, className }: { tone?: 'error' | 'success' | 'warning' | 'information'; children: ReactNode; className?: string }) {
  return (
    <Alert.Root variant="lighter" status={tone} size="small" className={cn('notice-in mb-4', className)} role={tone === 'error' ? 'alert' : 'status'}>
      <Alert.Icon as={NOTICE_ICON[tone]} />
      <div className="min-w-0 flex-1">{children}</div>
    </Alert.Root>
  )
}

/** Muted explanatory text under a header or field. */
export function HintText({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('text-paragraph-xs text-text-sub-600', className)}>{children}</p>
}

export function fieldError(error: unknown, name: string): string | undefined {
  return error instanceof ApiError ? error.fields[name]?.join(' ') : undefined
}

/* ------------------------------------------------------------------- forms */

const FieldContext = createContext<{ id?: string; hasError?: boolean }>({})
/** id and error state of the surrounding <Field>, for custom controls. */
export const useField = () => useContext(FieldContext)

interface FieldProps {
  label: string
  error?: string
  children: ReactNode
  wide?: boolean
  /** Span the full row of the form grid. */
  full?: boolean
  hint?: string
  required?: boolean
  className?: string
}

export function Field({ label, error, children, wide, full, hint, required, className }: FieldProps) {
  const id = useId()
  return (
    <FieldContext.Provider value={{ id, hasError: Boolean(error) }}>
      <div className={cn('flex min-w-0 flex-col gap-1', wide && 'sm:col-span-2', full && 'col-span-full', className)}>
        <Label.Root htmlFor={id} className="text-label-sm">
          {label}
          {required && <Label.Asterisk />}
        </Label.Root>
        {children}
        {hint && !error && <span className="text-paragraph-xs text-text-sub-600">{hint}</span>}
        {error && <span className="text-paragraph-xs text-error-base">{error}</span>}
      </div>
    </FieldContext.Provider>
  )
}

/** Responsive grid for form fields. */
export function FormGrid({ children, className, as: As = 'div', disabled }: { children: ReactNode; className?: string; as?: 'div' | 'fieldset'; disabled?: boolean }) {
  return (
    <As
      {...(As === 'fieldset' ? { disabled } : {})}
      className={cn('m-0 grid min-w-0 grid-cols-1 gap-x-4 gap-y-4 border-0 p-0 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4', className)}
    >
      {children}
    </As>
  )
}

type InputSize = 'medium' | 'small' | 'xsmall'

type TextProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'size'> & {
  value: string | number | null | undefined
  onChange?: (value: string) => void
  size?: InputSize
  icon?: RemixiconComponentType
  /** Text shown after the value inside the box, e.g. "%" or "kg". */
  suffix?: ReactNode
  align?: 'left' | 'right'
  hasError?: boolean
  inputClassName?: string
  ref?: Ref<HTMLInputElement>
}

export function TextInput({ value, onChange, size = 'small', icon: Icon, suffix, align, hasError, className, inputClassName, id, ref, ...rest }: TextProps) {
  const field = useField()
  const touch = useTouchSize(size)
  return (
    <Input.Root size={touch} hasError={hasError ?? field.hasError} className={cn('min-w-0', className)}>
      <Input.Wrapper>
        {Icon && <Input.Icon as={Icon} />}
        <Input.Input
          ref={ref}
          id={id ?? field.id}
          value={value ?? ''}
          onChange={(e) => onChange?.(e.target.value)}
          className={cn(align === 'right' && 'text-right tabular-nums', inputClassName)}
          {...rest}
          // A number box selects what it holds on focus, so typing 120 over the default 1 gives 120, not 1201.
          onFocus={(e) => { if (rest.type === 'number') e.currentTarget.select(); rest.onFocus?.(e) }}
        />
        {suffix && <Input.InlineAffix>{suffix}</Input.InlineAffix>}
      </Input.Wrapper>
    </Input.Root>
  )
}

export function TextArea({ value, onChange, rows = 3, disabled, className, ...rest }: { value: string | null | undefined; onChange: (v: string) => void; rows?: number; disabled?: boolean; className?: string; maxLength?: number; placeholder?: string }) {
  const field = useField()
  return (
    <Textarea.Root
      id={field.id}
      hasError={field.hasError}
      rows={rows}
      disabled={disabled}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      className={cn('min-h-0', className)}
      simple
      {...rest}
    />
  )
}

export function Checkbox({ label, checked, onChange, disabled, className }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; className?: string }) {
  const id = useId()
  return (
    <div className={cn('flex items-center gap-2 py-1', className)}>
      <ACheckbox.Root id={id} checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} />
      <Label.Root htmlFor={id} disabled={disabled} className="cursor-pointer text-paragraph-sm">
        {label}
      </Label.Root>
    </div>
  )
}

const NONE = '__none__'

interface SelectProps {
  options: { value: string | number; label: string }[]
  value: string | number | null | undefined
  onChange: (value: string) => void
  /** Adds an empty choice with this label (value ""). */
  placeholder?: string
  disabled?: boolean
  size?: InputSize
  className?: string
  name?: string
  id?: string
  'aria-label'?: string
}

export function Select({ options, value, onChange, placeholder, disabled, size = 'small', className, id, ...rest }: SelectProps) {
  const field = useField()
  const current = value === null || value === undefined || value === '' ? (placeholder !== undefined ? NONE : '') : String(value)
  const touch = useTouchSize(size)
  return (
    <ASelect.Root size={touch} hasError={field.hasError} value={current} disabled={disabled} onValueChange={(v) => onChange(v === NONE ? '' : v)}>
      <ASelect.Trigger id={id ?? field.id} aria-label={rest['aria-label']} className={cn('min-w-0 overflow-hidden [&>span]:min-w-0 [&>span]:overflow-hidden', className)}>
        <ASelect.Value placeholder={placeholder ?? 'Select…'} />
      </ASelect.Trigger>
      <ASelect.Content className="max-h-80">
        {placeholder !== undefined && <ASelect.Item value={NONE}>{placeholder}</ASelect.Item>}
        {options.map((o) => (
          <ASelect.Item key={o.value} value={String(o.value)}>
            <SlideText className="flex-1">{o.label}</SlideText>
          </ASelect.Item>
        ))}
      </ASelect.Content>
    </ASelect.Root>
  )
}

/** Inline "From [date]" control used in filter bars. */
export function InlineField({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const id = useId()
  return (
    <FieldContext.Provider value={{ id }}>
      <div className={cn('flex items-center gap-2', className)}>
        <Label.Root htmlFor={id} className="whitespace-nowrap text-label-sm text-text-sub-600">
          {label}
        </Label.Root>
        {children}
      </div>
    </FieldContext.Provider>
  )
}

/* ---------------------------------------------------------------- surfaces */

interface CardProps {
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
  bodyClassName?: string
  /** Remove body padding (for edge-to-edge tables). */
  flush?: boolean
  icon?: RemixiconComponentType
}

export function Card({ title, description, actions, children, className, bodyClassName, flush, icon: Icon }: CardProps) {
  return (
    <section className={cn('app-card print-plain min-w-0 rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 px-5 py-3.5">
          {Icon && (
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-bg-weak-50 ring-1 ring-inset ring-stroke-soft-200">
              <Icon className="size-4 text-text-sub-600" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            {title && <h2 className="text-label-md text-text-strong-950">{title}</h2>}
            {description && <p className="text-paragraph-xs text-text-sub-600">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cn(flush ? '' : 'p-5', bodyClassName)}>{children}</div>
    </section>
  )
}

/** Bar of filters above a list. */
/** The filters above a list. With `onSearch`, the filters only change a draft: the list follows them when the user
 *  presses Search (or Enter in a box). The button is lit while there are changes not searched yet.
 *  `extra` goes at the far right (e.g. the Columns button), outside the search. */
export function FilterBar({ children, className, onSearch, dirty, extra }: {
  children: ReactNode; className?: string; onSearch?: () => void; dirty?: boolean; extra?: ReactNode
}) {
  const cls = cn('flex flex-wrap items-center gap-3 border-b border-stroke-soft-200 px-5 py-3', className)
  if (!onSearch) return <div className={cls}>{children}{extra && <><span className="flex-1" />{extra}</>}</div>
  return (
    <form role="search" className={cls} onSubmit={(e) => { e.preventDefault(); onSearch() }}>
      {children}
      <Button type="submit" tone={dirty ? 'primary' : 'neutral'} icon={RiSearchLine} aria-label="Search with these filters"
        title={dirty ? 'Filters changed: press Search (or Enter) to show the list for them' : undefined}>Search</Button>
      {extra && <><span className="flex-1" />{extra}</>}
    </form>
  )
}

/** A list's filters: `draft` is what the boxes show, `applied` what the list shows. `apply()` (the Search button) makes the
 *  draft the list's filters and keeps them in the page address, so a refresh, a shared link or Back shows the same list.
 *  A filter at its default is left out of the address. `apply({ status: '' })` changes some filters and searches at once. */
export function useFilters<T extends Record<string, string>>(defaults: T) {
  const [params, setParams] = useSearchParams()
  const keys = Object.keys(defaults) as (keyof T & string)[]
  const read = (): T => Object.fromEntries(keys.map((k) => [k, params.has(k) ? params.get(k)! : defaults[k]])) as T
  const applied = read()
  const sig = keys.map((k) => `${k}=${applied[k]}`).join('&')
  const [draft, setDraft] = useState<T>(applied)
  // The address changed from outside (a dashboard link, Back, a "show all" button): the boxes follow it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setDraft(read()), [sig])
  const set = useCallback((k: keyof T & string) => (v: string) => setDraft((d) => ({ ...d, [k]: v })), [])
  const apply = (changes?: Partial<T>) => {
    const next = { ...draft, ...changes } as T
    const url = new URLSearchParams(window.location.search)
    url.delete('page')
    for (const k of keys) {
      if (next[k] === defaults[k]) url.delete(k)
      else url.set(k, next[k])
    }
    setDraft(next)
    setParams(url)
  }
  const dirty = keys.some((k) => draft[k] !== applied[k])
  return { draft, applied, set, apply, dirty }
}

export function PageHeader({ title, code, description, children, icon: Icon, badge }: { title: ReactNode; code?: string; description?: ReactNode; children?: ReactNode; icon?: RemixiconComponentType; badge?: ReactNode }) {
  // A screen's main page is headed with its menu name (the old program's name); record pages keep their own title.
  const { pathname } = useLocation()
  const hit = findMenuItem(pathname)
  if (hit && hit.item.path === pathname && typeof title === 'string') title = hit.item.label
  return (
    <div className="page-head mb-6 flex flex-wrap items-center gap-x-4 gap-y-3 max-md:mb-5">
      {/* Icon and title stay side by side; on a phone the buttons go on their own row underneath. */}
      <div className="mr-auto flex min-w-0 flex-1 basis-[min(100%,28rem)] items-center gap-4 max-md:items-start max-md:gap-3">
        {Icon && (
          <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 max-md:size-10 max-md:rounded-xl">
            <Icon className="size-6 text-text-sub-600 max-md:size-5" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 max-md:gap-x-2 max-md:gap-y-1">
            <h1 className="text-title-h6 text-text-strong-950 max-md:text-[1.375rem] max-md:leading-7">{title}</h1>
            {code && <span className="rounded-md bg-bg-white-0 px-1.5 py-0.5 font-mono text-subheading-2xs text-text-soft-400 ring-1 ring-inset ring-stroke-soft-200">{code}</span>}
            {badge}
          </div>
          {description && <p className="mt-1 text-paragraph-sm text-text-sub-600 max-md:line-clamp-2">{description}</p>}
        </div>
      </div>
      {children && <div className="no-print flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

/** Label / value pairs. */
export function Facts({ items, className }: { items: [ReactNode, ReactNode][]; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-paragraph-sm', className)}>
      {items.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-text-sub-600">{k}</dt>
          <dd className="m-0 min-w-0 break-words text-text-strong-950">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/* ------------------------------------------------------------------ status */

type BadgeStatus = 'completed' | 'pending' | 'failed' | 'disabled'
const STATUS: Record<string, BadgeStatus> = {
  D: 'pending', P: 'completed', X: 'failed', O: 'completed', C: 'disabled',
  PENDING: 'pending', GENERATED: 'completed', FAILED: 'failed', CANCELLED: 'disabled',
  R: 'disabled', A: 'completed', OK: 'completed', NG: 'failed', HL: 'pending',
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return (
    <ABadge.Root variant="light" status={STATUS[status] ?? 'disabled'} className="capitalize">
      <ABadge.Dot />
      {label ?? status}
    </ABadge.Root>
  )
}

/* ------------------------------------------------------------------ tables */

/** Data table in the AlignUI style. `dense` is for grids with inputs in the rows. */
export function Table({ children, className, dense }: { children: ReactNode; className?: string; dense?: boolean }) {
  return (
    <div className={cn('w-full overflow-x-auto', className)}>
      <table className={cn('data-table w-full border-separate border-spacing-0', dense && 'dense')}>{children}</table>
    </div>
  )
}

export function Th({ align, className, children, ...rest }: ThHTMLAttributes<HTMLTableCellElement> & { align?: 'right' | 'center' }) {
  return (
    <th
      className={cn(
        'whitespace-nowrap bg-bg-weak-50 px-3 py-2 text-left text-paragraph-sm font-semibold text-text-sub-600 first:rounded-l-lg last:rounded-r-lg',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        className,
      )}
      {...rest}
    >
      {children}
    </th>
  )
}

export function Tr({ onClick, selected, className, children, ...rest }: HTMLAttributes<HTMLTableRowElement> & { selected?: boolean }) {
  return (
    <tr
      onClick={onClick}
      className={cn('group/row', onClick && 'cursor-pointer', selected && 'selected', className)}
      {...rest}
    >
      {children}
    </tr>
  )
}

export function Td({ align, strong, muted, className, children, ...rest }: TdHTMLAttributes<HTMLTableCellElement> & { align?: 'right' | 'center'; strong?: boolean; muted?: boolean }) {
  return (
    <td
      className={cn(
        'border-b border-stroke-soft-200 px-3 text-paragraph-sm text-text-strong-950 transition-colors duration-200',
        'group-hover/row:bg-bg-weak-50 group-[.selected]/row:bg-primary-alpha-10',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        strong && 'font-medium',
        muted && 'text-text-sub-600',
        className,
      )}
      {...rest}
    >
      {children}
    </td>
  )
}

export function EmptyRow({ colSpan, children = 'Nothing found.', icon: Icon }: { colSpan: number; children?: ReactNode; icon?: RemixiconComponentType }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 py-12 text-center">
        <div className="flex flex-col items-center gap-2 text-paragraph-sm text-text-sub-600">
          {Icon && <Icon className="size-8 text-text-disabled-300" />}
          {children}
        </div>
      </td>
    </tr>
  )
}

/** Footer row cell (totals). */
export function Tf({ align, className, children, ...rest }: TdHTMLAttributes<HTMLTableCellElement> & { align?: 'right' }) {
  return (
    <td className={cn('bg-bg-weak-50 px-3 py-3 text-label-sm text-text-strong-950 first:rounded-l-lg last:rounded-r-lg', align === 'right' && 'text-right', className)} {...rest}>
      {children}
    </td>
  )
}

/** Under a list: how many records there are, which ones are shown, and buttons to move between pages.
 *  The server sends 50 a page unless `pageSize` says otherwise; with `onPageSize` the user can pick 25 to 500. */
export function Pager({ page, count, hasPrev, hasNext, onPage, noun = 'records', pageSize = 50, onPageSize }: {
  page: number; count: number; hasPrev: boolean; hasNext: boolean; onPage: (page: number) => void; noun?: string
  pageSize?: number; onPageSize?: (size: number) => void
}) {
  if (!count) return null
  const pages = Math.max(1, Math.ceil(count / pageSize))
  const first = (page - 1) * pageSize + 1
  const last = Math.min(count, page * pageSize)
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <span className="text-paragraph-sm text-text-sub-600" aria-live="polite">
        Showing <b className="font-medium text-text-strong-950 tabular-nums">{first.toLocaleString('en-IN')}–{last.toLocaleString('en-IN')}</b> of{' '}
        <b className="font-medium text-text-strong-950 tabular-nums">{count.toLocaleString('en-IN')}</b> {noun}
        {pages > 1 && <> · page {page.toLocaleString('en-IN')} of {pages.toLocaleString('en-IN')}</>}
      </span>
      <div className="flex items-center gap-2">
        {onPageSize && (
          <label className="flex items-center gap-1.5 text-paragraph-sm text-text-sub-600">
            Rows
            <select aria-label="Rows per page" value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}
              className="h-8 rounded-lg bg-bg-white-0 px-2 text-paragraph-sm text-text-strong-950 ring-1 ring-inset ring-stroke-soft-200">
              {[25, 50, 100, 200, 500].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        {pages > 1 && <>
          <Button size="xsmall" disabled={!hasPrev} onClick={() => onPage(1)} aria-label="First page">First</Button>
          <Button size="xsmall" icon={RiArrowLeftSLine} disabled={!hasPrev} onClick={() => onPage(page - 1)}>Previous</Button>
          <Button size="xsmall" iconRight={RiArrowRightSLine} disabled={!hasNext} onClick={() => onPage(page + 1)}>Next</Button>
          <Button size="xsmall" disabled={!hasNext} onClick={() => onPage(pages)} aria-label="Last page">Last</Button>
        </>}
      </div>
    </div>
  )
}

/** A list's page and rows per page, kept in the page address (?page=, ?size=) so a refresh stays on the same page.
 *  Searching with new filters goes back to page 1 (useFilters drops ?page=). */
export function usePage(defaultSize = 50): { page: number; size: number; setPage: (p: number) => void; setSize: (n: number) => void } {
  const [params, setParams] = useSearchParams()
  const page = Math.max(1, Number(params.get('page')) || 1)
  const size = Number(params.get('size')) || defaultSize
  const write = (changes: Record<string, number>) => {
    const url = new URLSearchParams(window.location.search)
    for (const [k, v] of Object.entries(changes)) {
      if ((k === 'page' && v === 1) || (k === 'size' && v === defaultSize)) url.delete(k)
      else url.set(k, String(v))
    }
    setParams(url)
  }
  return { page, size, setPage: (p) => write({ page: p }), setSize: (n) => write({ size: n, page: 1 }) }
}

/* -------------------------------------------------------------------- stat */

export function StatCard({ label, value, sub, icon: Icon, to, tone = 'primary' }: { label: string; value: ReactNode; sub?: ReactNode; icon?: RemixiconComponentType; to?: string; tone?: 'primary' | 'success' | 'warning' | 'error' | 'feature' | 'information' }) {
  const toneClass = {
    primary: 'bg-primary-alpha-10 text-primary-base',
    success: 'bg-success-lighter text-success-base',
    warning: 'bg-warning-lighter text-warning-base',
    error: 'bg-error-lighter text-error-base',
    feature: 'bg-feature-lighter text-feature-base',
    information: 'bg-information-lighter text-information-base',
  }[tone]
  const body = (
    <>
      <div className="flex items-center gap-2">
        {Icon && (
          <div className={cn('flex size-8 items-center justify-center rounded-lg', toneClass)}>
            <Icon className="size-[18px]" />
          </div>
        )}
        <span className="text-label-sm text-text-sub-600">{label}</span>
      </div>
      <div className="mt-3 text-title-h5 tabular-nums text-text-strong-950">{value}</div>
      {sub && <div className="mt-1 text-paragraph-xs text-text-sub-600">{sub}</div>}
    </>
  )
  const cls = 'block rounded-2xl bg-bg-white-0 p-5 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 transition'
  return to ? (
    <Link to={to} className={cn(cls, 'text-inherit no-underline hover:no-underline hover:ring-stroke-sub-300 hover:shadow-regular-md')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

/* ------------------------------------------------------------------- modal */

export function Modal({ title, description, icon, onClose, children, footer, wide }: { title: string; description?: string; icon?: RemixiconComponentType; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <AModal.Root open onOpenChange={(open) => !open && onClose()}>
      <AModal.Content className={cn(wide ? 'max-w-[900px]' : 'max-w-[480px]')}>
        <AModal.Header icon={icon} title={title} description={description} />
        <AModal.Body className="max-h-[65vh] overflow-y-auto">{children}</AModal.Body>
        {footer && <AModal.Footer className="justify-end">{footer}</AModal.Footer>}
      </AModal.Content>
    </AModal.Root>
  )
}

/** Ask for a reason (used for cancelling documents). */
export function ReasonDialog({ title, onSubmit, onClose, busy, children, confirmLabel = 'Cancel document' }: { title: string; onSubmit: (reason: string) => void; onClose: () => void; busy?: boolean; children?: ReactNode; confirmLabel?: string }) {
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  return (
    <Modal
      title={title}
      icon={RiErrorWarningFill}
      description="Cancelled documents stay in the register with this reason."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Back</Button>
          <Button
            tone="danger"
            disabled={busy}
            onClick={() => {
              setTouched(true)
              if (reason.trim()) onSubmit(reason.trim())
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      <Field label="Reason" error={touched && !reason.trim() ? 'Enter a reason.' : undefined}>
        <TextInput autoFocus value={reason} onChange={setReason} maxLength={200} />
      </Field>
    </Modal>
  )
}

/* ------------------------------------------------------------------- hooks */

/** useState whose first value comes from the URL (?name=), so a home-screen tile can open a list already filtered. */
/** A filter kept in the page address (?name=value), so a refresh, a shared link or Back shows the same list.
 *  The fallback is used while the address doesn't carry the filter; choosing the fallback removes it from the address. */
export function useParamState(name: string, fallback = ''): [string, (v: string) => void] {
  const [params, setParams] = useSearchParams()
  const value = params.has(name) ? params.get(name)! : fallback
  const setValue = useCallback((v: string) => {
    // Read the address afresh: several filters can change in one click, each must keep the others.
    const next = new URLSearchParams(window.location.search)
    if (v === fallback) next.delete(name)
    else next.set(name, v)
    setParams(next, { replace: true })
  }, [name, fallback, setParams])
  return [value, setValue]
}

export function useDebounced<T>(value: T, ms = 400): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return debounced
}

/** Coat building up: a part hangs on its jig and an even finish rises over it, then fades for the next coat.
 *  Drawn in outline in the brand colour (index.css .ld-art); still for people who turn motion off. */
export function LoadingArt({ className }: { className?: string }) {
  return (
    <svg viewBox="22 5 52 57" className={cn('ld-art', className)} aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M25 9h46M38 9v12m20-12v12" opacity="0.45" />
      <rect x="29" y="21" width="38" height="33" rx="5" opacity="0.8" />
      <rect className="ld-coat" x="33" y="25" width="30" height="26" rx="2" fill="currentColor" stroke="none" />
      <circle cx="38" cy="27" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="58" cy="27" r="1.5" fill="currentColor" stroke="none" />
      <path d="M40 59h16" opacity="0.2" />
    </svg>
  )
}

/** Loading: `page` fills the screen (sign-in check, a whole screen loading), the default sits in a panel or list,
 *  `compact` in a small box. The art is large enough to read from a distance on the shop floor. */
export function Loading({ children = 'Loading…', compact, page }: { children?: ReactNode; compact?: boolean; page?: boolean }) {
  const list = !page && !compact
  const art = (
    <div role="status" aria-live="polite"
      className={cn('flex flex-col items-center justify-center text-center',
        page ? 'min-h-dvh gap-6 pb-[8vh]' : compact ? 'gap-2 py-6' : 'gap-3 py-12',
        // Phones: a list on its way shows grey cards (below) instead; the words stay for screen readers.
        list && 'max-md:sr-only')}>
      <LoadingArt className={cn('w-auto', page ? 'h-[clamp(160px,30vh,280px)]' : compact ? 'h-10' : 'h-28')} />
      <span className={cn('text-text-sub-600', page ? 'text-paragraph-lg' : 'text-paragraph-sm')}>{children}</span>
    </div>
  )
  if (!list) return art
  return (
    <>
      {art}
      {/* Phones: grey cards shaped like the list that is coming, instead of the picture. */}
      <div className="skeleton-list md:hidden" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton-card">
            <span className="skeleton-line w-2/5" /><span className="skeleton-line w-3/4" /><span className="skeleton-line w-1/2" />
          </div>
        ))}
      </div>
    </>
  )
}
