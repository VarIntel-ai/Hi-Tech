const dateFmt = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

export const date = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : '—')
export const when = (iso: string | null | undefined) => (iso ? timeFmt.format(new Date(iso)) : '—')
export const num = (n: number) => n.toLocaleString('en-IN')
export const limit = (n: number) => (n ? num(n) : 'No limit')

export function ago(iso: string | null | undefined) {
  if (!iso) return '—'
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return date(iso)
}
