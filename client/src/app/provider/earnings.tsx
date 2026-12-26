'use client'
import { useCallback, useEffect, useState } from 'react'
import { Button, Loading, Panel, Problem } from '@/components/ui'
import { api, rupees, type ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'
import { when } from '@/lib/trip'

type Account = { available: boolean; started: boolean; submitted: boolean; ready: boolean }
type Earnings = {
  to_bank_paise: number; held_paise: number; settled_paise: number; cash_paise: number; cash_commission_paise: number
  payments: { code: string; purpose: 'trip' | 'tip'; cash: boolean; captured_paise: number; refunded_paise: number; commission_paise: number; provider_paise: number; created_at: string }[]
  payouts: { amount_paise: number; status: keyof typeof t.earnings.payout; arrival_date: string | null }[]
}

export function EarningsPanel() {
  const [a, setA] = useState<Account>()
  const [e, setE] = useState<Earnings>()
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => Promise.all([
    api<Account>('GET', '/v1/provider/payout-account').then(setA), api<Earnings>('GET', '/v1/provider/earnings').then(setE),
  ]).then(() => setError(undefined), setError), [])
  useEffect(() => { load() }, [load])
  const open = async () => {
    setBusy(true); setError(undefined)
    try { location.assign((await api<{ url: string }>('POST', '/v1/provider/payout-account', {})).url) } catch (x) { setError(x as ApiError); setBusy(false) }
  }
  const sums: [string, number][] = e ? ([[t.earnings.bank, e.to_bank_paise], [t.earnings.held, e.held_paise], [t.earnings.cash, e.cash_paise], [t.earnings.owe, e.cash_commission_paise]] as [string, number][]) : []
  return (
    <Panel title={t.earnings.title}>
      {error && <div className="mb-4"><Problem message={error.message} onRetry={load} /></div>}
      {a?.available && (
        <div className={`mb-5 rounded-lg p-4 ${a.ready ? 'bg-fill' : 'bg-cap text-on-cap'}`}>
          <p className="mb-3 text-lg font-semibold">{a.ready ? t.earnings.ready : a.submitted ? t.earnings.checking : t.earnings.setUpWhy}</p>
          <Button tone={a.ready ? 'plain' : 'main'} busy={busy} onClick={open}>{a.submitted ? t.earnings.dashboard : a.started ? t.earnings.goOn : t.earnings.setUp}</Button>
        </div>
      )}
      {!e && !error && <Loading />}
      {e && <>
        <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-lg">{sums.map(([k, v]) => <div key={k} className="contents"><dt>{k}</dt><dd className="text-right font-bold tabular-nums">{rupees(v)}</dd></div>)}</dl>
        <h3 className="mt-5 mb-1 text-xl font-bold">{t.earnings.latest}</h3>
        {!e.payments.length && <p className="text-soft">{t.earnings.none}</p>}
        <ul>{e.payments.slice(0, 8).map((p, i) => (
          <li key={i} className="flex justify-between gap-3 border-b border-line py-2">
            <span><strong className="tracking-wider">{p.code}</strong>{p.purpose === 'tip' && `, ${t.receipt.tip}`}<span className="block text-base text-soft">{when(p.created_at)}, {p.cash ? t.pay.cash : t.pay.card}</span></span>
            <span className="text-right"><strong className="tabular-nums">{rupees(p.provider_paise)}</strong><span className="block text-base text-soft">{p.refunded_paise ? t.earnings.refunded(rupees(p.refunded_paise)) : p.commission_paise ? t.earnings.fee(rupees(p.commission_paise)) : ''}</span></span>
          </li>
        ))}</ul>
        {e.payouts.length > 0 && <>
          <h3 className="mt-5 mb-1 text-xl font-bold">{t.earnings.payouts}</h3>
          <ul>{e.payouts.slice(0, 5).map((p, i) => <li key={i} className="flex justify-between border-b border-line py-2"><span>{t.earnings.payout[p.status]}{p.arrival_date && `, ${new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(new Date(p.arrival_date))}`}</span><strong className="tabular-nums">{rupees(p.amount_paise)}</strong></li>)}</ul>
        </>}
      </>}
    </Panel>
  )
}
