'use client'
import { useCallback, useEffect, useState } from 'react'
import { Loading, Panel, Problem } from '@/components/ui'
import { api, type ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'
import { when } from '@/lib/trip'

type Ratings = { average: number | null; count: number; offers: number; accepted: number; stars: number[]; latest: { stars: number; comment: string | null; created_at: string; code: string; driver: string | null }[] }

export function Reviews() {
  const [r, setR] = useState<Ratings>()
  const [error, setError] = useState<ApiError>()
  const load = useCallback(() => api<Ratings>('GET', '/v1/provider/ratings').then((x) => { setR(x); setError(undefined) }, setError), [])
  useEffect(() => { load() }, [load])
  if (!r) return error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  const w = t.desk.reviews, most = Math.max(1, ...r.stars)
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[2fr_3fr]">
      <Panel>
        <dl className="grid grid-cols-2 gap-4">
          <div><dt className="font-medium">{w.average}</dt><dd className="text-4xl font-bold tracking-tight">{r.average ?? '–'}</dd><dd className="text-base text-soft">{r.count ? w.from(r.count) : w.none}</dd></div>
          <div><dt className="font-medium">{w.accepted}</dt><dd className="text-4xl font-bold tracking-tight">{r.offers ? `${Math.round(100 * r.accepted / r.offers)}%` : '–'}</dd><dd className="text-base text-soft">{w.of(r.accepted, r.offers)}</dd></div>
        </dl>
        <p className="mt-3 text-base text-soft">{w.why}</p>
        {r.count > 0 && <ul aria-label={w.stars} className="mt-5 grid gap-2">{r.stars.map((n, i) => (
          <li key={i} className="grid grid-cols-[4.5rem_1fr_2.5rem] items-center gap-3">
            <span>{t.rate.stars(5 - i)}</span>
            <span aria-hidden="true" className="h-3"><span className="block h-full rounded-r bg-sign" style={{ width: `${100 * n / most}%` }} /></span>
            <span className="text-right font-semibold tabular-nums">{n}</span>
          </li>
        ))}</ul>}
      </Panel>
      <Panel title={w.latest}>
        {!r.latest.length && <p className="text-soft">{w.none}</p>}
        <ul>{r.latest.map((x) => (
          <li key={x.code} className="border-b border-line py-3">
            <p className="font-bold">{t.rate.stars(x.stars)}</p>
            <p className={x.comment ? 'text-lg' : 'text-soft'}>{x.comment ?? w.noComment}</p>
            <p className="text-base text-soft">{[when(x.created_at), x.driver].filter(Boolean).join(', ')}, <span className="tracking-wider">{x.code}</span></p>
          </li>
        ))}</ul>
      </Panel>
    </div>
  )
}
