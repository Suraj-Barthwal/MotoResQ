'use client'
import { useEffect, useState } from 'react'
import { Chat } from '@/components/chat'
import { MapView } from '@/components/map/map-view'
import { Sheet } from '@/components/map/sheet'
import { Photo, PhotoButton, usePhotos } from '@/components/photo'
import { Rate } from '@/components/rate'
import { Gate, useSession } from '@/components/session'
import { Button, buttonClass, Loading, Panel, Problem } from '@/components/ui'
import { api, ApiError, rupees, type Me } from '@/lib/api'
import { CITY, distance, minutes, type Point } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { nextTurn, useWay, type Way } from '@/lib/journey'
import { useLive } from '@/lib/live'
import { useChannel } from '@/lib/realtime'
import { useAwake, useReporting, useStages } from '@/lib/reporting'
import { amount, type Live, type Status, type Trip } from '@/lib/trip'

export default function Page() {
  return <Gate roles={['driver']}>{(me) => <Driver me={me} />}</Gate>
}

function Driver({ me }: { me: Me }) {
  const { reload } = useSession()
  const topic = `user:${me.id}`
  const [online, setOnline] = useState(!!me.driver?.online)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<Live | null>(null)
  const [last, setLast] = useState<Trip>() // the job that just ended, to rate its customer
  const [up, setUp] = useState(false)
  const { data, error, load, put } = useLive<{ trip: Trip | null }>('/v1/trips/active', up ? 15000 : 3000)
  const isUp = useChannel(topic, (event) => { if (event === 'changed') load() })
  if (up !== isUp) setUp(isUp)
  useEffect(() => { if (up) load() }, [up, load])
  const { shown: trip, waiting, go } = useStages(data?.trip, (x) => { put({ trip: x.status === 'completed' ? null : x }); if (x.status === 'completed') setLast(x) }, load)
  const { fix, trouble, queued } = useReporting(online, !!trip, setProgress)
  useAwake(online)
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true); setProblem('')
    try { await work() } catch (e) { setProblem((e as ApiError).message); load() }
    setBusy(false)
  }
  const notes = (
    <div className="grid gap-3 empty:hidden">
      {online && trouble && <Problem message={trouble} />}
      {(waiting || queued) && <p role="status" className="rounded-lg bg-cap p-3 font-medium text-on-cap">{waiting ? t.nav.queued : t.nav.offline}</p>}
      {error && error.status !== 0 && <Problem message={error.message} onRetry={load} />}
      {problem && <Problem message={problem} />}
    </div>
  )
  if (trip) return <Job key={trip.id} trip={trip} topic={topic} here={fix} progress={progress?.trip_id === trip.id ? progress : trip.live} busy={busy} notes={notes}
    onNext={(to, pin) => act(() => go(to, fix ? { lat: fix.lat, lng: fix.lng } : {}, pin))} onProof={async (path) => put({ trip: await api<Trip>('POST', `/v1/trips/${trip.id}/photo`, { path }) })} />
  return (
    <div className="grid gap-5 pt-4">
      <h1 className="text-2xl font-bold">{t.driver.worksFor} {me.driver?.provider_name}</h1>
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl p-4 ${online ? 'bg-sign text-on-sign' : 'border border-line bg-panel'}`}>
        <p role="status" className="text-lg font-semibold">{online ? t.driver.online : t.driver.offline}</p>
        <Button tone={online ? 'plain' : 'main'} className={online ? 'bg-on-sign! text-sign!' : ''} busy={busy}
          onClick={() => act(async () => { await api('PUT', '/v1/driver/online', { online: !online }); setOnline(!online); reload() })}>{online ? t.driver.goOffline : t.driver.goOnline}</Button>
      </div>
      {notes}
      {!data && !error && <Loading />}
      {last && <>
        <div role="status"><p className="text-4xl font-bold tracking-tight">{t.trip.step.completed}</p><p className="mt-1 text-2xl">{last.payment_method === 'cash' ? t.driver.cash(rupees(last.total_paise)) : t.driver.noCash}</p></div>
        <Rate trip={last} question={t.rate.driver(last.customer?.name || t.chat.from.customer)} onDone={setLast} />
      </>}
      {data && <div><p className="text-4xl font-bold tracking-tight">{t.driver.none}</p><p className="mt-2 text-xl text-soft">{online ? `${t.driver.noneBody} ${t.nav.awake}` : t.driver.offBody}</p></div>}
      <Day key={last?.id ?? ''} />
    </div>
  )
}

/** What the driver did today, and how customers recognise them. */
function Day() {
  const [day, setDay] = useState<{ jobs: number; total_paise: number; cash_paise: number; rating: number | null; has_photo: boolean }>()
  const [photo, setPhoto] = useState('')
  useEffect(() => { api<NonNullable<typeof day>>('GET', '/v1/driver/today').then(setDay, () => {}) }, [])
  if (!day) return null
  return (
    <>
      <Panel title={t.nav.today}>
        <dl className="grid grid-cols-3 gap-3 text-center">
          {[[t.nav.jobs(day.jobs).replace(/^\d+ /, ''), String(day.jobs)], [t.nav.value, rupees(day.total_paise)], [t.nav.cash, rupees(day.cash_paise)]].map(([k, v]) => (
            <div key={k} className="flex flex-col-reverse justify-end"><dt className="text-base text-soft">{k}</dt><dd className="text-2xl font-bold">{v}</dd></div>
          ))}
        </dl>
      </Panel>
      {photo && <div className="w-32"><Photo src={photo} alt={t.photo.mine} className="aspect-square" /></div>}
      <PhotoButton bucket="avatars" label={day.has_photo || photo ? t.photo.change : t.photo.mine} onPath={async (path) => setPhoto((await api<{ photo: string }>('PUT', '/v1/driver/photo', { path })).photo)} />
    </>
  )
}

type JobProps = { trip: Trip; topic: string; here?: Point & { heading?: number }; progress: Live | null; busy: boolean; notes: React.ReactNode; onNext: (to: Status, pin?: string) => void; onProof: (path: string) => Promise<void> }

function Job({ trip, topic, here, progress, busy, notes, onNext, onProof }: JobProps) {
  const [pin, setPin] = useState('')
  const [covered, setCovered] = useState(0)
  const got = useWay(trip.id, progress)
  const photos = usePhotos(trip.id, trip.photos)
  const next = trip.next as keyof typeof t.driver.go | null
  const leg = trip.status === 'driver_assigned' ? (trip.needs_pickup ? 'pickup' : 'customer') : trip.status === 'en_route_to_pickup' ? 'pickup'
    : trip.status === 'picked_up' || trip.status === 'en_route_to_customer' ? 'customer' : trip.status === 'transporting' ? 'destination' : null
  const way = got && leg === got.leg ? got : undefined
  // Collected without signal: the line on to the customer came with the first one, only its turns are missing.
  const line = way?.polyline ?? (leg === 'customer' && got?.leg === 'pickup' ? got.polyline_after : undefined)
  const customer = trip.lat != null && trip.lng != null ? { lat: trip.lat, lng: trip.lng } : CITY
  const target: Point = leg === 'pickup' && trip.provider ? trip.provider : leg === 'destination' && trip.dest_lat != null && trip.dest_lng != null ? { lat: trip.dest_lat, lng: trip.dest_lng } : customer
  const at = here ?? (progress ? { lat: progress.lat, lng: progress.lng } : undefined)
  const left = progress?.leg === leg ? progress : undefined
  return (
    <div className="map-page">
      <MapView className="absolute inset-0 lg:relative lg:flex-1" pin={target} covered={covered} route={line} follow={!!leg}
        vehicle={at && { ...at, heading: here?.heading ?? progress?.heading ?? null, kind: trip.driver?.vehicle_kind ?? 'car', label: t.map.me }} />
      {leg && <Turn way={way} left={left} />}
      <Sheet onCover={setCovered} step={trip.status}>
        <div className="grid gap-4">
          {notes}
          <div>
            <p role="status" className="text-lg font-semibold text-sign">{t.trip.step[trip.status]}</p>
            <h1 className="text-3xl font-bold tracking-tight">{[trip.need, amount(trip)].filter(Boolean).join(': ')}</h1>
            <p className="mt-1 text-xl">{leg && `${t.nav.to[leg]} `}<strong>{leg === 'pickup' ? trip.provider?.name : leg === 'destination' ? trip.destination_name : trip.address}</strong></p>
            {trip.vehicle && <p className="text-lg">{[trip.vehicle.label, trip.vehicle.plate].filter(Boolean).join(', ')}</p>}
            {trip.note && <p className="text-lg text-soft">{trip.note}</p>}
          </div>
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (next) onNext(next, trip.status === 'arrived' ? pin : undefined); setPin('') }}>
            {trip.status === 'arrived' && (
              <div>
                <label htmlFor="pin" className="mb-1 block text-lg font-medium">{t.driver.pin}</label>
                <input id="pin" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} required pattern="[0-9]{4}" inputMode="numeric" autoComplete="off" aria-describedby="pin-hint"
                  className="h-20 w-full rounded-lg border border-transparent bg-fill text-center text-5xl font-bold tracking-tight tracking-[.3em] text-ink" />
                <p id="pin-hint" className="mt-1 text-soft">{t.driver.pinHint}</p>
              </div>
            )}
            {next === 'completed' && <p className="rounded-lg bg-cap p-4 text-xl font-bold text-on-cap">{trip.payment_method === 'cash' ? t.driver.cash(rupees(trip.total_paise)) : t.driver.noCash}</p>}
            {next && <Button type="submit" className="min-h-20 w-full text-2xl" busy={busy}>{t.driver.go[next]}</Button>}
          </form>
          {(trip.status === 'arrived' || trip.status === 'in_service' || trip.status === 'transporting') && (
            <>{photos.proof && <Photo src={photos.proof} alt={t.photo.proof} />}<PhotoButton camera label={trip.photos.proof ? t.photo.again : t.photo.takeProof} onPath={onProof} /></>
          )}
          <div className="grid grid-cols-2 gap-3">
            {trip.customer?.phone && <a className={buttonClass('plain')} href={`tel:${trip.customer.phone}`}>{t.driver.call(trip.customer.name)}</a>}
            {leg && <a className={`${buttonClass('plain')} text-center`} target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lng}`}>{t.driver.maps}</a>}
          </div>
          <Chat trip={trip.id} topic={topic} as="driver" name={trip.customer?.name || t.chat.from.customer} quick={t.chat.driverQuick} />
          {photos.problem && <Photo src={photos.problem} alt={t.photo.problem} />}
          {way && <Steps way={way} />}
          <p className="text-base text-soft">{t.nav.awake}</p>
        </div>
      </Sheet>
    </div>
  )
}

const arrows = { left: 'M19 21v-7a5 5 0 0 0-5-5H5m5-5L5 9l5 5', right: 'M5 21v-7a5 5 0 0 1 5-5h9m-5-5 5 5-5 5', straight: 'M12 21V4m-6 6 6-6 6 6', arrive: 'M12 21s7-7 7-12a7 7 0 1 0-14 0c0 5 7 12 7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', start: 'M12 21V4m-6 6 6-6 6 6' }
const Arrow = ({ turn }: { turn: keyof typeof arrows }) => <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.600" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d={arrows[turn]} /></svg>

/** The next turn, like a road sign over the map. */
function Turn({ way, left }: { way?: Way; left?: Live }) {
  const turn = way && nextTurn(way, left?.leg_m ?? way.total_m)
  return (
    <div className="absolute top-9 right-[4.5rem] left-3 z-1 rounded-xl bg-black p-3 text-white shadow-lg lg:top-14 lg:right-auto lg:left-[31rem] lg:w-96">
      {!turn ? <p className="text-lg">{t.nav.noRoute}…</p> : (
        <div className="flex items-center gap-3">
          <Arrow turn={turn.step.turn} />
          <div className="min-w-0">
            <p aria-live="polite" className="text-xl leading-tight font-bold">{turn.in_m < 40 ? t.nav.now : t.nav.in(distance(turn.in_m))}, {t.nav.turns[turn.step.turn]}{turn.step.road && ` ${t.nav.onto(turn.step.road)}`}</p>
            {left?.leg_seconds != null && <p className="text-lg">{t.nav.left(minutes(left.leg_seconds), distance(left.leg_m ?? 0))}</p>}
          </div>
        </div>
      )}
    </div>
  )
}

function Steps({ way }: { way: Way }) {
  return (
    <details className="rounded-xl border border-line bg-panel px-4">
      <summary className="min-h-12 cursor-pointer py-3 text-lg font-semibold">{t.nav.steps}</summary>
      <ol className="pb-3">
        {way.steps.map((s, i) => <li key={i} className="flex justify-between gap-3 border-t border-line py-2"><span className="first-letter:uppercase">{t.nav.turns[s.turn]}{s.road && ` ${t.nav.onto(s.road)}`}</span><span className="shrink-0 text-soft">{distance(s.distance_m)}</span></li>)}
      </ol>
    </details>
  )
}
