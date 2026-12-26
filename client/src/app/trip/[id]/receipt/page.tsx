'use client'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { Gate } from '@/components/session'
import { Button, buttonClass, Loading, Problem } from '@/components/ui'
import { api, rupees, type ApiError } from '@/lib/api'
import { distance, type Quote } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { amount, when } from '@/lib/trip'

type Receipt = {
  code: string; status: string; service_name: string; item: string | null; quantity: number | null; provider_name: string | null; provider_address: string | null; is_demo: boolean | null; customer_name: string
  requested_at: string; ended_at: string; price: Quote | null; paid_paise: number; refunded_paise: number; due_paise: number
  payments: { purpose: 'trip' | 'tip'; method: string; amount_paise: number; refunded_paise: number; at: string }[]
}

export default function Page() {
  return <Gate roles={['customer']}>{() => <View />}</Gate>
}

function View() {
  const { id } = useParams<{ id: string }>()
  const [r, setR] = useState<Receipt>()
  const [error, setError] = useState<ApiError>()
  const load = useCallback(() => api<Receipt>('GET', `/v1/trips/${id}/receipt`).then((x) => { setR(x); setError(undefined) }, setError), [id])
  useEffect(() => { load() }, [load])
  if (!r) return <div className="pt-4">{error ? <Problem message={error.message} onRetry={load} /> : <Loading />}</div>
  const lines: [string, number][] = r.price ? [
    [t.find.base, r.price.base_paise], [`${t.find.travel} (${distance(r.price.distance_m)})`, r.price.distance_paise],
    ...(r.item ? [[amount(r), r.price.items_paise] as [string, number]] : []), ...(r.price.discount_paise ? [[t.trip.held, -r.price.discount_paise] as [string, number]] : []),
  ] : [[t.receipt.cancelled, r.payments.filter((p) => p.purpose === 'trip').reduce((n, p) => n + p.amount_paise, 0)]]
  const tip = r.payments.filter((p) => p.purpose === 'tip').reduce((n, p) => n + p.amount_paise, 0)
  if (tip) lines.push([t.receipt.tip, tip])
  return (
    <article className="mx-auto max-w-xl pt-4">
      <h1 className="text-4xl font-bold tracking-tight">{t.receipt.title}</h1>
      <p className="mt-1 mb-5 text-lg text-soft">{[r.service_name, amount(r)].filter(Boolean).join(': ')}. {when(r.ended_at)}</p>
      <dl className="mb-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-lg">
        <dt className="text-soft">{t.trip.code}</dt><dd className="font-semibold tracking-wider">{r.code}</dd>
        {r.provider_name && <><dt className="text-soft">{t.receipt.by}</dt><dd>{r.provider_name}{r.is_demo ? ` (${t.admin.demo})` : ''}<span className="block text-base text-soft">{r.provider_address}</span></dd></>}
        <dt className="text-soft">{t.receipt.for}</dt><dd>{r.customer_name}</dd>
      </dl>
      <dl className="grid grid-cols-[1fr_auto] gap-y-2 border-y border-line py-4 text-lg">
        {lines.map(([k, v]) => <div key={k} className="contents"><dt>{k}</dt><dd className="text-right tabular-nums">{v < 0 && '−'}{rupees(Math.abs(v))}</dd></div>)}
        <dt className="text-2xl font-bold">{t.receipt.paid}</dt><dd className="text-right text-2xl font-bold tabular-nums">{rupees(r.paid_paise)}</dd>
        {r.refunded_paise > 0 && <><dt>{t.receipt.refunded}</dt><dd className="text-right tabular-nums">−{rupees(r.refunded_paise)}</dd></>}
      </dl>
      <ul className="py-4 text-base text-soft">{r.payments.map((p, i) => <li key={i}>{rupees(p.amount_paise)}, {p.method === 'cash' ? t.pay.cash : p.method}, {when(p.at)}</li>)}</ul>
      <p className="mb-5 text-base text-soft">{t.receipt.note}</p>
      <div className="flex gap-3 print:hidden"><Button onClick={() => print()}>{t.receipt.print}</Button><Link href={`/trip/${id}`} className={buttonClass('plain')}>{t.receipt.back}</Link></div>
    </article>
  )
}
