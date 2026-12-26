'use client'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, rupees } from '@/lib/api'
import { t } from '@/lib/i18n'
import { appearance, loadStripe, type Elements, type Stripe } from '@/lib/stripe'
import type { Trip } from '@/lib/trip'
import { Button, buttonClass, Problem } from './ui'

type Session = { done: boolean; client_secret: string; saved_cards_secret: string; amount_paise: number; hold: boolean }

/** The payment company's own form, inside our page. Card details never reach our servers. */
export function PayForm({ trip, tip, problem, onDone }: { trip: string; tip?: number; problem?: string | null; onDone: (t: Trip) => void }) {
  const at = useRef<HTMLDivElement>(null)
  const tools = useRef<{ stripe: Stripe; elements: Elements }>(undefined)
  const finish = useRef(onDone)
  const [session, setSession] = useState<Session>()
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [broken, setBroken] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => { finish.current = onDone }, [onDone])
  const check = useCallback(async () => finish.current(await api<Trip>('POST', `/v1/trips/${trip}/payment/check`, {})), [trip])

  useEffect(() => {
    let live = true, remove = () => {}
    const open = async () => {
      const s = await api<Session>('POST', `/v1/trips/${trip}/${tip ? 'tip' : 'payment'}`, tip ? { amount_paise: tip } : {})
      if (!live) return
      if (s.done) return check()
      const stripe = await loadStripe()
      if (!live || !at.current) return
      const elements = stripe.elements({ clientSecret: s.client_secret, customerSessionClientSecret: s.saved_cards_secret, appearance: appearance() })
      const form = elements.create('payment', { layout: 'accordion' })
      remove = () => form.destroy()
      form.on('ready', () => live && setReady(true))
      form.on('loaderror', () => live && setBroken(t.pay.noForm))
      form.mount(at.current)
      tools.current = { stripe, elements }
      setSession(s)
    }
    open().catch((e: Error) => live && setBroken(e.message))
    return () => { live = false; remove() }
  }, [trip, tip, attempt, check])

  const confirm = async () => {
    if (!tools.current) return
    setBusy(true); setError('')
    try {
      const { error: refused } = await tools.current.stripe.confirmPayment({ elements: tools.current.elements, confirmParams: { return_url: location.href }, redirect: 'if_required' })
      if (refused) setError(refused.message ?? t.pay.failed)
      else await check()
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  if (broken) return <Problem message={broken} onRetry={() => { setBroken(''); setReady(false); setSession(undefined); setAttempt(attempt + 1) }} />
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); confirm() }}>
      <div ref={at} />
      {!ready && <p role="status" className="text-lg text-soft">{t.pay.opening}…</p>}
      {(error || problem) && <Problem message={error || problem || ''} />}
      {session && ready && <Button type="submit" className="min-h-16 w-full text-xl" busy={busy}>{busy ? `${t.pay.working}…` : (session.hold ? t.pay.hold : t.pay.now)(rupees(session.amount_paise))}</Button>}
    </form>
  )
}

/** Whatever the customer has to do about paying right now, or nothing. */
export function PayBox({ trip, onDone }: { trip: Trip; onDone: (t: Trip) => void }) {
  const p = trip.payment
  // A bank's page may send the customer back here with the answer in the address.
  const back = useRef(onDone)
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('payment_intent')) return
    history.replaceState(null, '', location.pathname)
    api<Trip>('POST', `/v1/trips/${trip.id}/payment/check`, {}).then((x) => back.current(x), () => {})
  }, [trip.id])
  if (p?.state !== 'needs_card' && p?.state !== 'due') return null
  const due = p.state === 'due'
  return (
    <section aria-labelledby="pay" className="mb-6 rounded-xl border-2 border-sign bg-panel p-4">
      <h2 id="pay" className="text-xl font-bold">{due ? t.pay.dueTitle(rupees(p.amount_paise)) : p.again ? t.pay.againTitle : t.pay.holdTitle}</h2>
      <p className="mt-1 mb-4 text-base text-soft">{due ? t.pay.dueBody : p.again ? t.pay.againBody : t.pay.holdBody}</p>
      {/* A new form when the payment is for someone else, or for another amount. */}
      <PayForm key={`${p.state} ${trip.provider?.id} ${p.amount_paise}`} trip={trip.id} problem={p.problem} onDone={onDone} />
    </section>
  )
}

export function Tip({ trip, onDone }: { trip: Trip; onDone: (t: Trip) => void }) {
  const [amount, setAmount] = useState<number>()
  if (trip.payment?.tip_paise) return <p role="status" className="mb-6 text-lg font-semibold text-sign">{t.pay.tipped(rupees(trip.payment.tip_paise), trip.driver?.name ?? '')}</p>
  if (!trip.payment?.tip_allowed || trip.payment.state === 'due') return null
  return (
    <section aria-labelledby="tip" className="mb-6 rounded-xl border border-line bg-panel p-4">
      <h2 id="tip" className="text-xl font-bold">{t.pay.tipTitle}</h2>
      <p className="mb-3 text-base text-soft">{t.pay.tipBody(trip.provider?.name ?? '')}</p>
      <div className="grid grid-cols-3 gap-3">{[2000, 5000, 10000].map((n) => <Button key={n} tone={amount === n ? 'main' : 'plain'} aria-pressed={amount === n} onClick={() => setAmount(amount === n ? undefined : n)}>{rupees(n)}</Button>)}</div>
      {amount && <div className="mt-4"><PayForm key={amount} trip={trip.id} tip={amount} onDone={onDone} /></div>}
    </section>
  )
}

/** One line on how this trip is paid, with the receipt once there is one. */
export function PayStatus({ trip }: { trip: Trip }) {
  const p = trip.payment
  if (!p) return null
  const text = p.state === 'paid' && trip.payment_method === 'cash' ? t.pay.state.paidCash : t.pay.state[p.state]({ amount: rupees(p.amount_paise), back: rupees(p.refunded_paise), method: p.method ?? t.pay.card })
  const paid = ['paid', 'refunded', 'partially_refunded', 'disputed'].includes(p.state)
  return <>
    {text && <p className="mt-3 text-lg">{text}</p>}
    {paid && <Link href={`/trip/${trip.id}/receipt`} className={`${buttonClass('plain')} mt-3 w-full`}>{t.receipt.open}</Link>}
  </>
}
