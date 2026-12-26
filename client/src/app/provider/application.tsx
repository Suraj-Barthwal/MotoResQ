'use client'
import { useCallback, useEffect, useState } from 'react'
import { LocationPicker } from '@/components/map/location-picker'
import { Button, Field, Loading, Problem, Select } from '@/components/ui'
import { api, ApiError, type Provider, type Service } from '@/lib/api'
import type { Point } from '@/lib/geo'
import { t } from '@/lib/i18n'

export function Application({ existing = false, onDone }: { existing?: boolean; onDone: () => Promise<void> }) {
  const [services, setServices] = useState<Service[]>()
  const [current, setCurrent] = useState<Provider>()
  const [at, setAt] = useState<Point>()
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => Promise.all([
    api<{ services: Service[] }>('GET', '/v1/services', undefined, false),
    existing ? api<Provider>('GET', '/v1/provider') : undefined,
  ]).then(([catalogue, mine]) => {
    if (mine) { setCurrent(mine); setAt({ lat: mine.lat, lng: mine.lng }) }
    setServices(catalogue.services.filter((s) => s.category === 'roadside' || s.id === 'ambulance'))
    setError(undefined)
  }, setError), [existing])
  useEffect(() => { load() }, [load])

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!at) { setError(new ApiError(0, 'no_location', t.provider.locationMissing)); return }
    const f = new FormData(e.currentTarget)
    const text = (k: string) => String(f.get(k) ?? '')
    setBusy(true); setError(undefined)
    try {
      await api(existing ? 'PUT' : 'POST', existing ? '/v1/provider/application' : '/v1/provider', {
        kind: text('kind'), name: text('name'), phone: text('phone'), address: text('address'), services: f.getAll('services'),
        lat: at.lat, lng: at.lng, service_radius_m: Number(text('radius')),
      })
      await onDone()
    } catch (x) { setError(x as ApiError) }
    setBusy(false)
  }
  if (!services) return error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  const bad = error?.fields ?? {}
  return (
    <form onSubmit={submit} className="grid max-w-xl gap-5 pt-4">
      {!existing && <header><h1 className="mb-2 text-4xl font-bold tracking-tight">{t.provider.applyTitle}</h1><p className="text-xl text-soft">{t.provider.applyLead}</p></header>}
      <Field label={t.provider.name} name="name" required minLength={2} maxLength={100} defaultValue={current?.name} autoComplete="organization" error={bad.name} />
      <Select label={t.provider.kind} name="kind" options={t.provider.kinds} defaultValue={current?.kind} error={bad.kind} />
      <Field label={t.provider.phone} name="phone" type="tel" required defaultValue={current?.phone ?? ''} hint={t.account.phoneHint} error={bad.phone} />
      <Field label={t.provider.address} name="address" required maxLength={300} defaultValue={current?.address} autoComplete="street-address" error={bad.address} />
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-xl font-bold">{t.provider.location}</legend>
        <LocationPicker value={at} onChange={setAt} />
        {bad.location && <p role="alert" className="font-medium text-danger">{t.provider.location} {bad.location}</p>}
      </fieldset>
      <Select label={t.provider.radius} name="radius" options={{ 5000: '5 km', 10000: '10 km', 20000: '20 km' }} defaultValue={current?.service_radius_m ?? 10000} />
      <fieldset>
        <legend className="mb-1 text-xl font-bold">{t.provider.services}</legend>
        {services.map((s) => (
          <label key={s.id} className="flex min-h-12 items-center gap-3 border-b border-line text-lg">
            <input type="checkbox" name="services" value={s.id} defaultChecked={current?.services.includes(s.id)} className="size-6 accent-sign" />{s.name}
          </label>
        ))}
        {bad.services && <p role="alert" className="mt-1 font-medium text-danger">{t.provider.services} {bad.services}</p>}
      </fieldset>
      {error && <Problem message={error.message} />}
      <Button type="submit" busy={busy}>{existing ? t.provider.resubmit : t.provider.submit}</Button>
    </form>
  )
}
