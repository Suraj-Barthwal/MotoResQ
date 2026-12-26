'use client'
import { useState } from 'react'
import { api, ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'
import type { Trip } from '@/lib/trip'
import { Area, Button, Problem, Select } from './ui'

/** Tells our team that something went wrong on a finished trip, and shows their answer. */
export function Report({ trip, onDone }: { trip: Pick<Trip, 'id' | 'report' | 'ended_at'>; onDone: (t: Trip) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError>()
  const [now] = useState(() => Date.now())
  if (trip.report?.status === 'open') return <p role="status" className="text-lg font-medium">{t.report.sent}</p>
  const late = !trip.ended_at || now - new Date(trip.ended_at).getTime() > 30 * 86400000
  return (
    <div className="grid gap-3">
      {trip.report?.answer && <div className="rounded-xl border border-line bg-panel p-4"><h3 className="font-bold">{t.report.answered}</h3><p className="whitespace-pre-line">{trip.report.answer}</p></div>}
      {!open && !late && <Button tone="plain" className="justify-self-start" onClick={() => setOpen(true)}>{trip.report ? t.report.again : t.report.ask}</Button>}
      {open && (
        <form className="grid gap-4 rounded-xl border border-line bg-panel p-4" onSubmit={async (e) => {
          e.preventDefault()
          const f = Object.fromEntries(new FormData(e.currentTarget))
          setBusy(true); setError(undefined)
          try { onDone(await api<Trip>('POST', `/v1/trips/${trip.id}/report`, f)); setOpen(false) } catch (x) { setError(x as ApiError) }
          setBusy(false)
        }}>
          <Select label={t.report.reason} name="reason" options={t.report.reasons} error={error?.fields.reason} />
          <Area label={t.report.body} name="body" required minLength={3} maxLength={1000} error={error?.fields.body} />
          {error && !Object.keys(error.fields).length && <Problem message={error.message} />}
          <div className="flex flex-wrap gap-3"><Button type="submit" busy={busy}>{t.report.send}</Button><Button tone="plain" onClick={() => setOpen(false)}>{t.cancel}</Button></div>
        </form>
      )}
    </div>
  )
}
