'use client'
import { useParams, useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'
import { Arrival, useSilent } from '@/components/arrival'
import { Chat } from '@/components/chat'
import { Countdown } from '@/components/countdown'
import { MapView } from '@/components/map/map-view'
import { Sheet } from '@/components/map/sheet'
import { Photo, PhotoButton, usePhotos } from '@/components/photo'
import { PayBox, PayStatus, Tip } from '@/components/pay'
import { Rate } from '@/components/rate'
import { Report } from '@/components/report'
import { ShareTrip, Sos } from '@/components/safety'
import { Gate } from '@/components/session'
import { Button, buttonClass, Loading, Problem } from '@/components/ui'
import { api, ApiError, rupees } from '@/lib/api'
import { useStored } from '@/lib/browser-state'
import { CITY, distance, minutes } from '@/lib/geo'
import { env } from '@/lib/env'
import { t } from '@/lib/i18n'
import { useTrip, useWay } from '@/lib/journey'
import { amount, canCancel, clock, isOpen, type Trip } from '@/lib/trip'

export default function Page() {
  return <div className="map-page"><Gate roles={['customer']}>{(me) => <TripScreen topic={`user:${me.id}`} />}</Gate></div>
}

/** The same object until its content changes, so the map does not move on every refresh. */
function useSame<T>(value: T): T {
  const key = JSON.stringify(value)
  return useMemo(() => JSON.parse(key) as T, [key])
}

function TripScreen({ topic }: { topic: string }) {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const { data: trip, at, error, load, put, seen } = useTrip(id, topic)
  const running = !!trip && isOpen(trip.status)
  const way = useWay(running ? id : undefined, seen)
  const silent = useSilent(seen)
  const photos = usePhotos(id, trip?.photos)
  const [covered, setCovered] = useState(0)
  const [problem, setProblem] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<number>() // the cancellation fee on show
  const [, setHere] = useStored('place', { ...CITY, name: '', set: false })
  const [, setWish] = useStored('wish', { quantity: 3 })

  const act = async (go: () => Promise<void>) => {
    setBusy(true); setProblem(undefined)
    try { await go() } catch (e) { setProblem(e as ApiError); load() }
    setBusy(false)
  }
  const collecting = !!trip?.provider && (!trip.driver || seen?.leg === 'pickup')
  const eta = minutes((trip?.driver ? seen?.leg_seconds : trip?.eta_seconds) ?? 60)
  const destination = useSame(trip?.dest_lat != null && trip.dest_lng != null ? { lat: trip.dest_lat, lng: trip.dest_lng } : null) ?? undefined
  const stops = useSame(running && collecting && trip.provider ? [{ id: trip.provider.id, lat: trip.provider.lat, lng: trip.provider.lng, minutes: eta, label: trip.provider.name }] : [])

  const driving = running && way && seen?.leg === way.leg
  const vehicle = running && trip.driver && seen ? { lat: seen.lat, lng: seen.lng, heading: seen.heading, kind: trip.driver.vehicle_kind, label: t.track.vehicle(trip.driver.name), stale: silent } : undefined

  if (!trip) return <div className="p-4">{error ? <Problem message={error.status === 404 ? t.trip.missing : error.message} onRetry={error.status === 404 ? undefined : load} /> : <Loading />}</div>
  const words = t.trip.status[trip.status], unpaid = trip.status === 'searching' && trip.payment?.state === 'needs_card' && !trip.payment.again
  const special = unpaid ? t.pay.notReady : trip.cancel_reason === 'card_not_confirmed' ? t.pay.neverConfirmed : trip.events.at(-1)?.by === 'admin' ? { title: t.trip.endedByUs, body: trip.cancel_reason ?? '' } : undefined
  const who = { driver: trip.driver?.name ?? '', provider: trip.provider?.name ?? trip.offer?.provider_name ?? '', item: trip.item?.toLowerCase() ?? '', place: trip.destination_name ?? '' }
  const again = () => {
    if (trip.lat != null && trip.lng != null) setHere({ lat: trip.lat, lng: trip.lng, name: trip.address ?? '', set: true })
    setWish({ ...(trip.item_id ? { item: trip.item_id } : {}), quantity: trip.quantity ?? 3, ...(destination ? { destination: { ...destination, name: trip.destination_name ?? '' } } : {}) } as { quantity: number })
    router.push(`/?need=${trip.service_id}`)
  }
  return (
    <>
      <MapView className="absolute inset-0 lg:relative lg:flex-1" pin={{ lat: trip.lat ?? CITY.lat, lng: trip.lng ?? CITY.lng }} destination={destination} covered={covered} stops={stops}
        vehicle={vehicle} route={driving ? way.polyline : undefined} routeAfter={driving ? way.polyline_after : undefined} />
      {running && <Sos trip={trip} />}
      <Sheet onCover={setCovered} step={trip.status}>
        {error && <p role="status" className="mb-3 rounded-lg bg-cap p-3 font-medium text-on-cap">{t.trip.stale} {clock(new Date(at).toISOString())}. {error.message}</p>}
        <div aria-live="polite" className="mb-5">
          <h1 className="text-3xl font-bold tracking-tight">{special?.title ?? words.title(who)}</h1>
          <p className="mt-1 text-lg text-soft">{special?.body ?? words.body(who)}</p>
        </div>
        {trip.status === 'offered' && trip.offer && <div className="mb-5"><Countdown seconds={trip.offer.seconds_left} at={at} /></div>}
        <Arrival status={trip.status} seen={seen} fallback={trip.eta_seconds} />
        {problem && <div className="mb-4"><Problem message={problem.message} /></div>}

        <PayBox trip={trip} onDone={put} />
        {trip.pin && (
          <section aria-labelledby="pin" className="mb-6 flex items-center justify-between gap-4 rounded-xl bg-cap p-5 text-on-cap">
            <div>
              <h2 id="pin" className="text-xl font-bold">{t.trip.pin}</h2>
              <p className="mt-1 text-base">{t.trip.pinHint}</p>
            </div>
              <p data-pin className="shrink-0 text-5xl font-bold tracking-tight tracking-[.2em] tabular-nums" aria-label={[...trip.pin].join(' ')}>{trip.pin}</p>
          </section>
        )}
        {trip.pin_locked && isOpen(trip.status) && (
          <div className="mb-6 rounded-xl border-2 border-danger bg-panel p-4">
            <p className="mb-3">{t.trip.pinLocked}</p>
            <Button busy={busy} onClick={() => act(async () => put(await api<Trip>('POST', `/v1/trips/${id}/pin`, {})))}>{t.trip.newPin}</Button>
          </div>
        )}

        {trip.driver && isOpen(trip.status) && (
          <section aria-label={t.trip.driver} className="mb-6 rounded-xl border border-line bg-panel p-4">
            <div className="flex gap-4">
              {photos.driver && <div className="w-20 shrink-0"><Photo src={photos.driver} alt={t.photo.helper(trip.driver.name)} className="aspect-square" /></div>}
              <div>
            <p className="text-xl font-bold">{trip.driver.name}</p>
            <p className="text-base text-soft">{trip.driver.rating ? t.track.rated(trip.driver.rating, trip.driver.rating_count) : t.track.unrated}</p>
            <p className="text-lg">{[trip.driver.vehicle_label, t.provider.vehicles[trip.driver.vehicle_kind as keyof typeof t.provider.vehicles]].filter(Boolean).join(', ')}</p>
              </div>
            </div>
            {trip.driver.plate && <p className="mt-2 inline-block rounded border-2 border-ink bg-panel px-3 py-1 text-xl font-bold tracking-wider text-ink">{trip.driver.plate}</p>}
            <p className="mt-2 text-base text-soft">{trip.provider?.name}</p>
            {trip.driver.phone && <a className={`${buttonClass()} mt-3 w-full`} href={`tel:${trip.driver.phone}`}>{t.trip.call(trip.driver.name)}</a>}
            <div className="mt-3">{trip.driver.is_demo ? <p className="text-base text-soft">{t.track.demoDriver}</p> : <Chat trip={id} topic={topic} as="customer" name={trip.driver.name} quick={t.chat.customerQuick} />}</div>
          </section>
        )}
        {!trip.driver && trip.provider?.phone && isOpen(trip.status) && <a className={`${buttonClass('plain')} mb-6 w-full`} href={`tel:${trip.provider.phone}`}>{t.trip.call(trip.provider.name)}</a>}

        {running && <div className="mb-6"><ShareTrip trip={trip} /></div>}
        {trip.status === 'completed' && <div className="mb-6"><Rate trip={trip} question={t.rate.customer} onDone={put} /></div>}
        <Tip trip={trip} onDone={put} />
        {photos.proof && <div className="mb-6"><Photo src={photos.proof} alt={t.photo.proof} /></div>}
        {canCancel(trip.status) && (
          <div className="mb-6 grid gap-3">
            {photos.problem && <Photo src={photos.problem} alt={t.photo.problem} />}
            {!env.demo && <PhotoButton label={trip.photos.problem ? t.photo.again : t.photo.add} onPath={async (path) => put(await api<Trip>('POST', `/v1/trips/${id}/photo`, { path }))} />}
          </div>
        )}

        {trip.status === 'no_provider_found' && !special && (
          <div className="mb-6 grid gap-3">
            <Button busy={busy} onClick={() => act(async () => { const n = await api<Trip>('POST', `/v1/trips/${id}/retry`, {}); router.replace(`/trip/${n.id}`) })}>{t.trip.searchAgain}</Button>
            <div className="grid grid-cols-2 gap-3">
              {[['112', t.home.call112], ['108', t.home.call108]].map(([n, what]) => <a key={n} href={`tel:${n}`} className={`${buttonClass('danger')} flex-wrap gap-x-2 text-center`}><strong className="text-2xl">{n}</strong> {what}</a>)}
            </div>
          </div>
        )}

        {!running && trip.provider && !env.demo && <div className="mb-6"><Report trip={trip} onDone={put} /></div>}

        <section aria-labelledby="price" className="mb-6">
          <h2 id="price" className="mb-1 text-xl font-bold">{[trip.service_name, amount(trip)].filter(Boolean).join(': ')}</h2>
          <p className="mb-3 text-base text-soft">{trip.address}{trip.destination_name && `, ${t.trip.towTo} ${trip.destination_name}`}</p>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1 rounded-xl border border-line bg-panel p-4 text-base">
            <dt>{t.find.base}</dt><dd className="text-right">{rupees(trip.price.base_paise)}</dd>
            <dt>{t.find.travel} ({distance(trip.price.distance_m)})</dt><dd className="text-right">{rupees(trip.price.distance_paise)}</dd>
            {trip.item && <><dt>{amount(trip)}</dt><dd className="text-right">{rupees(trip.price.items_paise)}</dd></>}
            {trip.price.discount_paise > 0 && <><dt>{t.trip.held}</dt><dd className="text-right">−{rupees(trip.price.discount_paise)}</dd></>}
            <dt className="text-lg font-bold">{t.find.total}</dt><dd className="text-right text-lg font-bold">{rupees(trip.total_paise)}</dd>
          </dl>
          <PayStatus trip={trip} />
          {trip.quoted_paise !== undefined && trip.total_paise < trip.quoted_paise && <p className="mt-2 font-semibold text-sign">{t.trip.cheaper(rupees(trip.quoted_paise - trip.total_paise))}</p>}
        </section>

        <section aria-labelledby="so-far" className="mb-6">
          <h2 id="so-far" className="mb-2 text-xl font-bold">{t.trip.soFar}</h2>
          <ol className="border-l-2 border-line pl-4">
            {trip.events.map((e, i) => <li key={i} className="flex justify-between gap-3 py-1"><span>{e.by === 'admin' ? t.trip.endedByUs : t.trip.step[e.status]}</span><time dateTime={e.at} className="shrink-0 text-soft">{clock(e.at)}</time></li>)}
          </ol>
          <p className="mt-2 text-base text-soft">{t.trip.code} <strong className="tracking-wider text-ink">{trip.code}</strong></p>
        </section>

        {canCancel(trip.status) && (asking === undefined
          ? <Button tone="danger" className="w-full" busy={busy} onClick={() => act(async () => setAsking((await api<{ fee_paise: number }>('GET', `/v1/trips/${id}/cancellation`)).fee_paise))}>{t.trip.cancel}</Button>
          : (
            <div role="group" aria-labelledby="sure" className="rounded-xl border-2 border-danger bg-panel p-4">
              <p id="sure" className="mb-3 text-lg font-bold">{asking ? t.trip.cancelFee(rupees(asking)) : t.trip.cancelFree}</p>
              <div className="grid gap-3">
                <Button tone="danger" busy={busy} onClick={() => act(async () => { try { put(await api<Trip>('POST', `/v1/trips/${id}/cancel`, { fee_paise: asking })) } finally { setAsking(undefined) } })}>{t.trip.cancelYes}</Button>
                <Button tone="plain" onClick={() => setAsking(undefined)}>{t.trip.cancelNo}</Button>
              </div>
            </div>
          ))}
        {!isOpen(trip.status) && <Button tone={trip.status === 'no_provider_found' ? 'plain' : 'main'} className="w-full" onClick={again}>{t.trip.again}</Button>}
      </Sheet>
    </>
  )
}
