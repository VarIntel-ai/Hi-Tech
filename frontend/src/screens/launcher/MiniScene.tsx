import { RiInboxLine, RiMailLine, RiSparkling2Line } from '@remixicon/react'
import type { CSSProperties } from 'react'

/** A small moving picture of each app for the launcher card, drawn in the app's own colour (--tint).
 *  It only moves on the card in the middle; on side cards it rests in its finished state. */

const d = (ms: number) => ({ animationDelay: `${ms}ms` }) as CSSProperties

function Erp() {
  const bars = [38, 56, 44, 70, 52, 82, 64]
  return (
    <div className="flex h-full items-end gap-1.5">
      {bars.map((h, i) => <span key={i} className="lx-sc-bar" style={{ height: `${h}%`, ...d(i * 120) }} />)}
    </div>
  )
}

function Hr() {
  return (
    <div className="flex h-full items-center gap-2">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <span key={i} className="lx-sc-person" style={d(i * 380)}>
          <span className="lx-sc-head" /><span className="lx-sc-body" />
        </span>
      ))}
    </div>
  )
}

function Mail() {
  return (
    <div className="relative flex h-full items-center gap-2">
      <span className="lx-sc-tray"><RiInboxLine className="size-5" /><span className="lx-sc-badge">3</span></span>
      <div className="flex flex-1 flex-col gap-1.5">
        <span className="lx-sc-line w-[88%]" /><span className="lx-sc-line w-[70%]" /><span className="lx-sc-line w-[78%]" />
      </div>
      <RiMailLine className="lx-sc-env size-5" />
    </div>
  )
}

function Meet() {
  return (
    <div className="flex h-full flex-col justify-center gap-1">
      <span className="lx-sc-msg lx-sc-msg-in" style={d(0)} />
      <span className="lx-sc-msg lx-sc-msg-out" style={d(700)} />
      <span className="lx-sc-typing" style={d(1400)}><i /><i /><i /></span>
    </div>
  )
}

function Office() {
  return (
    <div className="flex h-full items-center gap-2">
      <div className="lx-sc-page">
        {[92, 76, 86, 54].map((w, i) => <span key={i} className="lx-sc-type" style={{ '--to': `${w}%`, ...d(i * 600) } as CSSProperties} />)}
      </div>
      <RiSparkling2Line className="lx-sc-spark size-5" />
    </div>
  )
}

function Hangers() {
  const loads = [6, 6, 6, 4, 6, 6] // one row of 6 hangers, one hanger missing two
  return (
    <div className="flex h-full items-end gap-2">
      {loads.map((n, h) => (
        <span key={h} className={`lx-sc-hanger ${n < 6 ? 'lx-sc-low' : ''}`}>
          <span className="lx-sc-hook" />
          {[2, 1, 0].map((c) => (
            <span key={c} className={c < n / 2 ? 'lx-sc-part' : 'lx-sc-slot'} style={c < n ? d(h * 260 + c * 140) : undefined} />
          ))}
        </span>
      ))}
    </div>
  )
}

function Stp() {
  // water flowing stage to stage, each tank filling in turn
  return (
    <div className="flex h-full items-end gap-1.5">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="flex flex-1 items-end gap-1.5">
          <span className="lx-sc-tank"><span className="lx-sc-fill" style={d(i * 500)} /></span>
          {i < 3 && <span className="lx-sc-pipe" />}
        </span>
      ))}
    </div>
  )
}

function Website() {
  // a small browser window: address bar, a banner and page blocks drawing in
  return (
    <div className="lx-sc-web flex h-full flex-col gap-1 rounded-md p-1.5">
      <span className="lx-sc-bar" />
      <span className="lx-sc-hero" style={d(0)} />
      <span className="flex flex-1 gap-1">{[0, 1, 2].map((i) => <span key={i} className="lx-sc-block flex-1" style={d(300 + i * 220)} />)}</span>
    </div>
  )
}

const SCENES: Record<string, () => React.JSX.Element> = { erp: Erp, hr: Hr, email: Mail, dmeet: Meet, office: Office, hangers: Hangers, stp: Stp, website: Website }

export function MiniScene({ app }: { app: string }) {
  const Scene = SCENES[app]
  return Scene ? <div aria-hidden className="lx-sc"><Scene /></div> : null
}
