'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Gate, useSession } from '@/components/session'
import { Button, buttonClass, Field, Loading, Panel, Problem, Select } from '@/components/ui'
import { api, ApiError, rupees, type Me, type Vehicle } from '@/lib/api'
import { env } from '@/lib/env'
import { t } from '@/lib/i18n'
import { amount, when, type Trip } from '@/lib/trip'

export default function Page() {
  return <Gate>{(me) => (
    <div className="grid gap-6 pt-4">
      <h1 className="text-4xl font-bold tracking-tight">{t.account.title}</h1>
      {!env.demo && <div className="grid items-start gap-6 lg:grid-cols-2"><Details me={me} /><Vehicles /></div>}
      {me.role === 'customer' && <Trips />}
      {me.role === 'customer' && !me.provider && !env.demo && (
        <p className="flex flex-wrap items-center gap-4 text-lg">{t.account.business} <Link href="/provider" className={buttonClass('plain')}>{t.account.apply}</Link></p>
      )}
    </div>
  )}</Gate>
}

function Details({ me }: { me: Me }) {
  const { reload } = useSession()
  const [error, setError] = useState<ApiError>()
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <Panel title={t.account.details}>
      <form className="grid gap-4" onChange={() => setSaved(false)} onSubmit={async (e) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        setBusy(true); setError(undefined)
        try {
          await api('PATCH', '/v1/me', { full_name: f.get('full_name'), phone: f.get('phone') || null })
          await reload()
          setSaved(true)
        } catch (x) { setError(x as ApiError) }
        setBusy(false)
      }}>
        <Field label={t.auth.name} name="full_name" defaultValue={me.full_name} autoComplete="name" error={error?.fields.full_name} />
        <Field label={t.auth.phone} name="phone" type="tel" autoComplete="tel" defaultValue={me.phone ?? ''} hint={t.account.phoneHint} error={error?.fields.phone} />
        {error && !Object.keys(error.fields).length && <Problem message={error.message} />}
        <div className="flex items-center gap-4"><Button type="submit" busy={busy}>{t.account.save}</Button><span role="status">{saved && t.account.saved}</span></div>
      </form>
    </Panel>
  )
}

function Trips() {
  const [list, setList] = useState<Trip[]>()
  const [cursor, setCursor] = useState<string | null>(null)
  const [error, setError] = useState<ApiError>()
  const load = useCallback((after?: string) => api<{ trips: Trip[]; next_cursor: string | null }>('GET', `/v1/trips${after ? `?cursor=${after}` : ''}`)
    .then((r) => { setList((old) => after ? [...(old ?? []), ...r.trips] : r.trips); setCursor(r.next_cursor); setError(undefined) }, setError), [])
  useEffect(() => { load() }, [load])
  return (
    <Panel title={t.trip.title}>
      {!list && !error && <Loading />}
      {error && <Problem message={error.message} onRetry={() => load()} />}
      {list?.length === 0 && <p className="text-soft">{t.trip.none}</p>}
      <ul>{list?.map((x) => (
        <li key={x.id} className="border-b border-line">
          <Link href={`/trip/${x.id}`} className="flex min-h-16 items-center justify-between gap-3 py-2 underline-offset-4 hover:underline">
            <span><strong className="block text-lg">{[x.service_name, amount(x)].filter(Boolean).join(': ')}</strong><span className="text-soft">{when(x.created_at)}. {x.events.at(-1)?.by === 'admin' ? t.trip.endedByUs : t.trip.step[x.status]}{x.payment?.state === 'due' && <strong className="text-danger">. {t.pay.dueTitle(rupees(x.payment.amount_paise))}</strong>}</span></span>
            <strong className="text-lg">{rupees(x.total_paise)}</strong>
          </Link>
        </li>
      ))}</ul>
      {cursor && <Button tone="plain" className="mt-4" onClick={() => load(cursor)}>{t.trip.more}</Button>}
    </Panel>
  )
}

function Vehicles() {
  const [list, setList] = useState<Vehicle[]>()
  const [error, setError] = useState<ApiError>()
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => api<{ vehicles: Vehicle[] }>('GET', '/v1/me/vehicles').then((r) => { setList(r.vehicles); setError(undefined) }, setError), [])
  useEffect(() => { load() }, [load])
  const act = async (go: () => Promise<unknown>) => {
    setBusy(true); setError(undefined)
    try { await go(); setAdding(false); await load() } catch (x) { setError(x as ApiError) }
    setBusy(false)
  }
  return (
    <Panel title={t.account.vehicles}>
      {!list && !error && <Loading />}
      {error && !Object.keys(error.fields).length && <div className="mb-4"><Problem message={error.message} onRetry={load} /></div>}
      {list?.length === 0 && !adding && <p className="mb-4 text-soft">{t.account.noVehicles}</p>}
      <ul>{list?.map((v) => (
        <li key={v.id} className="flex items-center justify-between gap-3 border-b border-line py-2">
          <span><strong className="block text-lg">{v.label}</strong>{[t.account.kinds[v.kind as keyof typeof t.account.kinds], v.plate, v.fuel && t.account.fuels[v.fuel as keyof typeof t.account.fuels]].filter(Boolean).join(', ')}</span>
          <Button tone="plain" busy={busy} aria-label={`${t.account.remove} ${v.label}`} onClick={() => act(() => api('DELETE', `/v1/me/vehicles/${v.id}`))}>{t.account.remove}</Button>
        </li>
      ))}</ul>
      {adding ? (
        <form className="mt-4 grid gap-4" onSubmit={(e) => {
          e.preventDefault()
          const f = Object.fromEntries(new FormData(e.currentTarget))
          act(() => api('POST', '/v1/me/vehicles', { ...f, plate: f.plate || null }))
        }}>
          <Field label={t.account.label} name="label" required maxLength={60} error={error?.fields.label} />
          <Field label={`${t.account.plate} (${t.account.optional})`} name="plate" autoCapitalize="characters" error={error?.fields.plate} />
          <div className="grid grid-cols-2 gap-4"><Select label={t.account.kind} name="kind" options={t.account.kinds} /><Select label={t.account.fuel} name="fuel" options={t.account.fuels} /></div>
          <div className="flex gap-3"><Button type="submit" busy={busy}>{t.account.addVehicle}</Button><Button tone="plain" onClick={() => setAdding(false)}>{t.cancel}</Button></div>
        </form>
      ) : list && <Button tone="plain" className="mt-4" onClick={() => setAdding(true)}>{t.account.addVehicle}</Button>}
    </Panel>
  )
}
