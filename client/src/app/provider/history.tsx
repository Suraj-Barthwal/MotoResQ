'use client'
import { useState } from 'react'
import { usePages } from '@/components/lists'
import { Rate } from '@/components/rate'
import { Report } from '@/components/report'
import { Button, Loading, Problem } from '@/components/ui'
import { rupees } from '@/lib/api'
import { t } from '@/lib/i18n'
import { amount, isOpen, when, type Trip } from '@/lib/trip'

/** Finished jobs, newest first. */
export function History() {
  const { rows, error, next, busy, more, put, reload } = usePages<Trip>('/v1/trips?', 'trips')
  const [now] = useState(() => Date.now())
  if (!rows) return error ? <Problem message={error.message} onRetry={reload} /> : <Loading />
  const done = rows.filter((x) => !isOpen(x.status))
  return (
    <div>
      {!done.length && !next && <p className="text-lg text-soft">{t.desk.noHistory}</p>}
      <ul>{done.map((x) => {
        const mine = (n: Trip) => put((y) => y.id === n.id, n), fresh = !!x.ended_at && now - new Date(x.ended_at).getTime() < 7 * 86400000
        return (
          <li key={x.id} className="border-b border-line py-4">
            <div className="flex flex-wrap items-start justify-between gap-x-6">
              <div>
                <h2 className="text-xl font-bold">{[x.need, amount(x)].filter(Boolean).join(': ')}</h2>
                <p className={x.status === 'completed' ? '' : 'text-soft'}>{x.events.at(-1)?.by === 'admin' ? t.trip.endedByUs : t.trip.step[x.status]}{x.driver && `, ${x.driver.name}`}</p>
                <p className="text-base text-soft">{when(x.created_at)}, <span className="tracking-wider">{x.code}</span></p>
              </div>
              {x.status === 'completed' && <p className="text-right"><strong className="text-xl tabular-nums">{rupees(x.payout_paise ?? 0)}</strong><span className="block text-base text-soft">{x.payment_method === 'cash' ? t.pay.cash : t.pay.card}</span></p>}
            </div>
            <details className="mt-2">
              <summary className="min-h-12 cursor-pointer content-center font-semibold underline">{t.desk.details}<span className="sr-only"> {x.code}</span></summary>
              <div className="grid max-w-xl gap-4 pt-2 pb-3">
                {x.status === 'completed' && (fresh || x.my_stars) && <Rate trip={x} question={t.rate.driver(x.customer?.name || t.chat.from.customer)} onDone={mine} />}
                <Report trip={x} onDone={mine} />
              </div>
            </details>
          </li>
        )
      })}</ul>
      {error && <Problem message={error.message} />}
      {next && <Button tone="plain" className="mt-5" busy={busy} onClick={more}>{t.trip.more}</Button>}
    </div>
  )
}
