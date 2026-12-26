'use client'
import { useState } from 'react'
import { api, type ApiError } from '@/lib/api'
import { env } from '@/lib/env'
import { t } from '@/lib/i18n'
import type { Trip } from '@/lib/trip'
import { Button, Problem } from './ui'

/** One to five stars for the people on the other side of a finished job. */
export function Rate({ trip, question, onDone }: { trip: Pick<Trip, 'id' | 'my_stars'>; question: string; onDone: (t: Trip) => void }) {
  const [stars, setStars] = useState(0)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  if (trip.my_stars) return <p role="status" className="text-lg font-semibold text-sign">{t.rate.thanks(trip.my_stars)}</p>
  const send = async () => {
    setBusy(true); setProblem('')
    try { onDone(await api<Trip>('POST', `/v1/trips/${trip.id}/ratings`, { stars, ...(comment.trim() ? { comment } : {}) })) } catch (e) { setProblem((e as ApiError).message) }
    setBusy(false)
  }
  return (
    <form className="rounded-xl border border-line bg-panel p-4" onSubmit={(e) => { e.preventDefault(); send() }}>
      <fieldset>
        <legend className="mb-2 text-xl font-bold">{question}</legend>
        <div className="flex justify-between">
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n} className="grid size-14 cursor-pointer place-items-center rounded-lg has-focus-visible:outline-3 has-focus-visible:outline-ink">
              <input type="radio" name="stars" className="sr-only" checked={stars === n} onChange={() => setStars(n)} aria-label={t.rate.stars(n)} />
              <svg width="40" height="40" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 3 6.500 7 .8-5.200 4.800 1.400 7L12 17.600 5.800 21.100l1.400-7L2 9.300l7-.8z" fill={n <= stars ? 'var(--cap)' : 'none'} stroke="var(--ink)" strokeWidth="1.500" strokeLinejoin="round" /></svg>
            </label>
          ))}
        </div>
      </fieldset>
      {stars > 0 && (
        <div className="mt-3 grid gap-3">
          {!env.demo && <label className="font-medium">{t.rate.comment}
            <textarea rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1 w-full rounded-lg border border-transparent bg-fill px-3 py-2 text-lg font-normal text-ink" />
          </label>}
          {problem && <Problem message={problem} />}
          <Button type="submit" busy={busy}>{t.rate.send}</Button>
        </div>
      )}
    </form>
  )
}
