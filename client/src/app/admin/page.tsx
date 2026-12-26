'use client'
import { useState } from 'react'
import { Tabs, useList } from '@/components/lists'
import { Gate } from '@/components/session'
import { Field, Loading, Problem } from '@/components/ui'
import { api, type ProviderStatus, type Role } from '@/lib/api'
import { useParam } from '@/lib/browser-state'
import { t } from '@/lib/i18n'
import { useLive } from '@/lib/live'
import { Actions } from './actions'
import { Figures } from './figures'
import { LiveView, type Operations } from './live'
import { Payments } from './payments'
import { Papers, Rate } from './provider-tools'
import { Reports } from './reports'
import { Services } from './services'
import { Settings } from './settings'
import { Trips } from './trips'

type Row = { id: string; name: string; kind: string; phone: string | null; address: string; status: ProviderStatus; status_reason: string | null; is_demo: boolean
  lat: number; lng: number; owner_email: string | null; owner_name: string | null; services: string[]
  documents: number; documents_waiting: number; online: boolean; commission_bps: number | null; rating: number | null; rating_count: number; offers_received: number; offers_accepted: number }
type Person = { id: string; email: string; full_name: string; phone: string | null; role: Role; suspended_at: string | null; suspended_reason: string | null }

type Tab = keyof typeof t.ops.tabs
export default function Page() {
  const [chosen, setTab] = useParam('tab')
  const tab = chosen in t.ops.tabs ? chosen as Tab : 'live'
  return <Gate roles={['admin']}>{(me) => <Desk tab={tab} setTab={setTab} self={me.id} />}</Gate>
}
function Desk({ tab, setTab, self }: { tab: Tab; setTab: (t: string) => void; self: string }) {
  const { data, error, load } = useLive<Operations>('/v1/admin/operations', tab === 'live' ? 5000 : 30000)
  return (
    <div className="pt-4">
      <h1 className="mb-4 text-4xl font-bold tracking-tight">{t.admin.title}</h1>
      <Tabs value={tab} onChange={setTab} options={t.ops.tabs} counts={{ providers: data?.waiting.providers, reports: data?.waiting.reports }} />
      {tab === 'live' ? <LiveView data={data} error={error} load={load} /> : tab === 'trips' ? <Trips /> : tab === 'reports' ? <Reports onDone={load} /> : tab === 'providers' ? <Providers onDone={load} />
        : tab === 'people' ? <People self={self} /> : tab === 'payments' ? <Payments /> : tab === 'figures' ? <Figures /> : tab === 'services' ? <Services /> : <Settings />}
    </div>
  )
}

function Providers({ onDone }: { onDone: () => void }) {
  const [status, setStatus] = useState<ProviderStatus>('pending')
  const { rows, error, reload } = useList<Row>(`/v1/admin/providers?status=${status}`, 'providers')
  return <>
    <Tabs value={status} onChange={setStatus} options={t.admin.tabs} />
    {error ? <Problem message={error.message} onRetry={reload} /> : !rows ? <Loading /> : !rows.length ? <p className="py-6 text-lg text-soft">{t.admin.none}</p> : (
      <ul>{rows.map((p) => (
        <li key={p.id} className="grid gap-3 border-b border-line py-4 md:grid-cols-[1fr_auto]">
          <div>
            <h2 className="text-xl font-bold">{p.name}{p.is_demo && <span className="ml-2 rounded bg-cap px-2 text-base font-semibold text-on-cap">{t.admin.demo}</span>}</h2>
            <p>{t.provider.kinds[p.kind as keyof typeof t.provider.kinds]}: {p.services.join(', ')}</p>
            <p>{p.address}. <a className="font-medium underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=17/${p.lat}/${p.lng}`}>{t.admin.map}</a></p>
            {p.owner_email && <p className="text-soft">{[p.owner_name, p.owner_email, p.phone].filter(Boolean).join(', ')}</p>}
            {p.status === 'approved' && <p>{[p.online && t.ops.onlineNow, p.rating ? t.find.rated(p.rating, p.rating_count) : t.find.unrated, t.ops.accepts(p.offers_accepted, p.offers_received)].filter(Boolean).join(', ')}</p>}
            {!p.is_demo && <Papers id={p.id} name={p.name} count={p.documents} waiting={p.documents_waiting} />}
            {p.status === 'approved' && <Rate id={p.id} name={p.name} bps={p.commission_bps} onDone={reload} />}
            {p.status_reason && <p className="mt-1 font-medium">{p.status_reason}</p>}
          </div>
          <Actions label={t.admin.reason} subject={p.name} onDone={() => { reload(); onDone() }}
            plain={p.status === 'pending' ? { text: t.admin.approve, go: () => api('POST', `/v1/admin/providers/${p.id}/review`, { decision: 'approve' }) }
              : p.status === 'suspended' ? { text: t.admin.reinstate, go: () => api('POST', `/v1/admin/providers/${p.id}/review`, { decision: 'reinstate' }) } : undefined}
            reasoned={p.status === 'pending' ? { text: t.admin.reject, go: (reason) => api('POST', `/v1/admin/providers/${p.id}/review`, { decision: 'reject', reason }) }
              : p.status === 'approved' ? { text: t.admin.suspend, go: (reason) => api('POST', `/v1/admin/providers/${p.id}/review`, { decision: 'suspend', reason }) } : undefined} />
        </li>
      ))}</ul>
    )}
  </>
}

function People({ self }: { self: string }) {
  const [q, setQ] = useState('')
  const { rows, error, reload } = useList<Person>(`/v1/admin/users?q=${encodeURIComponent(q)}`, 'users')
  return <>
    <form className="mb-4 max-w-md" role="search" onSubmit={(e) => { e.preventDefault(); setQ(String(new FormData(e.currentTarget).get('q'))) }}><Field label={t.admin.search} name="q" type="search" enterKeyHint="search" /></form>
    {error ? <Problem message={error.message} onRetry={reload} /> : !rows ? <Loading /> : !rows.length ? <p className="py-6 text-lg text-soft">{t.admin.none}</p> : (
      <ul>{rows.map((u) => (
        <li key={u.id} className="grid gap-3 border-b border-line py-4 md:grid-cols-[1fr_auto]">
          <div className="min-w-0">
            <h2 className="text-xl font-bold">{u.full_name || u.email}</h2>
            <p className="wrap-anywhere">{t.admin.roles[u.role]}, {u.email}</p>
            {u.suspended_at && <p className="font-medium text-danger">{t.admin.tabs.suspended}: {u.suspended_reason}</p>}
          </div>
          {u.id !== self && <Actions label={t.admin.userReason} subject={u.full_name || u.email} onDone={reload}
            plain={u.suspended_at ? { text: t.admin.reinstate, go: () => api('POST', `/v1/admin/users/${u.id}/suspension`, { suspended: false }) } : undefined}
            confirmed={!u.suspended_at && (u.role === 'customer' || u.role === 'admin')
              ? { text: u.role === 'admin' ? t.admin.removeAdmin : t.admin.makeAdmin, go: () => api('POST', `/v1/admin/users/${u.id}/admin`, { admin: u.role !== 'admin' }) } : undefined}
            reasoned={u.suspended_at ? undefined : { text: t.admin.suspend, go: (reason) => api('POST', `/v1/admin/users/${u.id}/suspension`, { suspended: true, reason }) }} />}
        </li>
      ))}</ul>
    )}
  </>
}
