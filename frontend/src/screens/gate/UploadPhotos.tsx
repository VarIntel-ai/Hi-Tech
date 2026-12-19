/** Upload challan photos from a phone, straight into the photo tray (S3002P).
 *  Made for the gate: one big button opens the camera; each photo uploads as soon as it is taken. The same photo is
 *  refused if it is already in the system. At the desk the photos are then attached to gate entries from the tray. */
import { apiUrl } from '../../platform/server'
import { useQueryClient } from '@tanstack/react-query'
import { RiCameraLine, RiCheckboxCircleFill, RiCloseCircleFill, RiImageAddLine, RiInboxArchiveLine, RiLoader4Line } from '@remixicon/react'
import { useRef, useState } from 'react'
import { ApiError, storage } from '../../api/client'
import { PageHeader } from '../../components/ui'
import { useCopies, type GateCopy } from './Copies'

interface Sent { key: string; name: string; preview: string; state: 'sending' | 'done' | 'refused'; reason?: string; at: Date }

export function UploadPhotos() {
  const qc = useQueryClient()
  const camera = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const [sent, setSent] = useState<Sent[]>([])
  const tray = useCopies()

  // one request per photo, each tracked on its own row (a single shared mutation would keep only the last one's callbacks)
  const sendOne = async (file: File, key: string) => {
    try {
      const data = new FormData()
      data.append('files', file)
      const res = await fetch(apiUrl('/gate/copies/'), {
        method: 'POST', body: data, headers: { Authorization: `Token ${storage.token}`, 'X-Company': String(storage.company) },
      })
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => res.statusText))
      const r = (await res.json()) as { added: GateCopy[]; refused: { name: string; reason: string }[] }
      setSent((s) => s.map((x) => (x.key !== key ? x : r.refused.length ? { ...x, state: 'refused', reason: r.refused[0]!.reason } : { ...x, state: 'done' })))
    } catch (e) {
      setSent((s) => s.map((x) => (x.key === key ? { ...x, state: 'refused', reason: e instanceof Error ? e.message : 'Upload failed' } : x)))
    } finally {
      void qc.invalidateQueries({ queryKey: ['/gate/copies'] })
    }
  }
  const send = (list: FileList | null) => {
    for (const file of [...(list ?? [])]) {
      const key = `${file.name}-${file.size}-${Date.now()}-${Math.random()}`
      setSent((s) => [{ key, name: file.name, preview: URL.createObjectURL(file), state: 'sending', at: new Date() }, ...s])
      void sendOne(file, key)
    }
  }
  const done = sent.filter((s) => s.state === 'done').length

  return (
    <div className="mx-auto max-w-[560px]">
      <PageHeader title="Upload challan photos" code="S3002P" icon={RiCameraLine}
        description="Photos go to the photo tray. At the desk they are attached to the gate entry." />
      <div className="up-card">
        <button type="button" className="up-camera" onClick={() => camera.current?.click()}>
          <RiCameraLine className="size-10" />
          <span className="text-label-lg">Take photo</span>
          <span className="text-paragraph-sm opacity-80">Opens the camera</span>
        </button>
        <button type="button" className="up-gallery" onClick={() => gallery.current?.click()}>
          <RiImageAddLine className="size-5" /> Choose from gallery
        </button>
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { send(e.target.files); e.target.value = '' }} />
        <input ref={gallery} type="file" accept="image/*,.pdf" multiple hidden onChange={(e) => { send(e.target.files); e.target.value = '' }} />
        <p className="up-tray"><RiInboxArchiveLine className="size-4" />
          {tray.data ? `${tray.data.length} ${tray.data.length === 1 ? 'photo' : 'photos'} waiting in the tray` : 'Photo tray'}
          {done > 0 && <span> · {done} sent now</span>}
        </p>
      </div>

      {sent.length > 0 && (
        <ul className="up-list">
          {sent.map((s) => (
            <li key={s.key} className={`up-item is-${s.state}`}>
              <img src={s.preview} alt="" className="up-thumb" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-label-sm text-text-strong-950">{s.name}</span>
                <span className="block text-paragraph-xs text-text-sub-600">
                  {s.state === 'sending' ? 'Sending…' : s.state === 'done' ? `In the tray · ${s.at.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : `Refused: ${s.reason}`}
                </span>
              </span>
              {s.state === 'sending' ? <RiLoader4Line className="size-5 animate-spin text-text-soft-400" />
                : s.state === 'done' ? <RiCheckboxCircleFill className="size-6 text-[#0e8f87]" /> : <RiCloseCircleFill className="size-6 text-[#d02533]" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
