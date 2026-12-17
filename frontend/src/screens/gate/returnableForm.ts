/** A saved returnable issue (A0) as the edit form holds it. */

interface Line { qty: string; rate: string; value: string }
interface Doc<L extends Line> { status?: string; lines?: L[] }

/** The server fills a draft line's value with qty x rate when none was typed. Such a value goes back to empty in
 *  the form (the box shows qty x rate as its placeholder), so changing the quantity or rate later recomputes it
 *  instead of sending the old value back as if typed. A typed value, or any line of a posted issue, is kept. */
export function asForm<L extends Line, D extends Doc<L>>(d: D): D {
  if (d.status !== 'D') return { ...d }
  return {
    ...d,
    lines: (d.lines ?? []).map((l) => {
      const computed = Math.round(Number(l.qty || 0) * Number(l.rate || 0) * 100) / 100
      return Number(l.value || 0) === computed ? { ...l, value: '' } : l
    }),
  }
}
