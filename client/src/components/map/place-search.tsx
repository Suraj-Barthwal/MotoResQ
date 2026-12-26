'use client'
import { useEffect, useId, useState } from 'react'
import { api } from '@/lib/api'
import type { Place, Point } from '@/lib/geo'
import { t } from '@/lib/i18n'

type Props = { label: string; near: Point; onPick: (p: Place) => void; value?: string; square?: boolean }
/** `value` is the place chosen so far. Typing replaces it; leaving without choosing brings it back. */
export function PlaceSearch({ label, near, onPick, value = '', square }: Props) {
  const id = useId()
  const [text, setText] = useState('')
  const [typing, setTyping] = useState(false)
  const [found, setFound] = useState<{ q: string; places: Place[]; error?: string }>()
  const q = text.trim()
  const { lat, lng } = near
  useEffect(() => {
    if (q.length < 2) return
    let old = false
    const timer = setTimeout(() => {
      api<{ places: Place[] }>('GET', `/v1/geocode?${new URLSearchParams({ q, lat: String(lat), lng: String(lng) })}`, undefined, false)
        .then((r) => { if (!old) setFound({ q, places: r.places }) }, (e) => { if (!old) setFound({ q, places: [], error: e.message }) })
    }, 250)
    return () => { old = true; clearTimeout(timer) }
  }, [q, lat, lng])
  const shown = q.length >= 2 ? found : undefined
  return (
    <div role="search">
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      <div className="relative">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2">{square ? <><rect x="1" y="1" width="14" height="14" fill="var(--ink)" /><rect x="6" y="6" width="4" height="4" fill="var(--fill)" /></> : <><circle cx="8" cy="8" r="7" fill="var(--ink)" /><circle cx="8" cy="8" r="2.500" fill="var(--fill)" /></>}</svg>
      <input id={id} type="search" autoComplete="off" enterKeyHint="search" placeholder={t.map.searchHint} value={typing ? text : value} onChange={(e) => { setTyping(true); setText(e.target.value) }}
        onFocus={(e) => e.target.select()} onBlur={() => { if (!text) setTyping(false) }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
        className="min-h-14 w-full rounded-lg border border-transparent bg-fill pr-3 pl-11 text-lg text-ink transition-colors placeholder:text-soft focus:border-ink" />
      </div>
      <p role="status" className="sr-only">{shown && !shown.error ? t.map.results(shown.places.length) : ''}</p>
      {shown && (
        <ul className="mt-2 overflow-hidden rounded-xl border border-line bg-panel shadow-lg">
          {shown.places.map((p, i) => (
            <li key={i} className="border-b border-line last:border-0">
              <button type="button" className="min-h-14 w-full px-4 py-2 text-left transition-colors hover:bg-fill" onClick={() => { setText(''); setTyping(false); setFound(undefined); onPick({ ...p, name: p.kind === 'road' && p.detail ? p.detail : p.name }) }}>
                <strong className="block text-lg leading-tight">{p.name}</strong>
                <span className="text-base text-soft">{p.detail}</span>
              </button>
            </li>
          ))}
          {!shown.places.length && <li className="px-3 py-3">{shown.error ?? t.map.nothing}</li>}
        </ul>
      )}
    </div>
  )
}
