'use client'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from '@/components/icon'
import { MapView } from '@/components/map/map-view'
import { PlaceSearch } from '@/components/map/place-search'
import { Sheet } from '@/components/map/sheet'
import { ROUGH, USELESS, useLocate, type Fix } from '@/components/map/use-locate'
import { useSession } from '@/components/session'
import { Button, Problem } from '@/components/ui'
import { api, ApiError, rupees, type Service } from '@/lib/api'
import { readStored, useParam, useStored } from '@/lib/browser-state'
import { env } from '@/lib/env'
import { CITY, minutes, samePoint, type Nearby, type Place, type Point } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { amount, when, type Trip } from '@/lib/trip'
import { Providers } from './providers'
import { Request } from './request'

/** `accuracy` comes with a device's own reading. `rough`: only the area is known, so nothing is searched or sent until the person confirms. */
type Here = Place & { set: boolean; accuracy?: number; rough?: number; problem?: string }
type Wish = { item?: string; quantity: number; destination?: Place }
const nowhere: Here = env.demo ? { lat: 30.3245, lng: 78.0418, name: 'Clock Tower', set: true } : { ...CITY, name: '', set: false }
const plain: Wish = { quantity: 3 }

export default function Home() {
  const [services, setServices] = useState<Service[]>()
  const [cards, setCards] = useState(false)
  const [problem, setProblem] = useState('')
  const [here, setHere] = useStored<Here>('place', nowhere)
  const [wish, setWish] = useStored<Wish>('wish', plain)
  const [need, setNeed] = useParam('need')
  const [picked, setPicked] = useState('')
  const [covered, setCovered] = useState(0)
  const [answer, setAnswer] = useState<{ key: string; list: Nearby[]; error?: string }>()
  const [attempt, setAttempt] = useState(0)

  const session = useSession()
  const customer = session.status === 'ready' && session.me.role === 'customer'
  const [running, setRunning] = useState<Trip | null>(null)
  const [past, setPast] = useState<Trip[]>([])
  useEffect(() => { if (customer) api<{ trips: Trip[] }>('GET', '/v1/trips').then((r) => setPast(r.trips.slice(0, 3)), () => {}) }, [customer])
  useEffect(() => { if (customer) api<{ trip: Trip | null }>('GET', '/v1/trips/active').then((r) => setRunning(r.trip), () => {}) }, [customer])

  const load = useCallback(() => api<{ services: Service[]; cards: boolean }>('GET', '/v1/services', undefined, false)
    .then((r) => { setCards(r.cards && !!env.stripeKey); setServices(r.services.filter((x) => x.category === 'roadside')); setProblem('') }, (e) => setProblem(e.message)), [])
  useEffect(() => { load() }, [load])

  const moveTo = useCallback((p: Point & { name?: string; accuracy?: number }) => {
    const next: Here = { lat: p.lat, lng: p.lng, name: p.name ?? '', set: true, accuracy: p.accuracy }
    setHere(next)
    api<Place>('GET', `/v1/reverse-geocode?${new URLSearchParams({ lat: String(p.lat), lng: String(p.lng) })}`, undefined, false).then(
      (r) => ({ ...next, name: p.name || r.name }),
      (e: ApiError) => ({ ...next, problem: e.code === 'outside_service_area' ? e.message : undefined }),
    ).then((named) => { if (samePoint(readStored('place', nowhere), named)) setHere(named) })
  }, [setHere])
  const found = useCallback((p: Fix) => {
    if (p.accuracy > ROUGH) setHere({ lat: p.lat, lng: p.lng, name: '', set: false, rough: p.accuracy })
    else moveTo(p)
  }, [moveTo, setHere])
  const { busy: locating, problem: locateProblem, locate, stop } = useLocate(found)
  // A choice made by hand wins over a reading that is still on its way.
  const choose = useCallback((p: Point & { name?: string }) => { stop(); moveTo({ lat: p.lat, lng: p.lng, name: p.name }) }, [stop, moveTo])

  // Someone who already allowed location should not have to ask for it again.
  useEffect(() => {
    if (env.demo || readStored('place', nowhere).set) return
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') locate() }, () => {})
  }, [locate])

  const service = services?.find((s) => s.id === need)
  const item = service?.items.find((i) => i.id === wish.item) ?? service?.items[0]
  const quantity = item ? Math.min(wish.quantity, item.max_quantity) : 0
  const towing = service?.transports_to === 'garage'
  const destination = towing ? wish.destination : undefined
  const key = useMemo(() => {
    if (!service || !here.set || here.problem || (towing && !destination)) return ''
    const q = new URLSearchParams({ service_id: service.id, lat: String(here.lat), lng: String(here.lng) })
    if (item) { q.set('item_id', item.id); q.set('quantity', String(quantity)) }
    if (destination) { q.set('dest_lat', String(destination.lat)); q.set('dest_lng', String(destination.lng)) }
    return `${q}`
  }, [service, here, item, quantity, towing, destination])
  useEffect(() => {
    if (!key) return
    let old = false
    const timer = setTimeout(() => {
      api<{ providers: Nearby[] }>('GET', `/v1/providers/nearby?${key}`, undefined, false).then(
        (r) => { if (!old) setAnswer({ key, list: r.providers }) },
        (e) => { if (!old) setAnswer({ key, list: [], error: e.message }) })
    }, 250)
    return () => { old = true; clearTimeout(timer) }
  }, [key, attempt])

  const current = key && answer?.key === key ? answer : undefined
  const chosen = current?.list.find((p) => p.id === picked) ?? current?.list[0]
  const stops = useMemo(() => current?.list.map((p) => ({
    id: p.id, lat: p.lat, lng: p.lng, minutes: minutes(p.eta_seconds), label: `${p.name}, ${minutes(p.eta_seconds)} ${t.units.min}, ${rupees(p.quote.total_paise)}`,
  })), [current])

  const refresh = () => { setAnswer(undefined); setAttempt((n) => n + 1) }

  const where = (
    <div className="mb-8 lg:max-w-xl">
      <PlaceSearch label={t.map.where} near={here.set && !here.problem ? here : CITY} onPick={choose} value={locating ? `${t.map.locating}…` : here.set ? here.name || t.map.pinned : ''} />
      {!env.demo && (
        <Button tone={here.set || here.rough ? 'plain' : 'main'} className="mt-3 w-full" busy={locating} onClick={locate}>
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M21.500 2.500 13 21.500l-2.500-8L2.500 11z" fill="currentColor" /></svg>
          {locating ? `${t.map.locating}…` : t.map.locate}
        </Button>
      )}
      <p role="status" className="mt-2 text-base text-soft">
        {locating ? `${t.map.locating}…` : here.set ? <><span className="sr-only">{here.name || t.map.pinned}. </span>{here.accuracy !== undefined && !here.problem ? t.map.exact(here.accuracy) : env.demo ? t.demo.place : t.map.dragHint}</> : here.rough ? '' : t.map.notSet}
      </p>
      {!here.set && here.rough && !locating && (
        <div role="alert" className="mt-2 rounded-xl border-2 border-ink p-4">
          {here.rough > USELESS ? <><p className="mb-2 font-semibold">{t.map.useless(here.rough)}</p><p className="text-soft">{t.map.improve}</p></>
            : <><p className="mb-3">{t.map.rough(here.rough)}</p><Button tone="plain" onClick={() => choose(here)}>{t.map.here}</Button></>}
        </div>
      )}
      {here.problem && <div className="mt-3"><Problem message={`${here.problem} ${t.map.outside}`} /></div>}
      {locateProblem && !here.set && !here.rough && <div className="mt-3"><Problem message={locateProblem} /></div>}
    </div>
  )

  return (
    <div className="map-page">
      <MapView className="absolute inset-0 lg:relative lg:flex-1" pin={!here.set && (here.rough ?? 0) > USELESS ? CITY : here} radius={here.set || (here.rough ?? 0) > USELESS ? undefined : here.rough} onPin={choose} destination={destination} covered={covered}
        stops={stops} selected={chosen?.id} onSelect={setPicked} route={chosen?.route} />
      <Sheet onCover={setCovered} wide>
        {/* Written into the page itself, so the numbers show even if our own services are down. */}
        <section aria-labelledby="danger" className="mb-6 rounded-xl bg-black p-4 text-white lg:flex lg:items-center lg:justify-between lg:gap-6 dark:bg-fill">
          <div className={need ? 'sr-only' : 'mb-3 lg:mb-0'}>
            <h2 id="danger" className="text-lg font-semibold">{t.home.danger}</h2>
            <p className="text-base leading-snug text-[#c4c4c4]">{t.home.dangerNote}</p>
          </div>
          <div className={`grid shrink-0 grid-cols-2 gap-3 ${need ? 'lg:w-full' : ''}`}>
            {[['112', t.home.call112], ['108', t.home.call108]].map(([n, what]) => (
              <a key={n} href={`tel:${n}`} className="flex min-h-14 flex-wrap items-center justify-center gap-x-2 rounded-lg bg-call px-4 py-1 text-center leading-tight text-white transition-opacity hover:opacity-90">
                <span className="text-2xl leading-none font-bold">{n}</span>
                <span className="font-medium">{what}</span>
              </a>
            ))}
          </div>
        </section>
        {customer && running && (
          <section aria-label={t.home.running} className="mb-5 rounded-xl bg-cap p-4 text-on-cap">
            <p className="mb-3 text-lg font-bold">{t.home.running}: {running.need}</p>
            <Link href={`/trip/${running.id}`} className="inline-flex min-h-12 w-full items-center justify-center rounded-lg bg-on-cap px-5 text-lg font-semibold text-cap transition-opacity hover:opacity-85">{t.home.openRunning}</Link>
          </section>
        )}
        {!need && (
          <>
            <h1 className="mb-5 text-4xl font-bold tracking-tight lg:mt-10 lg:text-5xl">{t.home.heading}</h1>
            {where}
            <h2 className="mb-4 text-2xl font-bold tracking-tight">{t.home.title}</h2>
            {problem && <Problem message={problem} onRetry={load} />}
            {!problem && services?.length === 0 && <p>{t.home.empty}</p>}
            {!problem && (
              <ul className="mb-10 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-busy={!services}>
                {services?.map((x) => (
                  <li key={x.id}>
                    <button type="button" className="flex h-full w-full flex-col rounded-xl bg-fill p-4 text-left transition duration-150 hover:bg-line active:scale-[.98]" onClick={() => { setPicked(''); setNeed(x.id) }}>
                      <Icon name={x.id} />
                      <strong className="mt-4 text-lg leading-tight font-semibold">{x.need}</strong>
                      <span className="mt-1 mb-3 text-base leading-snug text-soft">{x.description}</span>
                      <span className="mt-auto text-base">{t.home.from} <strong>{rupees(x.base_paise)}</strong></span>
                    </button>
                  </li>
                )) ?? Array.from({ length: 6 }, (_, i) => <li key={i} className="h-44 animate-pulse rounded-xl bg-fill" />)}
              </ul>
            )}
            {past.length > 0 && (
              <section aria-labelledby="activity" className="mb-6">
                <h2 id="activity" className="mb-4 text-2xl font-bold tracking-tight">{t.home.activity}</h2>
                <ul className="mb-4 grid gap-4">
                  {past.map((x) => (
                    <li key={x.id} className="flex items-center gap-4">
                      <span className="grid size-16 shrink-0 place-items-center rounded-xl bg-fill"><Icon name={x.service_id} /></span>
                      <span className="min-w-0 flex-1"><strong className="block font-semibold">{[x.service_name, amount(x)].filter(Boolean).join(': ')}</strong><span className="block text-base text-soft">{when(x.created_at)}</span><span className="text-base text-soft">{rupees(x.total_paise)}</span></span>
                      <Link href={`/trip/${x.id}`} aria-label={`${t.home.details}: ${x.service_name}, ${when(x.created_at)}`} className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-fill px-4 font-semibold transition-colors hover:bg-line">{t.home.details}</Link>
                    </li>
                  ))}
                </ul>
                <Link href="/account" className="flex min-h-12 items-center justify-center rounded-lg bg-fill font-semibold transition-colors hover:bg-line">{t.home.all}</Link>
              </section>
            )}
          </>
        )}
        {need && (
          <>
            <Button tone="plain" className="mb-5 rounded-full!" onClick={() => setNeed('')}>← {t.find.back}</Button>
            {problem && <Problem message={problem} onRetry={load} />}
            {services && !service && <p>{t.find.unknown}</p>}
            {service && (
              <div className="xl:grid xl:grid-cols-[19rem_1fr] xl:items-start xl:gap-8">
                <div className="mb-8 xl:rounded-xl xl:border xl:border-line xl:p-5">
                <h1 className="mb-4 text-3xl font-bold tracking-tight xl:text-2xl">{service.need}</h1>
                {item && (
                  <fieldset className="mb-6">
                    <legend className="sr-only">{t.find.what}</legend>
                    <div className="mb-3 grid grid-cols-2 gap-3">
                      {service.items.map((i) => (
                        <label key={i.id} className="flex min-h-12 cursor-pointer items-center justify-center rounded-lg border border-transparent bg-fill text-lg font-semibold has-checked:border-2 has-checked:border-ink has-checked:bg-panel has-checked:text-sign has-focus-visible:outline-3 has-focus-visible:outline-ink">
                          <input type="radio" name="item" className="sr-only" checked={i.id === item.id} onChange={() => setWish({ ...wish, item: i.id })} />{i.name}
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center justify-between rounded-lg border border-transparent bg-fill p-1">
                      <Button tone="plain" className="w-14 text-2xl" aria-label={t.find.less} disabled={quantity <= 1} onClick={() => setWish({ ...wish, quantity: quantity - 1 })}>−</Button>
                      <output className="text-xl font-bold">{t.find.litres(quantity)}</output>
                      <Button tone="plain" className="w-14 text-2xl" aria-label={t.find.more} disabled={quantity >= item.max_quantity} onClick={() => setWish({ ...wish, quantity: quantity + 1 })}>+</Button>
                    </div>
                  </fieldset>
                )}
                {towing && (
                  <section className="mb-6">
                    <h2 className="mb-2 text-xl font-bold">{t.find.towTo}</h2>
                    <PlaceSearch label={t.find.towSearch} near={here.set && !here.problem ? here : CITY} value={destination?.name} square onPick={(p) => setWish({ ...wish, destination: p })} />
                  </section>
                )}
                {here.set && !here.problem ? <>
                  <p className="text-lg">{t.find.to} <strong>{here.name || t.map.pinned}</strong></p>
                  <details><summary className="min-h-12 py-2 font-semibold underline underline-offset-4">{t.find.change}</summary><div className="pt-2">{where}</div></details>
                </> : where}
                </div>
                <div>
                {key && <Providers list={current?.list} error={current?.error} chosen={chosen} onChoose={setPicked} item={item} quantity={quantity}
                  onRetry={refresh} />}
                {key && chosen && !running && <div className="mt-6"><Request cards={cards} service={service} at={here} provider={chosen} item={item?.id} quantity={quantity} destination={destination} onStale={refresh} /></div>}
                </div>
              </div>
            )}
          </>
        )}
      </Sheet>
    </div>
  )
}
