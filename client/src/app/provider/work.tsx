'use client'
import { useEffect, useMemo, useState } from 'react'
import { SILENT } from '@/components/arrival'
import { Chat } from '@/components/chat'
import { Countdown } from '@/components/countdown'
import { MapView } from '@/components/map/map-view'
import { Button, buttonClass, Loading, Panel, Problem } from '@/components/ui'
import { api, ApiError, rupees } from '@/lib/api'
import { useChime } from '@/lib/chime'
import { distance, minutes, type Point } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { useLive } from '@/lib/live'
import { useChannel } from '@/lib/realtime'
import { useNow } from '@/lib/journey'
import { amount, type Live, type Offer, type Trip, type Work } from '@/lib/trip'

/** Requests waiting for an answer and the jobs in progress. `brief` shows only the requests, so none is missed on another tab. */
export function WorkBoard({ online, auto, noStock, onAuto, topic, shop, brief }: { topic: string; shop: Point; brief: boolean; online: boolean; auto: boolean; noStock: boolean; onAuto: (on: boolean) => void }) {
  const [up, setUp] = useState(false)
  const { data, at, error, load } = useLive<Work>('/v1/provider/offers', up ? 10000 : 2000)
  const [moved, setMoved] = useState<Record<string, Live & { at: number }>>({}) // by trip
  const isUp = useChannel(topic, (event, p) => {
    if (event === 'changed') load()
    if (event === 'position') { const x = p as unknown as Live; setMoved((m) => ({ ...m, [x.trip_id]: { ...x, at: Date.now() - x.seconds_ago * 1000 } })) }
  })
  if (up !== isUp) setUp(isUp)
  useEffect(() => { if (up) load() }, [up, load])
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState('')
  const offers = data?.offers ?? []
  const { ready, unlock } = useChime(offers.length > 0)
  const first = offers[0]?.id
  useEffect(() => {
    if (!first) return
    const old = document.title
    document.title = `(!) ${t.work.request}`
    return () => { document.title = old }
  }, [first])
  const act = async (key: string, path: string, body: unknown = {}) => {
    setBusy(key); setProblem('')
    try { await api('POST', path, body) } catch (e) { setProblem((e as ApiError).message) }
    await load()
    setBusy('')
  }
  if (!data) return brief ? null : error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  const heard = data.drivers.some((d) => d.online && d.reachable)
  return (
    <div className={brief && !offers.length && !problem && !error ? 'sr-only' : 'grid gap-6'}>
      {error && <Problem message={error.message} onRetry={load} />}
      {problem && <Problem message={problem} />}
      <div aria-live="assertive" className="grid gap-4 empty:hidden">
        {offers.map((o) => <OfferCard key={o.id} o={o} at={at} busy={busy} onAnswer={(yes) => act(o.id, `/v1/offers/${o.id}/${yes ? 'accept' : 'decline'}`)} />)}
      </div>
      {!brief && <>
      {online && !ready && <Button tone="plain" onClick={() => unlock()}>{t.work.soundOn}</Button>}
      {online && !heard && <p className="rounded-lg bg-cap p-4 text-lg font-medium text-on-cap">{t.work.noDriver}</p>}
      {online && noStock && <p className="rounded-lg bg-cap p-4 text-lg font-medium text-on-cap">{t.work.noStock}</p>}
      <Fleet data={data} at={at} moved={moved} shop={shop} />
      <Panel title={t.work.jobs}>
        {!data.jobs.length && <p className="text-lg text-soft">{online ? `${t.work.noJobs} ${heard ? t.work.waiting : ''}` : t.work.notWaiting}</p>}
        <ul className="grid gap-4">{data.jobs.map((j) => <Job key={j.id} j={j} drivers={data.drivers} topic={topic} busy={busy === j.id} act={(path, body) => act(j.id, path, body)} />)}</ul>
        <label className="mt-4 flex min-h-12 cursor-pointer items-center gap-3 text-lg">
          <input type="checkbox" className="size-6 accent-(--sign)" checked={auto} onChange={(e) => onAuto(e.target.checked)} />{t.work.auto}
        </label>
      </Panel>
      </>}
    </div>
  )
}

/** Every driver who is online, and where the customers wait. */
function Fleet({ data, at, moved, shop }: { data: Work; at: number; moved: Record<string, Live & { at: number }>; shop: Point }) {
  const now = useNow()
  const fleet = data.drivers.filter((d) => d.online && d.at).map((d) => {
    const job = data.jobs.find((j) => j.driver?.id === d.id)
    const asked = { ...d.at!, at: at - d.at!.seconds_ago * 1000 }, told = job && moved[job.id]
    const p = told && told.at > asked.at ? told : asked
    const old = now > 0 && now - p.at > (d.busy ? SILENT : 120000) // someone waiting for work reports less often
    return { id: d.id, lat: p.lat, lng: p.lng, heading: p.heading, kind: d.vehicle_kind, stale: old, label: `${d.name}, ${old ? t.work.silent : d.busy ? t.work.busy : t.work.online}` }
  })
  const where = JSON.stringify(data.jobs.filter((j) => j.lat != null).map((j) => ({ id: j.id, lat: j.lat, lng: j.lng, label: t.work.jobAt(j.address ?? '') })))
  const places = useMemo(() => JSON.parse(where) as (Point & { id: string; label: string })[], [where])
  return (
    <section aria-label={t.work.map}>
      <MapView className="relative h-80 overflow-hidden rounded-xl border border-line" pin={shop} fleet={fleet} places={places} />
      <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-lg">{fleet.map((f) => <li key={f.id}>{f.label}</li>)}</ul>
      {!fleet.length && <p className="text-lg text-soft">{t.work.mapEmpty}</p>}
    </section>
  )
}

function OfferCard({ o, at, busy, onAnswer }: { o: Offer; at: number; busy: string; onAnswer: (yes: boolean) => void }) {
  return (
    <section aria-label={t.work.request} className="rounded-2xl border-4 border-cap bg-panel p-5">
      <p className="text-lg font-semibold">{t.work.request}</p>
      <h2 className="text-3xl font-bold tracking-tight">{[o.need, amount(o)].filter(Boolean).join(': ')}</h2>
      <p className="mt-2 text-xl">{o.address}{o.destination_name && `, ${t.trip.towTo} ${o.destination_name}`}</p>
      {o.note && <p className="mt-1 text-lg text-soft">{o.note}</p>}
      <dl className="my-4 grid grid-cols-3 gap-3 text-center">
        {[[t.work.payout, rupees(o.payout_paise)], [t.work.away, distance(o.distance_m)], [t.work.arrive, `${minutes(o.eta_seconds)} ${t.units.min}`]].map(([k, v]) => (
          <div key={k} className="flex flex-col-reverse justify-end rounded-lg bg-fill p-2"><dt className="text-base leading-tight text-soft">{k}</dt><dd className="text-2xl font-bold">{v}</dd></div>
        ))}
      </dl>
      <p className="mb-3 text-base">{o.payment_method === 'cash' ? t.work.collect(rupees(o.total_paise)) : t.work.inApp}</p>
      <Countdown seconds={o.seconds_left} at={at} />
      <div className="mt-4 grid grid-cols-[1fr_2fr] gap-3">
        <Button tone="plain" className="min-h-16" disabled={!!busy} onClick={() => onAnswer(false)}>{t.work.decline}</Button>
        <Button className="min-h-16 text-2xl" busy={busy === o.id} disabled={!!busy} onClick={() => onAnswer(true)}>{t.work.accept}</Button>
      </div>
    </section>
  )
}

function Job({ j, drivers, topic, busy, act }: { j: Trip; topic: string; drivers: Work['drivers']; busy: boolean; act: (path: string, body?: unknown) => void }) {
  const [changing, setChanging] = useState(false)
  const [dropping, setDropping] = useState(false)
  const free = drivers.filter((d) => d.online && !d.busy)
  const swappable = j.status === 'driver_assigned' || j.status === 'en_route_to_pickup' || (j.status === 'en_route_to_customer' && !j.needs_pickup)
  const assign = (body: unknown) => { setChanging(false); act(`/v1/trips/${j.id}/driver`, body) }
  return (
    <li className="rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-xl font-bold">{[j.need, amount(j)].filter(Boolean).join(': ')}</h3>
        <strong className="text-lg">{rupees(j.payout_paise ?? 0)}</strong>
      </div>
      <p className="text-lg">{j.address}{j.destination_name && `, ${t.trip.towTo} ${j.destination_name}`}</p>
      {(j.note || j.vehicle) && <p className="text-soft">{[j.vehicle && [j.vehicle.label, j.vehicle.plate].filter(Boolean).join(', '), j.note].filter(Boolean).join('. ')}</p>}
      <p role="status" className="mt-2 font-semibold text-sign">{t.trip.step[j.status]}{j.driver && `: ${j.driver.name}`}{j.eta_seconds != null && j.driver && `, ${minutes(j.eta_seconds)} ${t.units.min}`}</p>
      <div className="mt-3 flex flex-wrap gap-3">
        {j.customer?.phone && <a href={`tel:${j.customer.phone}`} className={buttonClass('plain')}>{t.trip.call(j.customer.name)}</a>}
        {swappable && !changing && <Button tone="plain" onClick={() => setChanging(true)}>{t.work.change}</Button>}
        {!dropping && <Button tone="danger" onClick={() => setDropping(true)}>{t.work.dropJob}</Button>}
      </div>
      {(j.status === 'accepted' || (changing && swappable)) && (
        <div className="mt-4 grid gap-3">
          <h4 className="text-lg font-bold">{t.work.choose}</h4>
          {!free.length && <p>{t.work.noneFree}</p>}
          {free.length > 1 && <Button busy={busy} onClick={() => assign({})}>{t.work.nearest}</Button>}
          {free.map((d) => <Button key={d.id} tone={free.length > 1 ? 'plain' : 'main'} busy={busy} onClick={() => assign({ driver_id: d.id })}>{t.work.send(d.name)}</Button>)}
          {changing && <Button tone="plain" onClick={() => setChanging(false)}>{t.cancel}</Button>}
        </div>
      )}
      <div className="mt-3"><Chat trip={j.id} topic={topic} as="provider" name={j.customer?.name || t.chat.from.customer} quick={t.work.quick} /></div>
      {dropping && (
        <div role="group" aria-label={t.work.dropJob} className="mt-4 grid gap-3 rounded-xl border-2 border-danger p-4">
          <p>{t.work.dropAsk}</p>
          <Button tone="danger" busy={busy} onClick={() => act(`/v1/trips/${j.id}/cancel`)}>{t.work.dropYes}</Button>
          <Button tone="plain" onClick={() => setDropping(false)}>{t.work.dropNo}</Button>
        </div>
      )}
    </li>
  )
}
