'use client'
import { useRef, useState } from 'react'
import { Button, Field, Loading, Problem } from '@/components/ui'
import { api, newKey, rupees, type ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'
import { when } from '@/lib/trip'
import { Tabs, useList } from '@/components/lists'

type Payment = {
  id: string; code: string; purpose: 'trip' | 'tip'; gateway: string; status: keyof typeof t.money.status; method: string | null; amount_paise: number; captured_paise: number; refunded_paise: number
  commission_paise: number; provider_paise: number; split: boolean; dispute_status: string | null; failure_message: string | null; todo: string | null; tries: number; settled_at: string | null; settle_reference: string | null
  created_at: string; provider_name: string | null; customer_email: string; refunds: { id: string; amount_paise: number; status: keyof typeof t.money.refund; reason: string; error: string | null; created_at: string }[]
}

export function Payments() {
  const [show, setShow] = useState<'attention' | 'owed' | 'cash' | 'all'>('attention')
  const [q, setQ] = useState('')
  if (show === 'cash') return <><Tabs value={show} onChange={setShow} options={t.money.tabs} /><CashCommission /></>
  return <><Tabs value={show} onChange={setShow} options={t.money.tabs} /><List show={show} q={q} setQ={setQ} /></>
}

function List({ show, q, setQ }: { show: 'attention' | 'owed' | 'all'; q: string; setQ: (q: string) => void }) {
  const { rows, error, reload } = useList<Payment>(`/v1/admin/payments?${new URLSearchParams({ show, q })}`, 'payments')
  return <>
    <form className="mb-4 max-w-md" role="search" onSubmit={(e) => { e.preventDefault(); setQ(String(new FormData(e.currentTarget).get('q')).trim()) }}><Field label={t.money.search} name="q" type="search" enterKeyHint="search" autoCapitalize="characters" /></form>
    {error ? <Problem message={error.message} onRetry={reload} /> : !rows ? <Loading /> : !rows.length ? <p className="py-6 text-lg text-soft">{t.money.none[show]}</p> : (
      <ul>{rows.map((p) => <Row key={p.id} p={p} owed={show === 'owed'} onDone={reload} />)}</ul>
    )}
  </>
}

function Row({ p, owed, onDone }: { p: Payment; owed: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError>()
  const key = useRef('') // kept until an answer arrives, so a repeated tap cannot refund twice
  const cash = p.gateway === 'cash', left = p.captured_paise - p.refunded_paise
  const act = async (go: () => Promise<unknown>) => {
    setBusy(true); setError(undefined)
    try { await go(); key.current = ''; setOpen(false); onDone() } catch (e) { setError(e as ApiError); if ((e as ApiError).status) key.current = '' }
    setBusy(false)
  }
  return (
    <li className="grid gap-3 border-b border-line py-4 md:grid-cols-[1fr_auto]">
      <div className="min-w-0">
        <h2 className="text-xl font-bold"><span className="tracking-wider">{p.code}</span>, {rupees(p.captured_paise || p.amount_paise)}{p.purpose === 'tip' && ` ${t.receipt.tip.toLowerCase()}`}</h2>
        <p className="font-medium">{t.money.status[p.status]}{p.dispute_status && `: ${p.dispute_status.replaceAll('_', ' ')}`}. {cash ? t.pay.cash : p.method ?? ''} <span className="font-normal text-soft">{when(p.created_at)}</span></p>
        <p className="wrap-anywhere text-soft">{p.customer_email}{p.provider_name && `, ${p.provider_name}`}</p>
        {p.captured_paise > 0 && <p>{t.money.split(rupees(p.provider_paise), rupees(p.commission_paise))} {!cash && !p.split && (p.settled_at ? t.money.settled(p.settle_reference ?? '') : t.money.held)}</p>}
        {p.failure_message && <p className="font-medium text-danger">{p.failure_message}</p>}
        {p.todo && p.tries > 0 && <p className="font-medium text-danger">{t.money.retrying(p.tries)}</p>}
        <ul>{p.refunds.map((r) => <li key={r.id} className={r.status === 'failed' ? 'font-medium text-danger' : ''}>{t.money.refund[r.status]} {rupees(r.amount_paise)}: {r.reason}{r.error && ` (${r.error})`}</li>)}</ul>
      </div>
      <div className="grid content-start gap-3 md:w-80">
        {open ? (
          <form className="grid gap-3" onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            act(() => owed ? api('POST', `/v1/admin/payments/${p.id}/settlement`, { reference: f.get('reference') })
              : api('POST', `/v1/admin/payments/${p.id}/refunds`, { amount_paise: Math.round(Number(f.get('rupees')) * 100), reason: f.get('reason') }, true, { 'Idempotency-Key': key.current ||= newKey() }))
          }}>
            {owed ? <Field label={t.money.reference} hint={t.money.referenceHint} name="reference" required minLength={3} maxLength={200} autoFocus error={error?.fields.reference} /> : <>
              <Field label={t.money.amount} name="rupees" type="number" inputMode="decimal" step="0.01" min="0.01" max={left / 100} defaultValue={left / 100} required autoFocus error={error?.fields.amount_paise} />
              <Field label={t.admin.userReason} name="reason" required minLength={3} maxLength={300} error={error?.fields.reason} />
            </>}
            <div className="flex gap-3"><Button type="submit" tone={owed ? 'main' : 'danger'} busy={busy}>{owed ? t.money.markPaid : t.money.doRefund}</Button><Button tone="plain" onClick={() => setOpen(false)}>{t.cancel}</Button></div>
          </form>
        ) : (owed || (!cash && left > 0 && p.status !== 'disputed')) && <Button tone="plain" className="md:justify-self-end" aria-label={`${owed ? t.money.markPaid : t.money.doRefund} ${p.code}`} onClick={() => setOpen(true)}>{owed ? t.money.markPaid : t.money.doRefund}</Button>}
        {error && <Problem message={error.message} />}
      </div>
    </li>
  )
}

type Owed = { id: string; name: string; phone: string | null; jobs: number; owed_paise: number; since: string }
function CashCommission() {
  const { rows, error, reload } = useList<Owed>('/v1/admin/commission', 'owed')
  if (!rows) return error ? <Problem message={error.message} onRetry={reload} /> : <Loading />
  return <>
    <p className="mb-2 text-soft">{t.money.cashWhy}</p>
    {!rows.length && <p className="py-6 text-lg text-soft">{t.money.noCash}</p>}
    <ul>{rows.map((o) => <OwedRow key={o.id} o={o} onDone={reload} />)}</ul>
  </>
}
function OwedRow({ o, onDone }: { o: Owed; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError>()
  return (
    <li className="grid gap-3 border-b border-line py-4 md:grid-cols-[1fr_auto]">
      <div><h2 className="text-xl font-bold">{o.name}, {rupees(o.owed_paise)}</h2><p className="text-soft">{[t.money.cashOwed(o.jobs, when(o.since)), o.phone].filter(Boolean).join(', ')}</p></div>
      <div className="grid content-start gap-3 md:w-80">
        {open ? (
          <form className="grid gap-3" onSubmit={async (e) => {
            e.preventDefault()
            const reference = new FormData(e.currentTarget).get('reference')
            setBusy(true); setError(undefined)
            try { await api('POST', `/v1/admin/providers/${o.id}/commission-payment`, { amount_paise: o.owed_paise, reference }); onDone() } catch (x) { setError(x as ApiError); if ((x as ApiError).code === 'amount_changed') onDone() }
            setBusy(false)
          }}>
            <Field label={t.money.reference} hint={t.money.referenceHint} name="reference" required minLength={3} maxLength={200} autoFocus error={error?.fields.reference} />
            <div className="flex gap-3"><Button type="submit" busy={busy}>{t.money.received}</Button><Button tone="plain" onClick={() => setOpen(false)}>{t.cancel}</Button></div>
          </form>
        ) : <Button tone="plain" className="md:justify-self-end" aria-label={`${t.money.received}: ${o.name}`} onClick={() => setOpen(true)}>{t.money.received}</Button>}
        {error && <Problem message={error.message} />}
      </div>
    </li>
  )
}
