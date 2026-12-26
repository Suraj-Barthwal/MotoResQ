'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { PhotoButton } from '@/components/photo'
import { useSession } from '@/components/session'
import { Button, buttonClass, Problem, Select } from '@/components/ui'
import { api, ApiError, newKey, rupees, type Service, type Vehicle } from '@/lib/api'
import type { Nearby, Place, Point } from '@/lib/geo'
import { useStored } from '@/lib/browser-state'
import { env } from '@/lib/env'
import { t } from '@/lib/i18n'
import type { Method, Trip } from '@/lib/trip'

type Props = { service: Service; at: Point; provider: Nearby; item?: string; quantity: number; destination?: Place; cards: boolean; onStale: () => void }

/** The last step: what the helper should know, then one button. */
export function Request({ service, at, provider, item, quantity, destination, cards, onStale }: Props) {
  const s = useSession()
  const router = useRouter()
  const customer = s.status === 'ready' && s.me.role === 'customer'
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [vehicle, setVehicle] = useState('')
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState('')
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const [chosen, setMethod] = useStored<Method>('pay', 'card')
  const method = cards ? chosen : 'cash'
  // The same request keeps its key, so a tap repeated after a lost reply never books twice.
  const sent = useRef({ body: '', key: '' })
  useEffect(() => {
    if (customer) api<{ vehicles: Vehicle[] }>('GET', '/v1/me/vehicles').then((r) => setVehicles(r.vehicles), () => {})
  }, [customer])

  if (s.status === 'loading') return null
  if (s.status !== 'ready') return (
    <div className="rounded-xl border border-line bg-panel p-4">
      <p className="mb-3 text-lg">{env.demo ? t.demo.signIn : t.request.signInFirst}</p>
      <Link href={`/sign-in?next=${encodeURIComponent(`/?need=${service.id}`)}`} className={`${buttonClass()} w-full`}>{env.demo ? t.demo.start : t.home.signIn}</Link>
    </div>
  )
  if (!customer) return <p className="rounded-xl border border-line bg-panel p-4 text-lg">{t.request.customersOnly}</p>

  const send = async () => {
    const body = {
      service_id: service.id, lat: at.lat, lng: at.lng, provider_id: provider.id, payment_method: method, expected_total_paise: provider.quote.total_paise,
      ...(item ? { item_id: item, quantity } : {}), ...(note.trim() ? { note } : {}), ...(photo ? { photo_path: photo } : {}), ...(vehicle ? { vehicle_id: vehicle } : {}),
      ...(destination ? { dest_lat: destination.lat, dest_lng: destination.lng, destination_name: destination.name } : {}),
    }
    const text = JSON.stringify(body)
    if (sent.current.body !== text) sent.current = { body: text, key: newKey() }
    setBusy(true); setError(undefined)
    try {
      const trip = await api<Trip>('POST', '/v1/trips', body, true, { 'Idempotency-Key': sent.current.key })
      router.push(`/trip/${trip.id}`)
    } catch (e) {
      const x = e as ApiError
      setError(x)
      setBusy(false)
      if (x.status) sent.current = { body: '', key: '' } // the server answered, so nothing is in doubt
      if (['price_changed', 'provider_unavailable', 'nobody_available'].includes(x.code)) onStale()
    }
  }
  return (
    <section aria-labelledby="ask" className="grid gap-4">
      <h2 id="ask" className="text-xl font-bold">{t.request.title}</h2>
      {vehicles.length > 0 && <Select label={t.request.vehicle} value={vehicle} onChange={(e) => setVehicle(e.target.value)} options={{ '': t.request.noVehicle, ...Object.fromEntries(vehicles.map((v) => [v.id, [v.label, v.plate].filter(Boolean).join(', ')])) }} />}
      {!env.demo && <><div>
        <label htmlFor="note" className="mb-1 block font-medium">{t.request.note} ({t.account.optional})</label>
        <textarea id="note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.request.noteHint} className="w-full rounded-lg border border-transparent bg-fill px-3 py-2 text-lg text-ink placeholder:text-soft" />
      </div>
      <PhotoButton label={photo ? t.photo.again : t.photo.add} onPath={setPhoto} />
      <p role="status" className="font-semibold text-sign empty:hidden">{photo && t.photo.added}</p></>}
      {cards ? (
        <fieldset>
          <legend className="mb-2 text-xl font-bold">{t.pay.how}</legend>
          <div className="grid gap-2">
            {(['card', 'online', 'cash'] as const).map((m) => (
              <label key={m} className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-transparent bg-fill px-4 py-2 has-checked:border-2 has-checked:border-ink has-checked:bg-panel has-focus-visible:outline-3 has-focus-visible:outline-ink">
                <input type="radio" name="pay" value={m} checked={method === m} onChange={() => setMethod(m)} className="size-5 shrink-0 accent-sign" />
                <span><strong className="block text-lg">{t.pay.ways[m]}</strong><span className="text-base text-soft">{t.pay.wayHints[m]}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : <p className="text-lg">{t.request.pay}</p>}
      {error && <Problem message={error.message} />}
      {error?.fields.trip_id && <Link href={`/trip/${error.fields.trip_id}`} className={`${buttonClass('plain')} w-full`}>{t.pay.openUnpaid}</Link>}
      <Button className="min-h-16 w-full text-xl" busy={busy} onClick={send}>{busy ? `${t.request.sending}…` : t.request.send(rupees(provider.quote.total_paise))}</Button>
      <p className="text-base text-soft">{t.request.promise} {method === 'cash' ? t.request.freeCash : t.request.freeCard}</p>
    </section>
  )
}
