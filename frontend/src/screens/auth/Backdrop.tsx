import type { CSSProperties } from 'react'

/** Decoration for the empty page around the login frame: a faint blueprint dot grid, outline gears that
 *  turn, nuts and a bolt that drift, and plating bubbles rising at the sides. Purely visual. */

function gearPath(teeth: number, outer: number, root: number) {
  const step = (Math.PI * 2) / teeth
  const at = (a: number, r: number) => `${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`
  const pts: string[] = []
  for (let i = 0; i < teeth; i++) {
    const a = i * step
    pts.push(at(a - step * 0.5, root), at(a - step * 0.24, root), at(a - step * 0.15, outer), at(a + step * 0.15, outer), at(a + step * 0.24, root))
  }
  return `M${pts.join(' L')} Z`
}

const svg = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const }

function GearIcon({ teeth, holes = 0, className, style }: { teeth: number; holes?: number; className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="-50 -50 100 100" className={`absolute ${className ?? ''}`} style={style} aria-hidden {...svg}>
      <path d={gearPath(teeth, 47, 39)} vectorEffect="non-scaling-stroke" />
      <circle r="29" vectorEffect="non-scaling-stroke" strokeDasharray="1 5" />
      <circle r="11" vectorEffect="non-scaling-stroke" />
      {Array.from({ length: holes }, (_, i) => {
        const a = (i * Math.PI * 2) / holes
        return <circle key={i} cx={Math.cos(a) * 21} cy={Math.sin(a) * 21} r="5" vectorEffect="non-scaling-stroke" />
      })}
    </svg>
  )
}

function NutIcon({ className, style }: { className?: string; style?: CSSProperties }) {
  const hex = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3
    return `${(Math.cos(a) * 44).toFixed(2)},${(Math.sin(a) * 44).toFixed(2)}`
  }).join(' ')
  return (
    <svg viewBox="-50 -50 100 100" className={`absolute ${className ?? ''}`} style={style} aria-hidden {...svg}>
      <polygon points={hex} vectorEffect="non-scaling-stroke" />
      <circle r="18" vectorEffect="non-scaling-stroke" />
      <circle r="24" vectorEffect="non-scaling-stroke" strokeDasharray="2 4" />
    </svg>
  )
}

function BoltIcon({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 40 120" className={`absolute ${className ?? ''}`} style={style} aria-hidden {...svg}>
      <path d="M6 4 H34 V22 H6 Z" vectorEffect="non-scaling-stroke" />
      <path d="M13 22 V112 Q20 118 27 112 V22" vectorEffect="non-scaling-stroke" />
      {Array.from({ length: 9 }, (_, i) => (
        <path key={i} d={`M13 ${48 + i * 7} L27 ${44 + i * 7}`} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  )
}

function WasherIcon({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="-50 -50 100 100" className={`absolute ${className ?? ''}`} style={style} aria-hidden {...svg}>
      <circle r="44" vectorEffect="non-scaling-stroke" />
      <circle r="20" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

const BUBBLES: { side: 'left' | 'right'; at: string; size: number; dur: number; delay: number }[] = [
  { side: 'left', at: '2.5%', size: 14, dur: 16, delay: 0 },
  { side: 'left', at: '5%', size: 9, dur: 12, delay: -5 },
  { side: 'left', at: '1.2%', size: 20, dur: 21, delay: -11 },
  { side: 'left', at: '4%', size: 7, dur: 10, delay: -8 },
  { side: 'right', at: '3%', size: 12, dur: 14, delay: -2 },
  { side: 'right', at: '1.5%', size: 18, dur: 19, delay: -9 },
  { side: 'right', at: '5.5%', size: 8, dur: 11, delay: -6 },
  { side: 'right', at: '2.2%', size: 10, dur: 13, delay: -12 },
]

// For the work area behind every screen: the same small plating bubbles, rising all across the page, not only at the sides.
const SPREAD: { at: string; size: number; dur: number; delay: number }[] = [
  { at: '9%', size: 8, dur: 15, delay: -3 }, { at: '16%', size: 12, dur: 19, delay: -12 }, { at: '24%', size: 6, dur: 12, delay: -7 },
  { at: '31%', size: 10, dur: 17, delay: -1 }, { at: '38%', size: 14, dur: 22, delay: -15 }, { at: '45%', size: 7, dur: 13, delay: -9 },
  { at: '52%', size: 11, dur: 18, delay: -4 }, { at: '58%', size: 6, dur: 11, delay: -2 }, { at: '64%', size: 16, dur: 24, delay: -18 },
  { at: '70%', size: 8, dur: 14, delay: -10 }, { at: '76%', size: 12, dur: 20, delay: -6 }, { at: '83%', size: 7, dur: 12, delay: -11 },
  { at: '89%', size: 10, dur: 16, delay: -14 }, { at: '35%', size: 5, dur: 10, delay: -5 }, { at: '61%', size: 9, dur: 15, delay: -13 },
  { at: '20%', size: 9, dur: 21, delay: -17 },
]

export function FactoryBackdrop({ spread = false }: { spread?: boolean }) {
  return (
    <div aria-hidden className="login-decor pointer-events-none absolute inset-0 hidden lg:block">
      <div className="login-dots absolute inset-0" />

      {/* top left: a pair of meshing gears */}
      <GearIcon teeth={16} holes={5} className="bd-spin size-[240px]" style={{ left: -70, top: -80 }} />
      <GearIcon teeth={8} className="bd-spin-rev bd-accent size-[120px]" style={{ left: 8, top: 128 }} />

      {/* top right: nut and washer drifting */}
      <NutIcon className="bd-drift size-[64px]" style={{ right: '16%', top: 18 }} />
      <WasherIcon className="bd-drift size-[36px]" style={{ right: '11%', top: 46, animationDelay: '-5s' }} />
      <GearIcon teeth={10} className="bd-spin size-[96px]" style={{ right: 18, top: 70, animationDuration: '30s' }} />

      {/* right side: a bolt */}
      <BoltIcon className="bd-drift w-[30px]" style={{ right: 34, top: '46%', animationDelay: '-3s' }} />

      {/* bottom right: a large slow gear peeking from behind the frame */}
      <GearIcon teeth={20} holes={6} className="bd-spin-slow size-[300px]" style={{ right: -110, bottom: -120 }} />

      {/* bottom left */}
      <NutIcon className="bd-drift bd-accent size-[46px]" style={{ left: '22%', bottom: 22, animationDelay: '-7s' }} />
      <WasherIcon className="bd-drift size-[54px]" style={{ left: 30, bottom: '18%', animationDelay: '-2s' }} />
      <GearIcon teeth={12} className="bd-spin-rev size-[110px]" style={{ left: '8%', bottom: -48, animationDuration: '26s' }} />

      {/* plating bubbles rising at both sides */}
      {BUBBLES.map((b, i) => (
        <span key={i} className="bd-bubble"
          style={{ [b.side]: b.at, width: b.size, height: b.size, animationDuration: `${b.dur}s`, animationDelay: `${b.delay}s` }} />
      ))}
      {spread && SPREAD.map((b, i) => (
        <span key={`s${i}`} className="bd-bubble"
          style={{ left: b.at, width: b.size, height: b.size, animationDuration: `${b.dur}s`, animationDelay: `${b.delay}s` }} />
      ))}
    </div>
  )
}
