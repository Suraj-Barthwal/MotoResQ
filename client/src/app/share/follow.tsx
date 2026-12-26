'use client'
import Link from 'next/link'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Arrival, useSilent } from '@/components/arrival'
import { MapView } from '@/components/map/map-view'
import { Sheet } from '@/components/map/sheet'
import { buttonClass, Loading, Problem } from '@/components/ui'
import { api, ApiError } from '@/lib/api'
import { CITY, type Point } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { isOpen, type Live, type Status } from '@/lib/trip'

type Shared = {
  status: Status; need: string; customer_name: string; provider_name: string | null; ended_at: string | null
  driver: { name: string; vehicle_kind: string; vehicle_label: string; plate: string | null } | null
  at: (Point & { address: string }) | null; destination: (Point & { name: string }) | null
  live: (Omit<Live, 'trip_id'> & { polyline: string | null; polyline_after: string | null }) | null
}
const watch = (f: () => void) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }

/** What a friend sees: where the helper is and when they arrive. Works without an account, by asking every few seconds. */
export function Follow() {
  const token = useSyncExternalStore(watch, () => location.hash.slice(1), () => null)
  const [state, setState] = useState<{ token: string; trip: Shared; got: number }>()
  const [error, setError] = useState<ApiError>()
  const [covered, setCovered] = useState(0)
  useEffect(() => {
    if (!token) return
    let gone = false, timer: ReturnType<typeof setTimeout>
    const go = async () => {
      let every = 4000
      try {
        const trip = await api<Shared>('POST', '/v1/share/view', { token }, false)
        if (gone) return
        setState({ token, trip, got: Date.now() }); setError(undefined)
        if (!isOpen(trip.status)) every = 60000
      } catch (e) {
        if (gone) return
        setError(e as ApiError)
        if ((e as ApiError).status === 404) { setState(undefined); return }
      }
      timer = setTimeout(go, every)
    }
    timer = setTimeout(go, 0)
    return () => { gone = true; clearTimeout(timer) }
  }, [token])
  const trip = state?.token === token ? state?.trip : undefined
  const seen = trip?.live ? { ...trip.live, trip_id: '', at: state!.got - trip.live.seconds_ago * 1000 } : undefined
  const silent = useSilent(seen)

  if (token === '') return <Ended title={t.share.incomplete} />
  if (error?.status === 404) return <Ended title={t.share.ended} body={t.share.endedBody} />
  if (!trip) return error ? <div className="pt-6"><Problem message={error.message} /></div> : <Loading />
  const who = { driver: trip.driver?.name ?? '', provider: trip.provider_name ?? '', item: '', place: trip.destination?.name ?? '' }
  if (!isOpen(trip.status)) return <Ended title={t.share.over} body={t.share.status[trip.status](who)} />
  const moving = trip.live?.leg && trip.status !== 'arrived' && trip.status !== 'in_service'
  return (
    <div className="map-page">
      <MapView className="absolute inset-0 lg:relative lg:flex-1" pin={trip.at ?? CITY} covered={covered}
        vehicle={trip.live && trip.driver ? { ...trip.live, kind: trip.driver.vehicle_kind, label: t.track.vehicle(trip.driver.name), stale: silent } : undefined}
        route={moving ? trip.live?.polyline ?? undefined : undefined} routeAfter={moving ? trip.live?.polyline_after ?? undefined : undefined} />
      <Sheet onCover={setCovered}>
        {error && <p role="status" className="mb-3 rounded-lg bg-cap p-3 font-medium text-on-cap">{error.message}</p>}
        <p className="text-lg font-semibold text-sign">{t.share.heading(trip.customer_name)}: {trip.need}</p>
        <h1 aria-live="polite" className="mb-4 text-3xl font-bold tracking-tight">{t.share.status[trip.status](who)}</h1>
        <Arrival status={trip.status} seen={seen} />
        {trip.driver && (
          <section aria-label={t.share.helper} className="mb-5 rounded-xl border border-line bg-panel p-4">
            <p className="text-xl font-bold">{who.driver}</p>
            <p className="text-lg">{[trip.driver.vehicle_label, t.provider.vehicles[trip.driver.vehicle_kind as keyof typeof t.provider.vehicles]].filter(Boolean).join(', ')}</p>
            {trip.driver.plate && <p className="mt-2 inline-block rounded border-2 border-ink bg-panel px-3 py-1 text-xl font-bold tracking-wider text-ink">{trip.driver.plate}</p>}
            <p className="mt-2 text-soft">{trip.provider_name}</p>
          </section>
        )}
        <p className="text-lg">{trip.at?.address}{who.place && `, ${t.trip.towTo} ${who.place}`}</p>
      </Sheet>
    </div>
  )
}

function Ended({ title, body }: { title: string; body?: string }) {
  return (
    <div className="grid gap-4 pt-10">
      <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
      {body && <p className="text-lg">{body}</p>}
      <Link href="/" className={`${buttonClass()} justify-self-start`}>{t.errors.goHome}</Link>
    </div>
  )
}
