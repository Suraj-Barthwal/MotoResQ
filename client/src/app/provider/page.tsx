'use client'
import { Gate, useSession } from '@/components/session'
import { Application } from './application'
import { Documents } from './documents'
import { Dashboard } from './dashboard'
import { t } from '@/lib/i18n'

export default function Page() {
  const { reload } = useSession()
  return <Gate roles={['customer', 'provider']}>{(me) => {
    if (!me.provider) return <Application onDone={reload} />
    if (me.provider.status === 'approved') return <Dashboard />
    const p = me.provider
    return (
      <div className="pt-4">
        <h1 className="mb-2 text-4xl font-bold tracking-tight">{{ pending: t.provider.pending, rejected: t.provider.rejected, suspended: t.provider.suspended, approved: '' }[p.status]}</h1>
        <p className="mb-6 text-xl">{p.status === 'pending' ? t.provider.pendingBody : p.status_reason}</p>
        {p.status !== 'suspended' && <><div className="max-w-xl"><Documents /></div><Application existing onDone={reload} /></>}
      </div>
    )
  }}</Gate>
}
