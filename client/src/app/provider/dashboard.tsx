'use client'
import { useCallback, useEffect, useState } from 'react'
import { Tabs } from '@/components/lists'
import { Button, Field, Loading, Panel, Problem, Select } from '@/components/ui'
import { api, ApiError, type Catalogue, type Driver, type Invite, type Provider } from '@/lib/api'
import { useParam } from '@/lib/browser-state'
import { t } from '@/lib/i18n'
import { EarningsPanel } from './earnings'
import { Business } from './business'
import { History } from './history'
import { Prices } from './prices'
import { Reviews } from './reviews'
import { WorkBoard } from './work'

type Tab = keyof typeof t.desk.tabs
export function Dashboard() {
  const [chosen, setTab] = useParam('tab')
  const tab = chosen in t.desk.tabs ? chosen as Tab : 'now'
  const [p, setP] = useState<Provider>()
  const [crew, setCrew] = useState<{ drivers: Driver[]; invites: Invite[] }>()
  const [list, setList] = useState<Catalogue>()
  const [link, setLink] = useState<{ link: string; email: string }>()
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => Promise.all([api<Provider>('GET', '/v1/provider'), api<{ drivers: Driver[]; invites: Invite[] }>('GET', '/v1/provider/drivers'), api<Catalogue>('GET', '/v1/provider/catalogue')])
    .then(([a, b, c]) => { setP(a); setCrew(b); setList(c); setError(undefined) }, setError), [])
  useEffect(() => { load() }, [load])
  const act = async (go: () => Promise<unknown>) => {
    setBusy(true); setError(undefined)
    try { await go(); await load() } catch (e) { setError(e as ApiError) }
    setBusy(false)
  }
  if (!p || !crew || !list) return error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  const vehicle = (k: string) => t.provider.vehicles[k as keyof typeof t.provider.vehicles]
  return (
    <div className="grid gap-6 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><h1 className="text-4xl font-bold tracking-tight">{p.name}</h1><p className="text-lg text-soft">{p.address}</p></div>
        <div className="flex items-center gap-4">
          <span role="status" className="text-lg font-semibold">{p.online ? t.provider.online : t.provider.offline}</span>
          <Button tone={p.online ? 'plain' : 'main'} busy={busy} onClick={() => act(() => api('PUT', '/v1/provider/online', { online: !p.online }))}>{p.online ? t.provider.goOffline : t.provider.goOnline}</Button>
        </div>
      </div>
      {error && !Object.keys(error.fields).length && <Problem message={error.message} />}
      {p.online && !p.open_now && <p className="rounded-lg bg-cap p-4 text-lg font-medium text-on-cap">{t.desk.closedNow}</p>}
      <Tabs value={tab} onChange={(k) => setTab(k === 'now' ? '' : k)} options={t.desk.tabs} />
      <WorkBoard brief={tab !== 'now'} topic={`provider:${p.id}`} shop={p} online={p.online} auto={p.auto_assign} noStock={list.items.length > 0 && list.items.every((i) => i.stock <= 0)} onAuto={(on) => act(() => api('PUT', '/v1/provider/assignment', { auto_assign: on }))} />
      {tab === 'history' && <History />}
      {tab === 'earnings' && <EarningsPanel />}
      {tab === 'reviews' && <Reviews />}
      {tab === 'prices' && (list.services.length + list.items.length ? <Prices list={list} onSaved={setList} /> : <p className="text-lg text-soft">{t.desk.noPrices}</p>)}
      {tab === 'business' && <Business p={p} onSaved={async (x) => { setP(x); setList(await api<Catalogue>('GET', '/v1/provider/catalogue')) }} />}
      {tab === 'drivers' && <div className="grid items-start gap-6 lg:grid-cols-2">
        <Panel title={t.provider.drivers}>
          {!crew.drivers.length && !crew.invites.length && <p className="text-soft">{t.provider.noDrivers}</p>}
          <ul>
            {crew.drivers.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 border-b border-line py-2">
                <span><strong className="block text-lg">{d.display_name}</strong>{vehicle(d.vehicle_kind)}, {d.plate}</span>
                <Button tone="danger" busy={busy} aria-label={`${t.provider.removeDriver}: ${d.display_name}`} onClick={() => act(() => api('DELETE', `/v1/provider/drivers/${d.id}`))}>{t.account.remove}</Button>
              </li>
            ))}
            {crew.invites.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3 border-b border-line py-2">
                <span className="min-w-0"><strong className="block truncate text-lg">{i.email}</strong>{t.provider.waiting}</span>
                <Button tone="plain" busy={busy} aria-label={`${t.provider.revoke}: ${i.email}`} onClick={() => act(() => api('DELETE', `/v1/provider/invites/${i.id}`))}>{t.cancel}</Button>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={t.provider.invite}>
          <form className="grid gap-4" onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            act(async () => {
              setLink(undefined); setCopied(false)
              setLink(await api('POST', '/v1/provider/invites', Object.fromEntries(new FormData(form))))
              form.reset()
            })
          }}>
            <Field label={t.provider.driverEmail} name="email" type="email" required error={error?.fields.email} />
            <Select label={t.provider.vehicle} name="vehicle_kind" options={t.provider.vehicles} />
            <Button type="submit" busy={busy}>{t.provider.makeInvite}</Button>
          </form>
          {link && (
            <div role="status" className="mt-5 border-t border-line pt-4">
              <p className="mb-2">{t.provider.inviteReady} <strong className="break-all">{link.email}</strong>.</p>
              <p className="mb-3 text-base break-all select-all">{link.link}</p>
              <Button tone="plain" onClick={() => navigator.clipboard.writeText(link.link).then(() => setCopied(true), () => setCopied(false))}>{copied ? t.provider.copied : t.provider.copy}</Button>
            </div>
          )}
        </Panel>
      </div>}
    </div>
  )
}
