'use client'
import { useState } from 'react'
import { Tabs, useList } from '@/components/lists'
import { Area, Button, Loading, Problem } from '@/components/ui'
import { api, type ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'
import { when } from '@/lib/trip'
import { TripHistory } from './trips'

type Row = { id: string; trip_id: string; code: string; role: 'customer' | 'provider'; reason: keyof typeof t.report.reasons; body: string; answer: string | null; created_at: string; person: string; email: string; provider_name: string | null }

export function Reports({ onDone }: { onDone: () => void }) {
  const [status, setStatus] = useState<'open' | 'resolved'>('open')
  const { rows, error, reload } = useList<Row>(`/v1/admin/reports?status=${status}`, 'reports')
  return <>
    <Tabs value={status} onChange={setStatus} options={t.ops.reports} />
    {error ? <Problem message={error.message} onRetry={reload} /> : !rows ? <Loading /> : !rows.length ? <p className="py-6 text-lg text-soft">{t.ops.noReports}</p> : (
      <ul>{rows.map((r) => <Report key={r.id} r={r} onDone={() => { reload(); onDone() }} />)}</ul>
    )}
  </>
}

function Report({ r, onDone }: { r: Row; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError>()
  return (
    <li className="grid gap-4 border-b border-line py-5 lg:grid-cols-2">
      <div className="min-w-0">
        <h2 className="text-xl font-bold">{t.report.reasons[r.reason]} <span className="font-normal tracking-wider text-soft">{r.code}</span></h2>
        <p className="my-1 text-lg whitespace-pre-line">{r.body}</p>
        <p className="wrap-anywhere text-soft">{t.ops.against(t.ops.by[r.role], r.provider_name ?? '')}. {[r.person, r.email, when(r.created_at)].filter(Boolean).join(', ')}</p>
        <button aria-expanded={open} className="min-h-12 font-semibold underline" onClick={() => setOpen(!open)}>{open ? t.ops.hide : t.ops.history}<span className="sr-only"> {r.code}</span></button>
        {open && <TripHistory id={r.trip_id} />}
      </div>
      {r.answer ? <p className="border-l-2 border-sign pl-3 whitespace-pre-line">{r.answer}</p> : (
        <form className="grid content-start gap-3" onSubmit={async (e) => {
          e.preventDefault()
          const answer = new FormData(e.currentTarget).get('answer')
          setBusy(true); setError(undefined)
          try { await api('POST', `/v1/admin/reports/${r.id}/answer`, { answer }); onDone() } catch (x) { setError(x as ApiError) }
          setBusy(false)
        }}>
          <Area label={t.ops.answer} name="answer" required minLength={3} maxLength={1000} error={error?.fields.answer} />
          <p className="text-base text-soft">{t.ops.refundHint}</p>
          {error && <Problem message={error.message} />}
          <Button type="submit" className="justify-self-start" busy={busy} aria-label={`${t.ops.send} ${r.code}`}>{t.ops.send}</Button>
        </form>
      )}
    </li>
  )
}
