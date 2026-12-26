import { t } from './i18n'

export type Note = { id: string; kind: string; trip_id: string | null; side: string; data: Record<string, string | number>; read: boolean; created_at: string }

/** Title and body in plain words. Plain code with everything passed in, because the service worker runs a copy of it. */
export function say(words: Pick<typeof t.notes, 'kinds' | 'longMessage' | 'other'>, n: Pick<Note, 'kind' | 'data'>): [string, string] {
  const data = n.data ?? {}
  const [title, body] = words.kinds[n.kind === 'message' ? `message_${data.from}` : n.kind] ?? [words.other, '']
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => k.endsWith('_paise') ? '₹' + (Number(data[k] ?? 0) / 100).toLocaleString('en-IN') : String(data[k] ?? ''))
  return [fill(title), fill(body) || (n.kind === 'message' ? words.longMessage : '')]
}
export function linkOf(n: Pick<Note, 'kind' | 'trip_id' | 'side'>): string {
  if (n.side === 'driver') return '/driver'
  if (n.side === 'customer' && n.trip_id) return `/trip/${n.trip_id}`
  return n.kind === 'job_done' || n.kind === 'report_answered' ? '/provider?tab=history' : '/provider'
}
