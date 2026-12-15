/** Challan / bill copies of a gate entry, and the photo tray they wait in.
 *  A file can be held only once: the server refuses a second upload of the same file, and a photo attached to an
 *  entry never comes back to the tray. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  RiAttachment2, RiCheckLine, RiDeleteBinLine, RiFilePdf2Line, RiImageLine, RiInboxArchiveLine, RiUploadCloud2Line, RiZoomInLine,
} from '@remixicon/react'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError, openFile, storage } from '../../api/client'
import { Button, cn, ErrorBanner, Modal, Notice } from '../../components/ui'

export interface GateCopy {
  id: number
  name: string
  size: number
  is_image: boolean
  entry: number | null
  entry_number: string | null
  uploaded_at: string
  uploaded_by: string
  url: string
}
interface UploadResult { added: GateCopy[]; refused: { name: string; reason: string }[] }

export const copiesKey = (entry?: number) => (entry ? ['/gate/copies', 'entry', entry] : ['/gate/copies', 'tray'])

export function useCopies(entry?: number, enabled = true) {
  return useQuery({
    queryKey: copiesKey(entry),
    queryFn: () => api<GateCopy[]>(`/gate/copies/?${entry ? `entry=${entry}` : 'tray=1'}`),
    enabled,
  })
}

/** The picture itself, fetched with the session headers. */
function Thumb({ copy }: { copy: GateCopy }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (!copy.is_image) return
    let url = ''
    let live = true
    const headers = new Headers()
    if (storage.token) headers.set('Authorization', `Token ${storage.token}`)
    if (storage.company) headers.set('X-Company', String(storage.company))
    void fetch(`/api${copy.url}`, { headers }).then(async (r) => {
      if (!r.ok || !live) return
      url = URL.createObjectURL(await r.blob())
      setSrc(url)
    })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [copy.url, copy.is_image])
  if (!copy.is_image) return <span className="copy-pdf"><RiFilePdf2Line className="size-10" />PDF</span>
  return src ? <img src={src} alt={copy.name} className="copy-img" /> : <span className="copy-pdf"><RiImageLine className="size-8 opacity-40" /></span>
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
const dayKey = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }
/** Nothing waiting: say so warmly, with a little life. */
function ClearPlate() {
  return (
    <div className="plate-clear" role="status">
      <div className="plate-art" aria-hidden>
        <span className="plate-ring" />
        <span className="plate-dish" />
        <RiCheckLine className="plate-tick" />
        <i className="plate-spark s1" /><i className="plate-spark s2" /><i className="plate-spark s3" />
      </div>
      <p className="plate-title">Your plate is clear!</p>
      <p className="plate-sub">No challan photos waiting. New ones from the gate will show up here.</p>
    </div>
  )
}

function dayLabel(iso: string) {
  const d = new Date(iso), now = new Date()
  const y = new Date(now); y.setDate(now.getDate() - 1)
  if (dayKey(iso) === dayKey(now.toISOString())) return 'Today'
  if (dayKey(iso) === dayKey(y.toISOString())) return 'Yesterday'
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

function CopyBox({ copy, action, selected, onSelect }: { copy: GateCopy; action?: React.ReactNode; selected?: boolean; onSelect?: () => void }) {
  return (
    <figure className={cn('copy-box', selected && 'is-selected')}>
      <button type="button" className="copy-view" onClick={() => (onSelect ? onSelect() : void openFile(copy.url))} title={onSelect ? (selected ? 'Untick' : 'Tick to attach') : 'Open full size'}>
        <Thumb copy={copy} />
        {onSelect && <span className="copy-tick" aria-hidden="true">{selected && <RiCheckLine className="size-4" />}</span>}
      </button>
      <figcaption className="copy-cap">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-label-sm text-text-strong-950" title={copy.name}>{copy.name}</span>
          <span className="block truncate text-paragraph-xs text-text-soft-400">
            {time(copy.uploaded_at)}{copy.uploaded_by ? ` · ${copy.uploaded_by}` : ''}
            {!onSelect && ` · ${new Date(copy.uploaded_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`}
          </span>
        </span>
        {onSelect && (
          <button type="button" className="copy-act" onClick={() => void openFile(copy.url)} title="Open full size" aria-label={`Open ${copy.name} full size`}>
            <RiZoomInLine className="size-4" />
          </button>
        )}
        {action}
      </figcaption>
    </figure>
  )
}

function groupByDay(list: GateCopy[], order: 'new' | 'old') {
  const sorted = [...list].sort((a, b) => (order === 'new' ? -1 : 1) * (Date.parse(a.uploaded_at) - Date.parse(b.uploaded_at)))
  const groups: { key: string; label: string; items: GateCopy[] }[] = []
  for (const c of sorted) {
    const key = dayKey(c.uploaded_at)
    const last = groups[groups.length - 1]
    if (last?.key === key) last.items.push(c)
    else groups.push({ key, label: dayLabel(c.uploaded_at), items: [c] })
  }
  return groups
}

/** The window. With an entry: its copies, upload straight onto it, and the tray to pick from. Without: the tray only. */
export function CopiesDialog({ entry, entryNumber, canEdit, onClose, pending, onPending, legacy }: {
  entry?: number; entryNumber?: string; canEdit: boolean; onClose: () => void
  /** The entry still has an older bill copy that could not become a copy (same file as another entry's): view only. */
  legacy?: boolean
  /** A gate entry not saved yet: the photos ticked here are handed back, and attached once it is saved. */
  pending?: number[]; onPending?: (ids: number[]) => void
}) {
  const picking = !entry && Boolean(onPending)
  const qc = useQueryClient()
  const mine = useCopies(entry, Boolean(entry))
  const tray = useCopies(undefined, canEdit || !entry)
  const input = useRef<HTMLInputElement>(null)
  const [refused, setRefused] = useState<UploadResult['refused']>([])
  const [added, setAdded] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [removing, setRemoving] = useState<number | null>(null)
  const [picked, setPicked] = useState<number[]>(pending ?? [])
  const [order, setOrder] = useState<'new' | 'old'>('new')

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['/gate/copies'] })
    if (entry) void qc.invalidateQueries({ queryKey: ['/gate/entries', String(entry)] })
  }
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const data = new FormData()
      files.forEach((f) => data.append('files', f))
      if (entry) data.append('entry', String(entry))
      const res = await fetch('/api/gate/copies/', {
        method: 'POST', body: data,
        headers: { Authorization: `Token ${storage.token}`, 'X-Company': String(storage.company) },
      })
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => res.statusText))
      return (await res.json()) as UploadResult
    },
    onSuccess: (r) => { setRefused(r.refused); setAdded(r.added.length); if (picking) setPicked((p) => [...p, ...r.added.map((a) => a.id)]); refresh() },
  })
  // several photos at once, all of this entry's one challan: its pages, the bill, the e-way bill. A second challan gets its own entry.
  const attach = useMutation({
    mutationFn: async (ids: number[]) => { for (const id of ids) await api<GateCopy>(`/gate/copies/${id}/attach/`, { method: 'POST', json: { entry } }) },
    onSettled: () => { setPicked([]); refresh() },
  })
  const remove = useMutation({
    mutationFn: (id: number) => api<void>(`/gate/copies/${id}/`, { method: 'DELETE' }),
    onSuccess: () => { setRemoving(null); setPicked([]); refresh() },
  })
  const send = (list: FileList | null) => { if (list?.length) { setRefused([]); setAdded(0); upload.mutate([...list]) } }

  const removeBtn = (c: GateCopy, label: string) => (
    removing === c.id
      ? <Button size="xsmall" tone="danger" onClick={() => remove.mutate(c.id)} disabled={remove.isPending}>Delete?</Button>
      : <button type="button" className="copy-act is-danger" onClick={() => setRemoving(c.id)} title={label} aria-label={label}><RiDeleteBinLine className="size-4" /></button>
  )

  return (
    <Modal wide icon={entry || picking ? RiAttachment2 : RiInboxArchiveLine} onClose={onClose}
      title={entry ? `Copies of gate entry ${entryNumber ?? ''}` : picking ? 'Challan photos for this new entry' : 'Photo tray'}
      description={picking
        ? 'Upload or tick this challan’s photos. They are attached to the entry when you save it.'
        : entry
        ? 'Copies of this entry’s challan: its pages, the bill, the e-way bill. Upload new ones, or tick photos in the tray and attach them together. A second challan needs its own gate entry.'
        : 'Challan photos shared by the gate, waiting to be attached to a gate entry. Once attached they leave the tray for good.'}>
      <div className="copies">
        <ErrorBanner error={upload.error ?? attach.error ?? remove.error} />
        {added > 0 && <Notice tone="success">{added === 1 ? '1 file' : `${added} files`} {entry ? 'attached' : picking ? 'uploaded and ticked' : 'added to the tray'}.</Notice>}
        {refused.length > 0 && (
          <Notice tone="error">
            <span className="font-medium">Refused:</span>
            <ul className="mt-1 list-disc pl-5">{refused.map((r) => <li key={r.name}><b>{r.name}</b>: {r.reason}</li>)}</ul>
          </Notice>
        )}

        {canEdit && (entry || picking) && (
          <div className={cn('copy-drop', dragging && 'is-over')}
            onDragOver={(e) => { e.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); send(e.dataTransfer.files) }}>
            <RiUploadCloud2Line className="size-6 text-text-soft-400" />
            <p className="text-paragraph-sm text-text-sub-600">Drop files here, or</p>
            <Button size="xsmall" icon={RiUploadCloud2Line} onClick={() => input.current?.click()} disabled={upload.isPending}>
              {upload.isPending ? 'Uploading…' : 'Choose files'}
            </Button>
            <span className="text-paragraph-xs text-text-soft-400">PDF, JPG or PNG, up to 10 MB each</span>
            <input ref={input} type="file" multiple accept=".pdf,.jpg,.jpeg,.png,image/*" hidden
              onChange={(e) => { send(e.target.files); e.target.value = '' }} />
          </div>
        )}

        {entry && (
          <section>
            <h3 className="copy-h">On this entry <span>{mine.data?.length ?? 0}</span></h3>
            {legacy && (
              <p className="copy-legacy">
                <RiFilePdf2Line className="size-4 shrink-0" />
                <span className="flex-1">An older bill copy is kept on this entry (view only).</span>
                <Button size="xsmall" onClick={() => void openFile(`/gate/entries/${entry}/bill-copy/`)}>View</Button>
              </p>
            )}
            {mine.data?.length
              ? <div className="copy-grid">{mine.data.map((c) => <CopyBox key={c.id} copy={c} action={canEdit && removeBtn(c, 'Delete this copy')} />)}</div>
              : !legacy && <p className="copy-empty">{mine.isLoading ? 'Loading…' : 'No copy attached yet.'}</p>}
          </section>
        )}

        {(canEdit || !entry) && (
          <section>
            <div className="copy-tray-head">
              <h3 className="copy-h">{entry || picking ? 'Waiting in the photo tray' : 'In the tray'} <span>{tray.data?.length ?? 0}</span></h3>
              {(tray.data?.length ?? 0) > 1 && <div className="copy-tabs" role="tablist" aria-label="Order">
                <button type="button" role="tab" aria-selected={order === 'new'} className={cn(order === 'new' && 'is-on')} onClick={() => setOrder('new')}>Newest first</button>
                <button type="button" role="tab" aria-selected={order === 'old'} className={cn(order === 'old' && 'is-on')} onClick={() => setOrder('old')}>Oldest first</button>
              </div>}
            </div>
            {tray.data?.length ? (
              groupByDay(tray.data, order).map((g) => (
                <div key={g.key} className="copy-day">
                  <p className="copy-day-label">{g.label} <span>{g.items.length} {g.items.length === 1 ? 'photo' : 'photos'}</span></p>
                  <div className="copy-grid">{g.items.map((c) => (
                    <CopyBox key={c.id} copy={c}
                      selected={picked.includes(c.id)}
                      onSelect={entry || picking ? () => setPicked((p) => (p.includes(c.id) ? p.filter((x) => x !== c.id) : [...p, c.id])) : undefined}
                      action={!entry && !picking && canEdit && removeBtn(c, 'Delete from the tray')} />
                  ))}</div>
                </div>
              ))
            ) : tray.isLoading ? <p className="copy-empty">Loading…</p> : <ClearPlate />}
            {picking && (
              <div className="copy-pickbar">
                <span className="flex-1 text-label-sm text-text-strong-950">{picked.length ? `${picked.length} ${picked.length === 1 ? 'photo' : 'photos'} ticked` : 'Nothing ticked'}</span>
                <Button size="xsmall" onClick={onClose}>Back</Button>
                <Button size="xsmall" tone="primary" icon={RiCheckLine} onClick={() => { onPending!(picked); onClose() }}>
                  {picked.length ? `Use ${picked.length === 1 ? 'photo' : `${picked.length} photos`}` : 'Use none'}
                </Button>
              </div>
            )}
            {entry && picked.length > 0 && (
              <div className="copy-pickbar">
                <span className="flex-1 text-label-sm text-text-strong-950">{picked.length} {picked.length === 1 ? 'photo' : 'photos'} ticked</span>
                <Button size="xsmall" onClick={() => setPicked([])}>Clear</Button>
                <Button size="xsmall" tone="primary" icon={RiCheckLine} onClick={() => attach.mutate(picked)} disabled={attach.isPending}>
                  {attach.isPending ? 'Attaching…' : `Attach ${picked.length === 1 ? 'photo' : `${picked.length} photos`}`}
                </Button>
              </div>
            )}
          </section>
        )}
      </div>
    </Modal>
  )
}
