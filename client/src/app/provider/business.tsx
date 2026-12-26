'use client'
import { useCallback, useEffect, useState } from 'react'
import { Button, Field, Loading, Panel, Problem, Select } from '@/components/ui'
import { api, ApiError, DAYS, type Hours, type Provider, type Service } from '@/lib/api'
import { t } from '@/lib/i18n'
import { Documents } from './documents'

/** What an approved business may change by itself. */
export function Business({ p, onSaved }: { p: Provider; onSaved: (p: Provider) => Promise<void> }) {
  const [services, setServices] = useState<Service[]>()
  const [always, setAlways] = useState(!Object.keys(p.opening_hours).length)
  const [shut, setShut] = useState<Record<string, boolean>>(() => Object.fromEntries(DAYS.map((d) => [d, !always && !p.opening_hours[d]?.length])))
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const load = useCallback(() => api<{ services: Service[] }>('GET', '/v1/services', undefined, false)
    .then((r) => { setServices(r.services.filter((s) => s.category === 'roadside' || s.id === 'ambulance')); setError(undefined) }, setError), [])
  useEffect(() => { load() }, [load])
  if (!services) return error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  const radii: Record<string, string> = { 5000: '5 km', 10000: '10 km', 20000: '20 km' }
  if (!radii[p.service_radius_m]) radii[p.service_radius_m] = `${p.service_radius_m / 1000} km`
  const bad = error?.fields ?? {}
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Panel title={t.desk.details2}>
        <p className="text-lg font-bold">{p.name}</p>
        <p>{p.address}</p>
        <p className="mt-1 mb-5 text-base text-soft">{t.desk.fixed} {t.desk.commission(`${p.commission_bps / 100}%`)}</p>
        <form className="grid gap-5" onChange={() => setSaved(false)} onSubmit={async (e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          const hours: Hours = always ? {} : Object.fromEntries(DAYS.map((d) => [d, shut[d] ? [] : [[String(f.get(`${d}.from`)), String(f.get(`${d}.to`))]]]))
          setBusy(true); setError(undefined)
          try {
            await onSaved(await api<Provider>('PUT', '/v1/provider/profile', { phone: f.get('phone'), service_radius_m: Number(f.get('radius')), services: f.getAll('services'), opening_hours: hours }))
            setSaved(true)
          } catch (x) { setError(x as ApiError) }
          setBusy(false)
        }}>
          <Field label={t.provider.phone} name="phone" type="tel" required defaultValue={p.phone ?? ''} hint={t.account.phoneHint} error={bad.phone} />
          <Select label={t.provider.radius} name="radius" options={radii} defaultValue={p.service_radius_m} />
          <fieldset>
            <legend className="mb-1 text-xl font-bold">{t.provider.services}</legend>
            {services.map((s) => (
              <label key={s.id} className="flex min-h-12 items-center gap-3 border-b border-line text-lg"><input type="checkbox" name="services" value={s.id} defaultChecked={p.services.includes(s.id)} className="size-6 accent-(--sign)" />{s.name}</label>
            ))}
            {bad.services && <p role="alert" className="mt-1 font-medium text-danger">{t.provider.services} {bad.services}</p>}
          </fieldset>
          <fieldset>
            <legend className="mb-1 text-xl font-bold">{t.desk.hours}</legend>
            {[true, false].map((x) => <label key={String(x)} className="flex min-h-12 items-center gap-3 text-lg"><input type="radio" name="always" checked={always === x} onChange={() => setAlways(x)} className="size-6 accent-(--sign)" />{x ? t.desk.always : t.desk.set}</label>)}
            {!always && <>
              {DAYS.map((d) => {
                const [from, to] = p.opening_hours[d]?.[0] ?? ['09:00', '21:00']
                const box = 'min-h-12 w-full min-w-0 rounded-lg border border-transparent bg-fill px-2 text-lg text-ink'
                return (
                  <div key={d} className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[8.5rem_1fr_1fr] border-b border-line py-2">
                    <label className={`flex min-h-12 items-center gap-3 text-lg sm:col-span-1 ${shut[d] ? '' : 'col-span-2'}`}><input type="checkbox" checked={!shut[d]} onChange={(e) => setShut({ ...shut, [d]: !e.target.checked })} className="size-6 accent-(--sign)" />{t.desk.days[d]}</label>
                    {shut[d] ? <span className="text-soft sm:col-span-2">{t.desk.closed}</span> : <>
                      <input type="time" name={`${d}.from`} required defaultValue={from} aria-label={t.desk.opens(t.desk.days[d])} className={box} />
                      <input type="time" name={`${d}.to`} required defaultValue={to} aria-label={t.desk.closes(t.desk.days[d])} className={box} />
                    </>}
                  </div>
                )
              })}
              <p className="mt-2 text-base text-soft">{t.desk.hoursHint}</p>
            </>}
            {bad.opening_hours && <p role="alert" className="mt-1 font-medium text-danger">{t.desk.hours} {bad.opening_hours}</p>}
          </fieldset>
          {error && <Problem message={error.message} />}
          <div className="flex items-center gap-4"><Button type="submit" busy={busy}>{t.account.save}</Button><span role="status">{saved && t.account.saved}</span></div>
        </form>
      </Panel>
      <Documents />
    </div>
  )
}
