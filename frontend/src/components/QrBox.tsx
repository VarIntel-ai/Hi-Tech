import { useEffect, useState } from 'react'
import { fetchFile } from '../api/client'

/** A QR code served by the API (an SVG), drawn in a white box: the e-invoice's signed QR, the e-way bill's QR. */
export function QrBox({ path, alt }: { path: string; alt: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let url = ''
    void fetchFile(path).then((b) => { url = URL.createObjectURL(b); setSrc(url) }).catch(() => setSrc(''))
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [path])
  return (
    <div className="size-36 shrink-0 rounded-xl bg-static-white p-2 ring-1 ring-inset ring-stroke-soft-200">
      {src ? <img src={src} alt={alt} className="size-full" /> : <div className="size-full animate-pulse rounded-lg bg-bg-weak-50" />}
    </div>
  )
}
