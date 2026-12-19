import {
  RiCameraLine, RiCheckLine, RiCloseLine, RiContrast2Line, RiCropLine, RiFilePdf2Line, RiFileTextLine, RiImageLine, RiLock2Line,
  RiRefreshLine, RiScan2Line, RiSparklingLine, RiUploadCloud2Line, type RemixiconComponentType,
} from '@remixicon/react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Sheet } from '../../components/Sheet'
import { Button, cn, Modal } from '../../components/ui'
import { useIsPhone } from '../../platform/screen'

/* "Scan challan" on a new gate entry: the guard photographs or uploads the customer's challan.
 * Reading it and filling the entry is a later server step; for now the picture is kept and
 * attached to the entry as its bill / challan copy when the entry is saved. */

const ALLOWED = ['jpg', 'jpeg', 'png', 'pdf']
const MAX_BYTES = 10 * 1024 * 1024
const WILL_FILL = ['Customer', 'Challan no. & date', 'Vehicle no.', 'Parts & quantities', 'Challan value']

function sizeText(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}
const isPdf = (f: File) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')

/** Problem with a picked file, or '' when it can be used. */
function checkFile(f: File) {
  const ext = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : ''
  if (!ALLOWED.includes(ext) && !['image/jpeg', 'image/png', 'application/pdf'].includes(f.type)) {
    return 'Use a JPG or PNG photo, or a PDF. Other formats cannot be attached.'
  }
  if (f.size > MAX_BYTES && isPdf(f)) return 'This PDF is larger than 10 MB.'
  return ''
}

/** A preview address for a picked image, released when it is no longer shown. */
function usePreview(file: File | null) {
  const url = useMemo(() => (file && !isPdf(file) ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return url
}

/** The strip at the top of a new gate entry: invites a scan, or shows the scanned challan waiting to be attached. */
export function ScanChallanBanner({ file, onScan, onRemove }: { file: File | null; onScan: () => void; onRemove: () => void }) {
  const preview = usePreview(file)
  if (file) {
    return (
      <div className="scan-banner is-ready">
        <div className="scan-thumb">
          {preview ? <img src={preview} alt="Scanned challan" /> : <RiFilePdf2Line className="size-7 text-error-base" />}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-label-md text-text-strong-950">
            <RiCheckLine className="size-4 shrink-0 text-success-base" />Challan scanned
          </span>
          <span className="truncate text-paragraph-sm text-text-sub-600">{file.name} · {sizeText(file.size)}</span>
          <span className="text-paragraph-xs text-text-sub-600">Attached to this entry as the challan copy when you save.</span>
        </div>
        <div className="flex shrink-0 gap-2 max-sm:w-full">
          <Button icon={RiRefreshLine} onClick={onScan} className="max-sm:flex-1">Rescan</Button>
          <Button icon={RiCloseLine} onClick={onRemove} className="max-sm:flex-1">Remove</Button>
        </div>
      </div>
    )
  }
  return (
    <div className="scan-banner">
      <span className="scan-banner-icon" aria-hidden="true"><RiScan2Line className="size-6" /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-label-md text-text-strong-950">Scan the customer's challan</span>
        <span className="text-paragraph-sm text-text-sub-600">Take a photo or upload it. The challan copy is kept with this entry.</span>
      </div>
      <Button tone="primary" icon={RiScan2Line} onClick={onScan} className="shrink-0 max-sm:w-full">Scan challan</Button>
    </div>
  )
}

type Step = 'choose' | 'check'

/** Pick the challan: camera or file, then look at it before using it. A sheet on phones, a dialog on bigger screens. */
export function ScanChallanDialog({ onClose, onUse }: { onClose: () => void; onUse: (file: File) => void }) {
  const isPhone = useIsPhone()
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const camera = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const preview = usePreview(file)
  const step: Step = file ? 'check' : 'choose'

  const picked = (f: File | undefined) => {
    if (!f) return
    const problem = checkFile(f)
    setError(problem)
    if (!problem) setFile(f)
  }
  const inputs = (
    <>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden
        onChange={(e) => { picked(e.target.files?.[0]); e.target.value = '' }} />
      <input ref={upload} type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf" hidden
        onChange={(e) => { picked(e.target.files?.[0]); e.target.value = '' }} />
    </>
  )

  const body = (
    <div className="flex flex-col gap-5">
      <Steps step={step} />
      {inputs}
      {step === 'choose' ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <SourceTile icon={RiCameraLine} title="Open camera" text="Photograph the paper challan now" onClick={() => camera.current?.click()} primary />
            <SourceTile icon={RiUploadCloud2Line} title="Upload a file" text="Photo from the gallery, or a PDF (up to 10 MB)" onClick={() => upload.current?.click()} />
          </div>
          {error && <p className="scan-error" role="alert">{error}</p>}
          <div className="scan-tips">
            <span className="text-label-sm text-text-strong-950">For a clear scan</span>
            <div className="grid gap-2.5 sm:grid-cols-3">
              <Tip icon={RiFileTextLine} text="Lay the challan flat on a plain surface" />
              <Tip icon={RiContrast2Line} text="Good light, no shadow or glare" />
              <Tip icon={RiCropLine} text="All four corners inside the photo" />
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="scan-preview">
            {preview ? <img src={preview} alt="Challan to check" /> : (
              <div className="flex flex-col items-center gap-2 py-10 text-text-sub-600">
                <RiFilePdf2Line className="size-12 text-error-base" />
                <span className="text-label-md text-text-strong-950">PDF challan</span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="scan-file-icon">{preview ? <RiImageLine className="size-5" /> : <RiFilePdf2Line className="size-5" />}</span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-label-sm text-text-strong-950">{file!.name}</span>
              <span className="text-paragraph-xs text-text-sub-600">{sizeText(file!.size)} · check that the challan no. and quantities can be read</span>
            </div>
          </div>
          <div className="scan-soon">
            <div className="flex items-center gap-2">
              <RiSparklingLine className="size-4 text-primary-base" />
              <span className="text-label-sm text-text-strong-950">Auto-fill from the challan</span>
              <span className="scan-badge">Coming soon</span>
            </div>
            <p className="m-0 text-paragraph-xs text-text-sub-600">
              VarIntel will read these from the photo and fill the entry for you to check. Until then, fill them in by hand; the photo is attached to the entry.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {WILL_FILL.map((x) => <span key={x} className="scan-chip">{x}</span>)}
            </div>
          </div>
        </>
      )}
      <p className="m-0 flex items-center gap-1.5 text-paragraph-xs text-text-soft-400">
        <RiLock2Line className="size-3.5 shrink-0" />The challan copy is stored with this gate entry and seen only by VarIntel users.
      </p>
    </div>
  )

  const footer = step === 'check' ? (
    <div className="flex w-full gap-2 sm:w-auto">
      <Button icon={RiRefreshLine} className="flex-1 sm:flex-none" onClick={() => { setFile(null); setError('') }}>Retake</Button>
      <Button tone="primary" icon={RiCheckLine} className="flex-1 sm:flex-none" onClick={() => onUse(file!)}>Use this challan</Button>
    </div>
  ) : (
    <Button className="w-full sm:w-auto" onClick={onClose}>Cancel</Button>
  )

  return isPhone ? (
    <Sheet open onClose={onClose} title="Scan challan" icon={RiScan2Line} footer={footer}>{body}</Sheet>
  ) : (
    <Modal wide title="Scan challan" icon={RiScan2Line} onClose={onClose} footer={footer}
      description="Photograph or upload the customer's delivery challan for this gate entry.">{body}</Modal>
  )
}

function Steps({ step }: { step: Step }) {
  const items: [string, boolean, boolean][] = [
    ['Capture', step === 'choose', step !== 'choose'],
    ['Check photo', step === 'check', false],
    ['Review entry', false, false],
  ]
  return (
    <ol className="scan-steps" aria-label="Steps">
      {items.map(([label, active, done], i) => (
        <li key={label} className={cn('scan-step', active && 'is-active', done && 'is-done')} aria-current={active ? 'step' : undefined}>
          <span className="scan-step-label">{i + 1}. {label}</span>
        </li>
      ))}
    </ol>
  )
}

function SourceTile({ icon: Icon, title, text, onClick, primary }: { icon: RemixiconComponentType; title: string; text: string; onClick: () => void; primary?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cn('scan-source', primary && 'is-primary')}>
      <span className="scan-source-icon"><Icon className="size-6" /></span>
      <span className="flex min-w-0 flex-col text-left">
        <span className="text-label-md text-text-strong-950">{title}</span>
        <span className="text-paragraph-xs text-text-sub-600">{text}</span>
      </span>
    </button>
  )
}

function Tip({ icon: Icon, text }: { icon: RemixiconComponentType; text: ReactNode }) {
  return (
    <span className="flex items-start gap-2 text-paragraph-xs text-text-sub-600">
      <Icon className="mt-px size-4 shrink-0 text-text-soft-400" />{text}
    </span>
  )
}
