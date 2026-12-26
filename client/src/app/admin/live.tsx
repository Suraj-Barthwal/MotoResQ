'use client'
import { useMemo, useState } from 'react'
import { MapView } from '@/components/map/map-view'
import { Loading, Problem } from '@/components/ui'
import { api, type ApiError } from '@/lib/api'
import { CITY } from '@/lib/geo'
import { t } from '@/lib/i18n'
import type { Status } from '@/lib/trip'
import { Actions } from './actions'
import { TripHistory } from './trips'

export type Operations = {
  trips: { id: string; code: string; status: Status; need: string; address: string; lat: number; lng: number; provider_name: string | null; driver_id: string | null; driver_name: string | null; created_at: string; seconds_in_stage: number; silent_seconds: number | null }[]
  drivers: { id: string; name: string; provider_name: string; vehicle_kind: string; is_demo: boolean; lat: number; lng: number; heading: number | null; seconds_ago: number; busy: boolean }[]
  providers_online: number; waiting: { providers: number; reports: number }
}
const span = (s: number) => s < 90 ? t.track.seconds(s) : s < 5400 ? t.track.minutes(Math.round(s / 60)) : `${Math.round(s / 3600)} h`
/** Seconds after which a stage deserves a look. Work at the roadside may take an hour. */
const slow = (s: Status) => s === 'in_service' || s === 'transporting' ? 5400 : s === 'accepted' || s === 'driver_assigned' ? 300 : 2400

export function LiveView({ data, error, load }: { data?: Operations; error?: ApiError; load: () => Promise<boolean> }) {
  const where = JSON.stringify((data?.trips ?? []).map((x) => ({ id: x.id, lat: x.lat, lng: x.lng, label: `${x.code}: ${x.need}` })))
  const places = useMemo(() => JSON.parse(where) as { id: string; lat: number; lng: number; label: string }[], [where])
  if (!data) return error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  const busy = data.drivers.filter((d) => d.busy).length, c = t.ops.counts
  const tiles: [string, number][] = [[c.trips, data.trips.length], [c.busy, busy], [c.free, data.drivers.length - busy], [c.providers, data.providers_online]]
  return (
    <div className="grid gap-6">
      {error && <Problem message={error.message} onRetry={load} />}
      <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">{tiles.map(([k, v]) => <div key={k} className="flex flex-col-reverse justify-end"><dt className="text-soft">{k}</dt><dd className="text-4xl font-bold tracking-tight">{v}</dd></div>)}</dl>
      <section aria-label={t.ops.map}>
        <MapView bare pin={CITY} className="map-small relative h-[28rem] overflow-hidden rounded-xl border border-line" places={places}
          fleet={data.drivers.map((d) => ({ id: d.id, lat: d.lat, lng: d.lng, heading: d.heading, kind: d.vehicle_kind, stale: !d.is_demo && d.seconds_ago > 120, label: `${d.name}, ${d.provider_name}, ${d.busy ? t.work.busy : t.work.online}` }))} />
      </section>
      {!data.trips.length ? <p className="text-lg text-soft">{t.ops.calm}</p> : <ul>{data.trips.map((x) => <Running key={x.id} x={x} load={load} />)}</ul>}
    </div>
  )
}

function Running({ x, load }: { x: Operations['trips'][number]; load: () => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const quiet = (x.silent_seconds ?? 0) > 120
  return (
    <li className="grid gap-3 border-b border-line py-4 md:grid-cols-[1fr_auto]">
      <div className="min-w-0">
        <h2 className="text-xl font-bold">{x.need} <span className="font-normal tracking-wider text-soft">{x.code}</span></h2>
        <p className="font-medium">{t.ops.stage(t.trip.step[x.status], span(x.seconds_in_stage))}</p>
        <p className="text-soft">{[x.address, x.provider_name, x.driver_name].filter(Boolean).join(', ')}</p>
        {quiet && <p className="font-medium text-danger">{t.ops.silent(span(x.silent_seconds!))}</p>}
        {x.seconds_in_stage > slow(x.status) && <p className="font-medium text-danger">{t.ops.slow}</p>}
        <button aria-expanded={open} className="min-h-12 font-semibold underline" onClick={() => setOpen(!open)}>{open ? t.ops.hide : t.ops.history}<span className="sr-only"> {x.code}</span></button>
        {open && <TripHistory key={x.status} id={x.id} />}
      </div>
      <Actions label={t.ops.endWhy} subject={x.code} onDone={load} reasoned={{ text: t.ops.end, go: (reason) => api('POST', `/v1/admin/trips/${x.id}/end`, { reason }) }} />
    </li>
  )
}
