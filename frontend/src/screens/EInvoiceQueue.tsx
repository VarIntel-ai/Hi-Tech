import { NewEinvoiceMenu } from './EInvoiceNew'
import { ShareMenu } from '../components/ShareMenu'
import { ColumnsMenu, useColumns } from '../components/ColumnsMenu'
import { QrBox } from '../components/QrBox'
import { CardList, Cards, ListCard, useLoadMore } from '../components/CardList'
import { useIsPhone } from '../platform/screen'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiArrowLeftLine, RiArrowRightLine, RiArrowRightSLine, RiCheckLine, RiCheckboxCircleLine, RiCloseCircleLine, RiCodeSSlashLine,
  RiErrorWarningLine, RiExternalLinkLine, RiFileCopyLine, RiFileTextLine, RiQrCodeLine, RiRefreshLine, RiSearchLine,
  RiSendPlaneLine, RiTimeLine, RiTruckLine,
} from '@remixicon/react'
import { Fragment, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, downloadJson, fetchFile, qs, type Page } from '../api/client'
import type { EInvoiceRow } from '../api/types'
import { useSession } from '../auth/session'
import {
  Button, ButtonLink, Card, EmptyRow, ErrorBanner, Facts, FilterBar, Loading, Notice, PageHeader, ReasonDialog, Select, Table, Td, TextInput, Th, Tr,
  useDebounced, useParamState,
} from '../components/ui'
import { date, dateTime, fromNow, money, plusHours, qty, stillOpen } from '../format'

const IRN_VERIFY_URL = 'https://einvoice1.gst.gov.in/Others/VSignedInvoice'

/** Where an e-invoice stands, in the same words on the list and on its page. */
function einvState(r: Pick<EInvoiceRow, 'status'>): { label: string; cls: string; dot: string } {
  switch (r.status) {
    case 'GENERATED': return { label: 'IRN generated', cls: 'bg-success-lighter text-success-base', dot: 'bg-success-base' }
    case 'FAILED': return { label: 'Failed', cls: 'bg-error-lighter text-error-base', dot: 'bg-error-base' }
    case 'CANCELLED': return { label: 'Cancelled', cls: 'bg-bg-soft-200 text-text-sub-600', dot: 'bg-text-soft-400' }
    default: return { label: 'Queued', cls: 'bg-primary-alpha-10 text-primary-base', dot: 'bg-primary-base' }
  }
}

function EinvChip({ r }: { r: Pick<EInvoiceRow, 'status'> }) {
  const st = einvState(r)
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-label-xs ${st.cls}`}>
      <span className={`size-1.5 rounded-full ${st.dot}`} />{st.label}
    </span>
  )
}

const docPath = (r: Pick<EInvoiceRow, 'document_type' | 'document_id'>) => `/sales/${r.document_type === 'invoice' ? 'invoices' : 'notes'}/${r.document_id}`

/** E-invoices: every IRN request for posted invoices and notes. */
export function EInvoiceQueue() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const [status, setStatus] = useParamState('status')
  // From the dashboard's "e-way bills end today" row: the bills whose e-way bill (made with the e-invoice) ends today.
  const [endsToday, setEndsToday] = useParamState('ends_today')
  const isPhone = useIsPhone()
  const cards = useLoadMore<EInvoiceRow>('/gst/einvoices/', { search: debounced, status, ends_today: endsToday }, isPhone)
  const list = useQuery({
    queryKey: ['/gst/einvoices', debounced, status, endsToday],
    queryFn: () => api<Page<EInvoiceRow>>(`/gst/einvoices/${qs({ search: debounced, status, ends_today: endsToday })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
    enabled: !isPhone,
  })
  const useCount = (s: string) => useQuery({
    queryKey: ['/gst/einvoices', 'count', s],
    queryFn: () => api<Page<unknown>>(`/gst/einvoices/${qs({ status: s, page_size: '1' })}`),
    refetchInterval: 15_000,
  }).data?.count
  const counts = { GENERATED: useCount('GENERATED'), PENDING: useCount('PENDING'), FAILED: useCount('FAILED'), CANCELLED: useCount('CANCELLED') }
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['/gst/einvoices'] })
  const retry = useMutation({ mutationFn: (id: number) => api(`/gst/einvoices/${id}/retry/`, { method: 'POST' }), onSettled: refresh })
  const processNow = useMutation({ mutationFn: () => api<{ processed: number }>('/gst/einvoices/process-now/', { method: 'POST' }), onSettled: refresh })

  const tiles: { key: keyof typeof counts; label: string; icon: typeof RiQrCodeLine; tone: string }[] = [
    { key: 'GENERATED', label: 'IRN generated', icon: RiCheckboxCircleLine, tone: 'bg-success-lighter text-success-base' },
    { key: 'PENDING', label: 'Queued', icon: RiTimeLine, tone: 'bg-primary-alpha-10 text-primary-base' },
    { key: 'FAILED', label: 'Failed', icon: RiErrorWarningLine, tone: 'bg-error-lighter text-error-base' },
    { key: 'CANCELLED', label: 'Cancelled', icon: RiCloseCircleLine, tone: 'bg-bg-soft-200 text-text-sub-600' },
  ]
  const rows = list.data?.results ?? []

  // The user picks and orders the columns; the document always comes first, the arrow always last.
  const einvCols = useColumns('einvoices', [
    { key: 'document', label: 'Document', fixed: true },
    { key: 'party', label: 'Party' },
    { key: 'amount', label: 'Amount' },
    { key: 'irn', label: 'IRN' },
    { key: 'ewb', label: 'E-way bill' },
    { key: 'status', label: 'Status' },
  ])
  const einvHead: Record<string, ReactNode> = {
    document: <Th>Document</Th>, party: <Th>Party</Th>, amount: <Th align="right">Amount (₹)</Th>, irn: <Th>IRN</Th>,
    ewb: <Th>E-way bill</Th>, status: <Th>Status</Th>, go: <Th />,
  }
  const einvCell = (k: string, r: EInvoiceRow): ReactNode => {
    switch (k) {
      case 'document': return (
<Td>
                    <div className="whitespace-nowrap text-label-sm text-text-strong-950">{r.document_number}</div>
                    <div className="whitespace-nowrap text-paragraph-xs text-text-sub-600">{date(r.document_date)} · {r.document_type === 'invoice' ? 'Invoice' : r.document_type === 'note' ? 'Note' : 'Typed by hand'}{r.recorded ? ' · IRN from portal' : ''}</div>
                  </Td>
      )
      case 'party': return (
<Td><div className="max-w-64 truncate text-paragraph-sm text-text-strong-950">{r.party_name}</div></Td>
      )
      case 'amount': return (
<Td align="right" strong className="whitespace-nowrap tabular-nums">{money(r.amount)}</Td>
      )
      case 'irn': return (
<Td>
                    {r.irn ? <>
                      <div className="whitespace-nowrap font-mono text-paragraph-sm text-text-strong-950" title={r.irn}>{r.irn.slice(0, 12)}…{r.irn.slice(-6)}</div>
                      <div className="whitespace-nowrap text-paragraph-xs text-text-sub-600">Ack {r.ack_no} · {dateTime(r.ack_date)}</div>
                    </> : r.error ? (
                      <div className="line-clamp-2 max-w-80 text-paragraph-xs text-error-base" title={r.error}>{r.error}</div>
                    ) : (
                      <div className="whitespace-nowrap text-paragraph-xs text-text-sub-600">Next try {fromNow(r.next_attempt_at)}{r.attempts ? ` · ${r.attempts} tries` : ''}</div>
                    )}
                  </Td>
      )
      case 'ewb': return (
<Td>
                    {r.ewb_no ? <>
                      <div className="whitespace-nowrap font-mono text-paragraph-sm text-text-strong-950">{r.ewb_no}</div>
                      <div className={`whitespace-nowrap text-paragraph-xs ${r.ewb_cancelled_at || !stillOpen(r.ewb_valid_until) ? 'text-error-base' : 'text-text-sub-600'}`}>
                        {r.ewb_cancelled_at ? 'Cancelled' : r.ewb_valid_until ? `Valid ${fromNow(r.ewb_valid_until)}` : 'Vehicle to come'}</div>
                    </> : r.other_ewb ? <>
                      <div className="whitespace-nowrap font-mono text-paragraph-sm text-text-strong-950">{r.other_ewb.no}</div>
                      <div className={`whitespace-nowrap text-paragraph-xs ${r.other_ewb.status === 'CANCELLED' || (r.other_ewb.valid_until && !stillOpen(r.other_ewb.valid_until)) ? 'text-error-base' : 'text-text-sub-600'}`}>
                        {r.other_ewb.status === 'CANCELLED' ? 'Cancelled' : r.other_ewb.valid_until ? `Valid ${fromNow(r.other_ewb.valid_until)}` : 'Vehicle to come'} · separate</div>
                    </> : <span className="text-paragraph-xs text-text-soft-400">—</span>}
                  </Td>
      )
      case 'status': return (
<Td><EinvChip r={r} /></Td>
      )
      case 'go': return (
<Td align="right">
                    <div className="flex items-center justify-end gap-2">
                      {(r.status === 'FAILED' || r.status === 'PENDING') && can('gst.retry_einvoice') && (
                        <Button size="xxsmall" icon={RiRefreshLine} onClick={(e) => { e.stopPropagation(); retry.mutate(r.id) }} disabled={retry.isPending}>Retry</Button>
                      )}
                      <RiArrowRightSLine className="size-5 text-text-soft-400 transition group-hover:translate-x-0.5 group-hover:text-primary-base" />
                    </div>
                  </Td>
      )
      default: return null
    }
  }
  return (
    <div>
      <PageHeader title="E-invoices" code="S5052E" icon={RiQrCodeLine}
        description="Every IRN for posted invoices and notes. The worker sends queued ones on its own and retries failures.">
        {can('gst.retry_einvoice') && <>
          <Button icon={RiSendPlaneLine} onClick={() => processNow.mutate()} disabled={processNow.isPending}>
            {processNow.isPending ? 'Sending…' : `Send queued now${counts.PENDING ? ` (${counts.PENDING})` : ''}`}</Button>
          <NewEinvoiceMenu />
        </>}
      </PageHeader>
      <ErrorBanner error={list.error ?? retry.error ?? processNow.error} />
      {processNow.data && <Notice tone="success">{processNow.data.processed} sent.</Notice>}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => {
          const on = status === t.key && !endsToday
          return (
            <button key={t.key} type="button" aria-pressed={on} onClick={() => { setEndsToday(''); setStatus(on ? '' : t.key) }}
              className={`flex items-center gap-3 rounded-2xl bg-bg-white-0 p-4 text-left shadow-regular-xs ring-1 ring-inset transition hover:shadow-regular-md ${on ? 'ring-2 ring-primary-base' : 'ring-stroke-soft-200 hover:ring-stroke-sub-300'}`}>
              <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${t.tone}`}><t.icon className="size-5" /></span>
              <span className="min-w-0">
                <span className="block text-title-h5 tabular-nums text-text-strong-950">{counts[t.key] ?? '–'}</span>
                <span className="block text-paragraph-xs text-text-sub-600">{t.label}</span>
              </span>
            </button>
          )
        })}
      </div>

      {endsToday && (
        <Notice tone="warning">
          E-way bills that end today. Deliver the goods or extend them before midnight.{' '}
          <button type="button" className="font-medium text-primary-base underline" onClick={() => setEndsToday('')}>Show all</button>
        </Notice>
      )}
      {isPhone ? (
        <>
          <div className="mb-3 flex flex-col gap-2">
            <TextInput icon={RiSearchLine} className="w-full" placeholder="Invoice, party, IRN, e-way bill" aria-label="Search" value={search} onChange={setSearch} />
            <Select aria-label="Status" className="w-full" value={status} placeholder="All statuses" onChange={setStatus}
              options={tiles.map((t) => ({ value: t.key, label: t.label }))} />
          </div>
          <CardList list={cards} noun="e-invoices" getKey={(r) => r.id} empty="No e-invoices here."
            onOpen={(r) => navigate(`/gst/einvoices/${r.id}`)}
            render={(r) => (
              <ListCard title={r.document_number} right={`₹${money(r.amount)}`} subtitle={r.party_name}
                meta={r.status === 'FAILED' && r.error ? <span className="text-error-base">{r.error}</span>
                  : <>{date(r.document_date)}{r.ewb_no ? ` · EWB ${r.ewb_no}` : ''}</>}
                status={<EinvChip r={r} />} />
            )} />
        </>
      ) : (
      <Card flush>
        <FilterBar>
          <TextInput icon={RiSearchLine} className="w-72" placeholder="Invoice, party, IRN, e-way bill" aria-label="Search" value={search} onChange={setSearch} />
          <Select aria-label="Status" className="w-44" value={status} placeholder="All statuses" onChange={setStatus}
            options={tiles.map((t) => ({ value: t.key, label: t.label }))} />
          <span className="flex-1" />
          <ColumnsMenu columns={einvCols} />
        </FilterBar>
        <div className="p-2">
          <Table>
            <thead><tr>{[...einvCols.visible, 'go'].map((k) => <Fragment key={k}>{einvHead[k]}</Fragment>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.id} onClick={() => navigate(`/gst/einvoices/${r.id}`)} className="group">
                  {[...einvCols.visible, 'go'].map((k) => <Fragment key={k}>{einvCell(k, r)}</Fragment>)}
                </Tr>
              ))}
              {list.data?.results.length === 0 && <EmptyRow colSpan={einvCols.count + 1} icon={RiQrCodeLine}>No e-invoices here.</EmptyRow>}
            </tbody>
          </Table>
        </div>
      </Card>
      )}
    </div>
  )
}

/* ---------- Detail ---------- */

type Party = { Gstin?: string; LglNm?: string; Nm?: string; Addr1?: string; Addr2?: string; Loc?: string; Pin?: number | string; Stcd?: string; Pos?: string }
type Item = { SlNo?: string; PrdDesc?: string; HsnCd?: string; Qty?: number; Unit?: string; UnitPrice?: number; AssAmt?: number; GstRt?: number; CgstAmt?: number; SgstAmt?: number; IgstAmt?: number; TotItemVal?: number }
type Payload = {
  DocDtls?: { Typ?: string; No?: string; Dt?: string }; TranDtls?: { SupTyp?: string; RegRev?: string }
  SellerDtls?: Party; BuyerDtls?: Party; DispDtls?: Party; ShipDtls?: Party; ItemList?: Item[]
  ValDtls?: { AssVal?: number; CgstVal?: number; SgstVal?: number; IgstVal?: number; OthChrg?: number; RndOffAmt?: number; TotInvVal?: number }
  EwbDtls?: { Distance?: number; TransMode?: string; VehNo?: string; TransName?: string; TransId?: string }
  RefDtls?: { PrecDocDtls?: { InvNo?: string; InvDt?: string }[] }
}
const DOC_TYP: Record<string, string> = { INV: 'Tax invoice', CRN: 'Credit note', DBN: 'Debit note' }

function PartyBlock({ title, p }: { title: string; p?: Party }) {
  if (!p) return null
  return (
    <div className="flex flex-col gap-0.5 text-paragraph-sm">
      <div className="text-label-xs uppercase tracking-wide text-text-soft-400">{title}</div>
      <div className="text-label-md text-text-strong-950">{p.LglNm || p.Nm || '—'}</div>
      {p.Gstin && <div className="font-mono text-paragraph-xs text-text-sub-600">{p.Gstin}</div>}
      {(p.Addr1 || p.Addr2) && <div className="text-text-sub-600">{[p.Addr1, p.Addr2].filter(Boolean).join(', ')}</div>}
      <div className="text-text-strong-950">{[p.Loc, p.Pin].filter(Boolean).join(' ')}{p.Stcd ? ` · state ${p.Stcd}` : ''}</div>
    </div>
  )
}

function CopyText({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" aria-label={label} title={label} className="rounded-md p-1 text-primary-base hover:bg-primary-alpha-10"
      onClick={() => { void navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500) }}>
      {done ? <RiCheckLine className="size-4" /> : <RiFileCopyLine className="size-4" />}
    </button>
  )
}

export function EInvoiceDetail() {
  const { id } = useParams()
  const queryClient = useQueryClient()
  const { can } = useSession()
  const [err, setErr] = useState<unknown>(null)
  const [qrCopied, setQrCopied] = useState(false)
  const isPhone = useIsPhone()
  const q = useQuery({ queryKey: ['/gst/einvoices', id], queryFn: () => api<EInvoiceRow>(`/gst/einvoices/${id}/`) })
  const [cancelling, setCancelling] = useState(false)
  const cancel = useMutation({
    mutationFn: (reason: string) => api<EInvoiceRow>(`/gst/einvoices/${id}/cancel/`, { method: 'POST', json: { reason_code: '2', remarks: reason.slice(0, 100) } }),
    onSuccess: (r) => { queryClient.setQueryData(['/gst/einvoices', id], r); void queryClient.invalidateQueries({ queryKey: ['/gst/einvoices'] }); setCancelling(false) },
  })
  const retry = useMutation({
    mutationFn: () => api<EInvoiceRow>(`/gst/einvoices/${id}/retry/`, { method: 'POST' }),
    onSuccess: (r) => { queryClient.setQueryData(['/gst/einvoices', id], r); void queryClient.invalidateQueries({ queryKey: ['/gst/einvoices'] }) },
  })
  if (q.isLoading) return <Loading />
  if (!q.data) return <ErrorBanner error={q.error} />
  const r = q.data
  const p = (r.request_payload ?? {}) as Payload
  const made = r.status === 'GENERATED'
  const cancelled = r.status === 'CANCELLED'
  const cancelUntil = plusHours(r.ack_date, 24)
  const v = p.ValDtls ?? {}
  const items = p.ItemList ?? []

  const copyQr = async () => {
    await navigator.clipboard.writeText(await (await fetchFile(`/gst/einvoices/${r.id}/qr/?text=1`)).text())
    setQrCopied(true); setTimeout(() => setQrCopied(false), 1500)
  }
  const tile = (k: string, val: ReactNode, tone = 'text-text-strong-950') => (
    <div><div className="text-paragraph-xs text-text-sub-600">{k}</div><div className={`text-label-sm tabular-nums ${tone}`}>{val}</div></div>
  )

  return (
    <div>
      <PageHeader title={`E-invoice ${r.document_number}`} code="S5052E" icon={RiQrCodeLine}
        description={`${DOC_TYP[p.DocDtls?.Typ ?? ''] ?? 'Document'} for ${r.party_name}`}
        badge={<EinvChip r={r} />}>
        <ButtonLink icon={RiArrowLeftLine} to="/gst/einvoices">List</ButtonLink>
        {r.document_type !== 'manual' && <ButtonLink icon={RiFileTextLine} to={docPath(r)}>{r.document_type === 'invoice' ? 'Invoice' : 'Note'}</ButtonLink>}
        {r.manual && made && can('gst.retry_einvoice') && (
          <Button tone="danger" icon={RiCloseCircleLine} disabled={!stillOpen(cancelUntil)} title={stillOpen(cancelUntil) ? undefined : 'The IRP allows cancelling only within 24 hours'}
            onClick={() => setCancelling(true)}>{stillOpen(cancelUntil) ? `Cancel IRN · ${fromNow(cancelUntil).replace(/^in /, '')} left` : 'Cancel IRN · 24 h over'}</Button>
        )}
      </PageHeader>
      {cancelling && (
        <ReasonDialog title={`Cancel IRN of ${r.document_number}`} confirmLabel="Cancel IRN" busy={cancel.isPending}
          onClose={() => setCancelling(false)} onSubmit={(reason) => cancel.mutate(reason)}>
          <Notice tone="warning">The IRN is cancelled on the IRP. The same document number cannot get an IRN again.</Notice>
        </ReasonDialog>
      )}
      {r.recorded && <Notice tone="information">This IRN was made on the IRP portal and entered here. The ERP did not send it.</Notice>}
      <ErrorBanner error={err ?? retry.error ?? cancel.error} />

      <div className="flex flex-col gap-6">
        {/* The IRN at a glance */}
        <div className="overflow-hidden rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
          {made || cancelled ? (
            <div className="flex flex-wrap items-start gap-6 px-5 py-5">
              <QrBox path={`/gst/einvoices/${r.id}/qr/`} alt="Signed QR code" />
              <div className="flex min-w-0 flex-1 basis-64 flex-col gap-4">
                <div>
                  <div className="text-paragraph-xs text-text-sub-600">IRN</div>
                  <div className="flex items-start gap-1">
                    <span className="break-all font-mono text-label-md text-text-strong-950">{r.irn}</span>
                    <CopyText text={r.irn} label="Copy IRN" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
                  {tile('Ack no.', <span className="break-all font-mono">{r.ack_no}</span>)}
                  {tile('Ack date', dateTime(r.ack_date))}
                  {tile('Amount', `₹ ${money(r.amount)}`)}
                  {cancelled
                    ? tile('Cancelled', dateTime(r.cancelled_at), 'text-error-base')
                    : tile('Can cancel', stillOpen(cancelUntil) ? `until ${dateTime(cancelUntil)}` : '24 h over', stillOpen(cancelUntil) ? 'text-text-strong-950' : 'text-text-sub-600')}
                </div>
              </div>
            </div>
          ) : (
            <div className={`flex flex-wrap items-center gap-3 px-5 py-4 ${r.status === 'FAILED' ? 'bg-error-lighter' : 'bg-primary-alpha-10'}`}>
              {r.status === 'FAILED' ? <RiErrorWarningLine className="size-6 text-error-base" /> : <RiTimeLine className="size-6 text-primary-base" />}
              <div className="min-w-0 flex-1">
                <div className={`text-label-md ${r.status === 'FAILED' ? 'text-error-base' : 'text-primary-base'}`}>{r.status === 'FAILED' ? 'The IRP did not issue the IRN' : 'Waiting to be sent'}</div>
                <div className="text-paragraph-xs text-text-sub-600">{r.error || `Next try ${fromNow(r.next_attempt_at)}`}{r.attempts ? ` · ${r.attempts} tries so far` : ''}</div>
              </div>
              {can('gst.retry_einvoice') && <Button tone="primary" icon={RiRefreshLine} onClick={() => retry.mutate()} disabled={retry.isPending}>{retry.isPending ? 'Sending…' : 'Send now'}</Button>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t border-stroke-soft-200 bg-bg-weak-50 px-5 py-3">
            <ShareMenu pdf={r.document_type === 'manual' ? undefined : `${docPath(r)}/pdf/?copies=1`} onPrint={r.document_type === 'manual' ? () => window.print() : undefined} fileName={`E-invoice ${r.document_number}`} onError={setErr}
              extra={[
                ...(made || cancelled ? [
                  { label: qrCopied ? 'Copied' : 'Copy signed QR', icon: qrCopied ? RiCheckLine : RiFileCopyLine, onSelect: () => void copyQr() },
                  { label: 'Verify on portal', hint: 'paste the signed QR there', icon: RiExternalLinkLine, onSelect: () => window.open(IRN_VERIFY_URL, '_blank', 'noreferrer') },
                ] : []),
                { label: 'Download JSON sent', icon: RiCodeSSlashLine, onSelect: () => downloadJson(`einvoice-${r.document_number.replaceAll('/', '-')}.json`, r.request_payload) },
              ]} />
          </div>
        </div>

        {/* Seller and buyer, side by side */}
        <div className="grid overflow-hidden rounded-2xl bg-bg-white-0 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200 lg:grid-cols-2">
          <section className="flex flex-col gap-5 p-5">
            <h3 className="m-0 flex items-center gap-2 text-label-md text-text-strong-950"><RiFileTextLine className="size-5 text-text-sub-600" />Document</h3>
            <Facts items={[
              ['Type', DOC_TYP[p.DocDtls?.Typ ?? ''] ?? p.DocDtls?.Typ ?? '—'],
              ['Number', `${p.DocDtls?.No ?? r.document_number} · ${p.DocDtls?.Dt ?? date(r.document_date)}`],
              ['Supply', `${p.TranDtls?.SupTyp ?? 'B2B'}${p.TranDtls?.RegRev === 'Y' ? ' · reverse charge' : ''}`],
              ['Place of supply', p.BuyerDtls?.Pos ? `State ${p.BuyerDtls.Pos}` : '—'],
              ...(p.RefDtls?.PrecDocDtls?.length ? [['Against', p.RefDtls.PrecDocDtls.map((d) => `${d.InvNo} · ${d.InvDt}`).join(', ')] as [string, string]] : []),
            ]} />
          </section>
          <section className="grid gap-5 border-t border-stroke-soft-200 p-5 sm:grid-cols-2 lg:border-l lg:border-t-0">
            <PartyBlock title="Seller" p={p.SellerDtls} />
            <PartyBlock title="Buyer" p={p.BuyerDtls} />
            {p.DispDtls && <PartyBlock title="Dispatched from" p={p.DispDtls} />}
            {p.ShipDtls && <PartyBlock title="Shipped to" p={p.ShipDtls} />}
          </section>
        </div>

        {/* E-way bill made with the IRN */}
        {r.ewb_no && (
          <div className="flex flex-wrap items-center gap-4 rounded-2xl bg-bg-white-0 px-5 py-4 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary-alpha-10 text-primary-base"><RiTruckLine className="size-5" /></span>
            <div className="min-w-0">
              <div className="text-paragraph-xs text-text-sub-600">E-way bill made with the IRN</div>
              <div className="flex items-center gap-1 font-mono text-label-md text-text-strong-950">{r.ewb_no}<CopyText text={r.ewb_no} label="Copy e-way bill number" /></div>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-x-8 gap-y-1 sm:grid-cols-3">
              {tile('Vehicle', r.ewb_vehicle_no || p.EwbDtls?.VehNo || 'Transporter adds')}
              {tile('Distance', p.EwbDtls?.Distance ? `${p.EwbDtls.Distance} km` : '—')}
              {r.ewb_cancelled_at ? tile('Cancelled', dateTime(r.ewb_cancelled_at), 'text-error-base')
                : tile('Valid until', r.ewb_valid_until ? dateTime(r.ewb_valid_until) : 'Starts with the vehicle', stillOpen(r.ewb_valid_until) ? 'text-text-strong-950' : 'text-error-base')}
            </div>
            <ShareMenu pdf={`/gst/einvoices/${r.id}/ewb-pdf/`} fileName={`E-way bill ${r.ewb_no}`} onError={setErr} />
          </div>
        )}

        {!r.ewb_no && r.other_ewb && (
          <div className="flex flex-wrap items-center gap-4 rounded-2xl bg-bg-white-0 px-5 py-4 shadow-regular-xs ring-1 ring-inset ring-stroke-soft-200">
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary-alpha-10 text-primary-base"><RiTruckLine className="size-5" /></span>
            <div className="min-w-0">
              <div className="text-paragraph-xs text-text-sub-600">E-way bill (made separately)</div>
              <div className="flex items-center gap-1 font-mono text-label-md text-text-strong-950">{r.other_ewb.no}<CopyText text={r.other_ewb.no} label="Copy e-way bill number" /></div>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-x-8 gap-y-1 sm:grid-cols-3">
              {tile('Vehicle', r.other_ewb.vehicle_no || 'Transporter adds')}
              {r.other_ewb.status === 'CANCELLED' ? tile('Status', 'Cancelled', 'text-error-base')
                : tile('Valid until', r.other_ewb.valid_until ? dateTime(r.other_ewb.valid_until) : 'Starts with the vehicle', !r.other_ewb.valid_until || stillOpen(r.other_ewb.valid_until) ? 'text-text-strong-950' : 'text-error-base')}
            </div>
            <ButtonLink icon={RiArrowRightLine} to={`/gst/eway-bills/${r.other_ewb.id}`}>Open e-way bill</ButtonLink>
          </div>
        )}

        {/* Items and values */}
        <Card title={`Items · ${items.length}`} icon={RiFileTextLine} flush>
          <div className="p-2">
            {isPhone ? (
              <Cards items={items.map((it, i) => ({ it, i }))} getKey={({ i }) => i} empty="No items in the request." render={({ it }) => (
                <ListCard title={it.PrdDesc} right={`₹${money(it.TotItemVal)}`}
                  subtitle={`${qty(it.Qty)} ${it.Unit ?? ''} × ₹${money(it.UnitPrice)} · GST ${it.GstRt ?? 0}%`}
                  meta={`HSN ${it.HsnCd ?? '—'} · taxable ₹${money(it.AssAmt)}`} />
              )} />
            ) : (
            <Table>
              <thead><tr><Th>#</Th><Th>Item</Th><Th>HSN</Th><Th align="right">Qty</Th><Th align="right">Rate (₹)</Th><Th align="right">Taxable (₹)</Th><Th align="right">GST (₹)</Th><Th align="right">Total (₹)</Th></tr></thead>
              <tbody>
                {items.map((it, i) => (
                  <Tr key={i}>
                    <Td muted>{it.SlNo ?? i + 1}</Td>
                    <Td><div className="max-w-80 truncate text-label-sm text-text-strong-950" title={it.PrdDesc}>{it.PrdDesc}</div></Td>
                    <Td className="font-mono text-paragraph-xs">{it.HsnCd}</Td>
                    <Td align="right" className="whitespace-nowrap tabular-nums">{qty(it.Qty)} <span className="text-paragraph-xs text-text-soft-400">{it.Unit}</span></Td>
                    <Td align="right" className="tabular-nums">{money(it.UnitPrice)}</Td>
                    <Td align="right" className="tabular-nums">{money(it.AssAmt)}</Td>
                    <Td align="right" className="whitespace-nowrap tabular-nums">{money((it.CgstAmt ?? 0) + (it.SgstAmt ?? 0) + (it.IgstAmt ?? 0))} <span className="text-paragraph-xs text-text-soft-400">{it.GstRt}%</span></Td>
                    <Td align="right" className="tabular-nums">{money(it.TotItemVal)}</Td>
                  </Tr>
                ))}
                {items.length === 0 && <EmptyRow colSpan={8} icon={RiFileTextLine}>No items in the request.</EmptyRow>}
              </tbody>
            </Table>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-x-8 gap-y-2 border-t border-stroke-soft-200 px-5 py-4 text-paragraph-sm">
            {tile('Taxable', `₹ ${money(v.AssVal)}`)}
            {v.IgstVal ? tile('IGST', `₹ ${money(v.IgstVal)}`) : <>{tile('CGST', `₹ ${money(v.CgstVal)}`)}{tile('SGST', `₹ ${money(v.SgstVal)}`)}</>}
            {v.OthChrg ? tile('Other', `₹ ${money(v.OthChrg)}`) : null}
            {v.RndOffAmt ? tile('Round off', money(v.RndOffAmt)) : null}
            <div><div className="text-paragraph-xs text-text-sub-600">Invoice value</div><div className="text-title-h6 tabular-nums text-text-strong-950">₹ {money(v.TotInvVal ?? r.amount)}</div></div>
          </div>
        </Card>

        <div className="flex justify-between">
          <ButtonLink icon={RiArrowLeftLine} to="/gst/einvoices">All e-invoices</ButtonLink>
          {r.document_type !== 'manual' && <ButtonLink icon={RiArrowRightLine} to={docPath(r)}>Open the {r.document_type === 'invoice' ? 'invoice' : 'note'}</ButtonLink>}
        </div>
      </div>
    </div>
  )
}
