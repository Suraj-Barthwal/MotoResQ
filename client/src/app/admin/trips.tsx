'use client'
import { useCallback, useEffect, useState } from 'react'
import { usePages } from '@/components/lists'
import { Button, Field, Loading, Problem, Select } from '@/components/ui'
import { api, rupees, type ApiError } from '@/lib/api'
import { distance, minutes } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { amount, clock, when, type Method, type Status } from '@/lib/trip'

type Row = { id: string; code: string; status: Status; need: string; item: string | null; quantity: number | null; total_paise: number; payment_method: Method; created_at: string; customer_email: string; provider_name: string | null; driver_name: string | null; reported: boolean; ended_by_admin: boolean }
type By = keyof typeof t.ops.by
type Full = {
  address: string; destination_name: string | null; note: string | null; cancel_reason: string | null
  events: { from_status: Status | null; to_status: Status; actor_role: By; actor_name: string | null; detail: { reason?: string }; at: string; lat: number | null; lng: number | null }[]
  offers: { provider_name: string; status: keyof typeof t.ops.offer; total_paise: number; eta_seconds: number; distance_m: number; at: string }[]
  reports: { role: By; reason: keyof typeof t.report.reasons; body: string; answer: string | null; at: string }[]
  messages: { from: By; body: string; at: string }[] | null
}

export function Trips() {
  const [find, setFind] = useState({ q: '', status: '' })
  const { rows, error, next, busy, more, reload } = usePages<Row>(`/v1/admin/trips?${new URLSearchParams(find)}`, 'trips')
  const [open, setOpen] = useState('')
  return <>
    <div className="mb-4 grid items-end gap-4 md:grid-cols-[2fr_1fr]">
      <form role="search" onSubmit={(e) => { e.preventDefault(); setFind({ ...find, q: String(new FormData(e.currentTarget).get('q')).trim() }) }}><Field label={t.ops.search} name="q" type="search" enterKeyHint="search" /></form>
      <Select label={t.ops.state} options={{ ...t.ops.states, ...t.trip.step }} value={find.status} onChange={(e) => setFind({ ...find, status: e.target.value })} />
    </div>
    {error && <Problem message={error.message} onRetry={reload} />}
    {!rows ? !error && <Loading /> : !rows.length ? <p className="py-6 text-lg text-soft">{t.ops.found}</p> : (
      <ul>{rows.map((x) => (
        <li key={x.id} className="border-b border-line py-4">
          <div className="flex flex-wrap items-start justify-between gap-x-6">
            <div className="min-w-0">
              <h2 className="text-xl font-bold">{[x.need, amount(x)].filter(Boolean).join(': ')} <span className="font-normal tracking-wider text-soft">{x.code}</span></h2>
              <p className="font-medium">{x.ended_by_admin ? t.trip.endedByUs : t.trip.step[x.status]}{x.reported && <span className="ml-2 rounded bg-cap px-2 text-base font-semibold text-on-cap">{t.ops.reported}</span>}</p>
              <p className="wrap-anywhere text-soft">{[when(x.created_at), x.customer_email, x.provider_name, x.driver_name].filter(Boolean).join(', ')}</p>
            </div>
            <p className="text-right"><strong className="text-xl tabular-nums">{rupees(x.total_paise)}</strong><span className="block text-base text-soft">{x.payment_method === 'cash' ? t.pay.cash : t.pay.card}</span></p>
          </div>
          <button aria-expanded={open === x.id} className="min-h-12 font-semibold underline" onClick={() => setOpen(open === x.id ? '' : x.id)}>{open === x.id ? t.ops.hide : t.ops.history}<span className="sr-only"> {x.code}</span></button>
          {open === x.id && <TripHistory id={x.id} />}
        </li>
      ))}</ul>
    )}
    {next && <Button tone="plain" className="mt-5" busy={busy} onClick={more}>{t.trip.more}</Button>}
  </>
}

/** Everything that happened on one trip. */
export function TripHistory({ id }: { id: string }) {
  const [x, setX] = useState<Full>()
  const [error, setError] = useState<ApiError>()
  const load = useCallback(() => api<Full>('GET', `/v1/admin/trips/${id}/events`).then((r) => { setX(r); setError(undefined) }, setError), [id])
  useEffect(() => { load() }, [load])
  if (!x) return error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  return (
    <div className="grid max-w-3xl gap-5 rounded-xl border border-line bg-panel p-4">
      <p>{x.address}{x.destination_name && `, ${t.trip.towTo} ${x.destination_name}`}{x.note && `. ${x.note}`}</p>
      <ol className="border-l-2 border-line pl-4">{x.events.map((e, i) => (
        <li key={i} className="flex justify-between gap-4 py-1">
          <span><strong className="font-semibold">{e.actor_role === 'admin' ? t.trip.endedByUs : t.trip.step[e.to_status]}</strong> <span className="text-soft">{e.actor_role === 'system' ? t.ops.by.system : [e.actor_name, t.ops.by[e.actor_role]].filter(Boolean).join(', ')}</span>
            {e.actor_role === 'admin' && e.detail.reason && <span className="block">{e.detail.reason}</span>}
            {e.lat != null && <a className="ml-2 underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${e.lat}&mlon=${e.lng}#map=17/${e.lat}/${e.lng}`}>{t.ops.place}</a>}</span>
          <time dateTime={e.at} className="shrink-0 text-soft">{clock(e.at)}</time>
        </li>
      ))}</ol>
      {x.offers.length > 0 && <div><h3 className="font-bold">{t.ops.offers}</h3><ul>{x.offers.map((o, i) => <li key={i}>{o.provider_name}, {t.ops.offer[o.status]} <span className="text-soft">({rupees(o.total_paise)}, {distance(o.distance_m)}, {minutes(o.eta_seconds)} {t.units.min})</span></li>)}</ul></div>}
      {x.reports.map((r, i) => <div key={i}><h3 className="font-bold">{t.report.reasons[r.reason]}, {t.ops.by[r.role]}</h3><p className="whitespace-pre-line">{r.body}</p>{r.answer && <p className="mt-1 border-l-2 border-sign pl-3 whitespace-pre-line">{r.answer}</p>}</div>)}
      {!!x.messages?.length && <div><h3 className="font-bold">{t.ops.messages}</h3><ul>{x.messages.map((m, i) => <li key={i}><span className="text-soft">{clock(m.at)}, {t.ops.by[m.from]}:</span> {m.body}</li>)}</ul></div>}
    </div>
  )
}
