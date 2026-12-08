import type { ReactNode } from 'react'

/**
 * Live illustration for the login page: an electroplating plant.
 * A hoist carries a rack of parts through degrease → rinse → zinc → passivate and the parts come out gold;
 * an operator works the control desk, an inspector checks finished parts, a worker pushes a trolley to despatch.
 * All motion is CSS (classes `pl-*` in index.css) and stops for people who ask for reduced motion.
 */

const C = {
  ground: '#0A3236',
  floorLine: '#1B6267',
  building: '#11494E',
  buildingEdge: '#1B676C',
  window: '#0D3E43',
  steel: '#2A8A8F',
  steelLight: '#4FB3B5',
  tank: '#0F4A4F',
  skin: '#E2A983',
  skin2: '#C98D69',
  trousers: '#183447',
  sleeve: '#27566A',
  amber: '#F5A524',
  gold: '#F2C14E',
  cream: '#FEF3C7',
  cloud: '#15565B',
}

const TANKS = [
  { label: 'Degrease', liquid: '#5FA6B0' },
  { label: 'Rinse', liquid: '#8FD3DA' },
  { label: 'Zinc', liquid: '#B9C9CF' },
  { label: 'Passivate', liquid: '#F2C14E' },
]
const TANK_X = (i: number) => 196 + i * 114 // left edge; width 100, centre at +50

/** A flat worker standing with feet at (0,0), facing right. */
function Worker({ vest = C.amber, helmet = '#FFFFFF', arm, legs, head, children }: {
  vest?: string; helmet?: string; arm?: { pose: number; className?: string; holding?: ReactNode }; legs?: 'walk'; head?: string; children?: ReactNode
}) {
  return (
    <g>
      {/* back arm */}
      <g transform={`rotate(${(arm?.pose ?? -10) + 12} 0 -82)`}>
        <rect x="-4" y="-84" width="8" height="34" rx="4" fill={C.sleeve} opacity=".8" />
      </g>
      {/* legs */}
      <g className={legs === 'walk' ? 'pl-leg-a' : undefined}>
        <rect x="-10" y="-44" width="9" height="41" rx="3" fill={C.trousers} />
        <rect x="-12" y="-5" width="13" height="5" rx="2" fill="#0B1D26" />
      </g>
      <g className={legs === 'walk' ? 'pl-leg-b' : undefined}>
        <rect x="1" y="-44" width="9" height="41" rx="3" fill={C.trousers} />
        <rect x="0" y="-5" width="13" height="5" rx="2" fill="#0B1D26" />
      </g>
      {/* body: hi-vis vest */}
      <rect x="-14" y="-90" width="28" height="50" rx="10" fill={vest} />
      <rect x="-14" y="-68" width="28" height="5" fill={C.cream} opacity=".9" />
      <rect x="-14" y="-56" width="28" height="4" fill={C.cream} opacity=".6" />
      {/* head */}
      <g className={head}>
        <rect x="-4" y="-98" width="8" height="9" fill={C.skin2} />
        <circle cx="0" cy="-106" r="11" fill={C.skin} />
        <circle cx="5.5" cy="-107" r="1.4" fill="#1F2933" />
        <path d="M-11 -106 a11 11 0 0 1 22 0 z" fill={helmet} />
        <rect x="-12" y="-108" width="28" height="4" rx="2" fill={helmet} />
      </g>
      {/* front arm */}
      <g transform={`rotate(${arm?.pose ?? -10} 0 -82)`}>
        <g className={arm?.className}>
          <rect x="-4" y="-84" width="8" height="34" rx="4" fill={C.sleeve} />
          <circle cx="0" cy="-49" r="4.5" fill={C.skin} />
          {arm?.holding}
        </g>
      </g>
      {children}
    </g>
  )
}

function Cloud({ y, scale, delay, duration }: { y: number; scale: number; delay: number; duration: number }) {
  return (
    <g transform={`translate(0 ${y}) scale(${scale})`}>
      <g className="pl-cloud" style={{ animationDuration: `${duration}s`, animationDelay: `${delay}s` }}>
        <rect x="0" y="10" width="86" height="20" rx="10" fill={C.cloud} />
        <circle cx="30" cy="12" r="14" fill={C.cloud} />
        <circle cx="52" cy="8" r="17" fill={C.cloud} />
      </g>
    </g>
  )
}

function Gear({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="pl-gear">
        {Array.from({ length: 8 }, (_, i) => (
          <rect key={i} x={-3.5} y={-r - 5} width="7" height="10" rx="1.5" fill={C.steel} transform={`rotate(${i * 45})`} />
        ))}
        <circle r={r} fill={C.steel} />
        <circle r={r * 0.42} fill={C.building} />
      </g>
    </g>
  )
}

export function PlantScene({ className }: { className?: string }) {
  const windows = [52, 96, 140, 184, 228]
  return (
    <svg viewBox="0 0 680 440" className={className} preserveAspectRatio="xMidYMax meet" role="img"
      aria-label="An electroplating plant: parts are dipped tank by tank and come out gold, then go to despatch">
      <defs>
        <clipPath id="pl-below-rail" clipPathUnits="userSpaceOnUse"><rect x="-400" y="197" width="1500" height="260" /></clipPath>
        <radialGradient id="pl-sun"><stop offset="0" stopColor={C.amber} stopOpacity=".55" /><stop offset="1" stopColor={C.amber} stopOpacity="0" /></radialGradient>
      </defs>

      {/* sky */}
      <circle cx="575" cy="78" r="60" fill="url(#pl-sun)" />
      <circle cx="575" cy="78" r="16" fill={C.amber} opacity=".85" />
      <Cloud y={40} scale={1} delay={-8} duration={70} />
      <Cloud y={92} scale={0.7} delay={-40} duration={90} />
      <Cloud y={20} scale={0.55} delay={-62} duration={80} />

      {/* smoke */}
      {[0, 1, 2, 3].map((i) => (
        <circle key={`s1${i}`} cx="300" cy="66" r="9" className="pl-smoke" style={{ animationDelay: `${i * 1.15}s` }} />
      ))}
      {[0, 1, 2].map((i) => (
        <circle key={`s2${i}`} cx="324" cy="88" r="7" className="pl-smoke" style={{ animationDelay: `${0.6 + i * 1.5}s` }} />
      ))}

      {/* chimneys */}
      <rect x="291" y="70" width="18" height="80" fill={C.building} />
      <rect x="291" y="76" width="18" height="6" fill={C.amber} />
      <rect x="316" y="92" width="14" height="58" fill={C.building} />
      <rect x="316" y="97" width="14" height="5" fill={C.amber} />

      {/* plant building with saw-tooth roof */}
      <path d="M24 372 V168 L74 138 V168 L124 138 V168 L174 138 V168 L224 138 V168 L274 138 V168 L340 138 V372 Z" fill={C.building} />
      <path d="M24 168 L74 138 M74 168 L124 138 M124 168 L174 138 M174 168 L224 138 M224 168 L274 138 M274 168 L340 138" stroke={C.buildingEdge} strokeWidth="2" />
      {[74, 124, 174, 224, 274].map((x) => <rect key={x} x={x - 3} y="140" width="3" height="27" fill={C.steelLight} opacity=".35" />)}
      <rect x="44" y="180" width="128" height="18" rx="4" fill={C.window} />
      <text x="108" y="193" textAnchor="middle" className="pl-sign">HI-TECH · PLATING</text>
      {windows.map((x, i) => (
        <rect key={x} x={x} y="214" width="32" height="24" rx="3" className="pl-window" style={{ animationDelay: `${i * 1.7}s` }} />
      ))}
      {/* shutter door */}
      <rect x="44" y="268" width="62" height="104" rx="3" fill={C.window} />
      {[0, 1, 2, 3, 4, 5, 6].map((i) => <rect key={i} x="48" y={276 + i * 13} width="54" height="2" fill={C.buildingEdge} />)}
      <Gear x={300} y={232} r={15} />
      <Gear x={322} y={256} r={9} />

      {/* floor */}
      <rect x="0" y="372" width="680" height="68" fill={C.ground} />
      <rect x="0" y="372" width="680" height="3" fill={C.floorLine} />
      {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <rect key={i} x={20 + i * 90} y="410" width="44" height="3" rx="1.5" fill={C.floorLine} opacity=".6" />)}

      {/* plating line: gantry posts */}
      <rect x="176" y="196" width="9" height="176" fill={C.steel} />
      <rect x="652" y="196" width="9" height="176" fill={C.steel} />

      {/* tanks: back walls */}
      {TANKS.map((t, i) => <rect key={t.label} x={TANK_X(i)} y="300" width="100" height="72" rx="4" fill={C.tank} />)}

      {/* hoist: cable + rack (behind the liquid so dipped parts look submerged) */}
      <g className="pl-hoist-x">
        <g clipPath="url(#pl-below-rail)">
          <g className="pl-hoist-y">
            <rect x="245" y="110" width="2" height="152" fill={C.steelLight} />
            <rect x="220" y="260" width="52" height="5" rx="2" fill="#D8E8EA" />
            {[228, 242, 256].map((x) => (
              <g key={x}>
                <rect x={x + 3} y="265" width="2" height="6" fill="#D8E8EA" />
                <path d={`M${x} 271 h8 v18 a3 3 0 0 1 -3 3 h-2 a3 3 0 0 1 -3 -3 z`} className="pl-part" />
              </g>
            ))}
          </g>
        </g>
      </g>

      {/* tanks: liquid, bubbles, rims, labels */}
      {TANKS.map((t, i) => {
        const x = TANK_X(i)
        return (
          <g key={t.label}>
            <rect x={x + 6} y="314" width="88" height="52" rx="3" fill={t.liquid} opacity=".82" />
            <rect x={x + 6} y="314" width="88" height="3" fill="#FFFFFF" opacity=".35" />
            {[18, 44, 70].map((dx, j) => (
              <circle key={dx} cx={x + dx} cy="360" r="2.6" className="pl-bubble" style={{ animationDelay: `${i * 0.35 + j * 0.7}s` }} />
            ))}
            <rect x={x - 3} y="297" width="106" height="6" rx="3" fill={C.steel} />
            <rect x={x} y="300" width="100" height="72" rx="4" fill="none" stroke={C.steel} strokeWidth="3" />
            <text x={x + 50} y="394" textAnchor="middle" className="pl-label">{t.label}</text>
          </g>
        )
      })}

      {/* gantry rail + hoist carriage */}
      <rect x="168" y="186" width="500" height="11" rx="3" fill={C.steelLight} />
      {[0, 1, 2, 3, 4, 5].map((i) => <rect key={i} x={172 + i * 8} y="186" width="4" height="11" fill={C.amber} opacity=".9" />)}
      <g className="pl-hoist-x">
        <rect x="228" y="179" width="36" height="22" rx="5" fill={C.amber} />
        <rect x="234" y="185" width="10" height="6" rx="2" fill="#7A4B05" opacity=".6" />
        <circle cx="249" cy="188" r="2" className="pl-led" />
      </g>

      {/* finished parts crate + inspector */}
      <g transform="translate(82 372)">
        <rect x="0" y="-26" width="40" height="26" rx="3" fill={C.steel} />
        <rect x="0" y="-26" width="40" height="5" fill={C.steelLight} />
        {[7, 16, 25, 33].map((x, i) => <rect key={x} x={x - 3} y={-34 + (i % 2) * 3} width="7" height="10" rx="2" fill={C.gold} />)}
      </g>
      <g transform="translate(60 372)">
        <Worker vest="#F97316" head="pl-nod" arm={{
          pose: -58, holding: <g><rect x="-9" y="-62" width="16" height="20" rx="2" fill="#E8EEF0" /><rect x="-6" y="-57" width="10" height="2" fill="#94A3B8" /><rect x="-6" y="-52" width="8" height="2" fill="#94A3B8" /></g>,
        }} />
      </g>

      {/* control desk + operator */}
      <g transform="translate(150 372)">
        <rect x="0" y="-52" width="26" height="52" rx="3" fill={C.steel} />
        <path d="M-4 -52 L30 -52 L26 -70 L0 -70 Z" fill="#0E3B40" stroke={C.steelLight} strokeWidth="1.5" />
        <circle cx="7" cy="-61" r="2.2" className="pl-led" />
        <circle cx="14" cy="-61" r="2.2" className="pl-led pl-led-2" />
        <circle cx="21" cy="-61" r="2.2" className="pl-led pl-led-3" />
        <rect x="6" y="-40" width="14" height="8" rx="2" fill="#0E3B40" />
      </g>
      <g transform="translate(132 372) scale(0.94)">
        <Worker vest={C.amber} helmet="#FFFFFF" arm={{ pose: -72, className: 'pl-press' }} />
      </g>

      {/* worker pushing parts to despatch */}
      <g transform="translate(0 432) scale(0.9)">
        <g className="pl-walker">
          <Worker vest="#F97316" helmet={C.amber} legs="walk" arm={{ pose: -62 }}>
            <g>
              <line x1="16" y1="-60" x2="24" y2="-14" stroke="#D8E8EA" strokeWidth="3" strokeLinecap="round" />
              <rect x="22" y="-16" width="56" height="5" rx="2" fill="#D8E8EA" />
              <rect x="28" y="-46" width="44" height="30" rx="3" fill={C.steel} />
              <rect x="28" y="-46" width="44" height="5" fill={C.steelLight} />
              {[34, 44, 54, 64].map((x) => <rect key={x} x={x} y="-53" width="7" height="9" rx="2" fill={C.gold} />)}
              <circle cx="30" cy="-6" r="6" fill="#0B1D26" /><circle cx="30" cy="-6" r="2" fill="#D8E8EA" />
              <circle cx="70" cy="-6" r="6" fill="#0B1D26" /><circle cx="70" cy="-6" r="2" fill="#D8E8EA" />
            </g>
          </Worker>
        </g>
      </g>
    </svg>
  )
}
