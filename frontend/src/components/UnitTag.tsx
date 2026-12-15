/** The unit a row belongs to, shown only when several units are ticked in the header (the server marks each row). */
export function UnitTag({ row, className }: { row: unknown; className?: string }) {
  const code = row && typeof row === 'object' ? (row as { _unit_code?: unknown })._unit_code : undefined
  if (typeof code !== 'string' || !code) return null
  return (
    <span title={`Unit ${code}`}
      className={`inline-flex h-5 shrink-0 items-center rounded-md bg-bg-weak-50 px-1.5 align-middle font-mono text-[11px] font-medium text-text-sub-600 ring-1 ring-inset ring-stroke-soft-200 ${className ?? ''}`}>
      {code}
    </span>
  )
}
