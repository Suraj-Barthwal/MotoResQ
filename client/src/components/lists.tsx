'use client'
import { useCallback, useEffect, useState } from 'react'
import { api, type ApiError } from '@/lib/api'

export function Tabs<K extends string>({ value, onChange, options, counts = {} }: { value: K; onChange: (k: K) => void; options: Record<K, string>; counts?: Partial<Record<K, number>> }) {
  return (
    <div className="mb-5 flex flex-wrap gap-x-5 border-b border-line">
      {(Object.keys(options) as K[]).map((k) => (
        <button key={k} aria-pressed={k === value} onClick={() => onChange(k)} className="-mb-px min-h-12 border-b-4 border-transparent font-semibold aria-pressed:border-sign">{options[k]}{!!counts[k] && <span className="ml-2 inline-block min-w-7 rounded-full bg-cap px-2 text-center text-base text-on-cap">{counts[k]}</span>}</button>
      ))}
    </div>
  )
}

/** Loads on mount and on every change of `path`, ignoring answers that arrive after a newer request. */
export function useList<T>(path: string, key: string) {
  const [state, setState] = useState<{ path: string; rows?: T[]; error?: ApiError }>({ path })
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    api<Record<string, T[]>>('GET', path).then((r) => live && setState({ path, rows: r[key] }), (error) => live && setState({ path, error }))
    return () => { live = false }
  }, [path, key, round])
  return { rows: state.path === path ? state.rows : undefined, error: state.path === path ? state.error : undefined, reload: useCallback(() => setRound((n) => n + 1), []) }
}

/** A list that arrives in pages. `path` already has its question mark. */
export function usePages<T>(path: string, key: string) {
  const [state, setState] = useState<{ path: string; rows?: T[]; next?: string | null; error?: ApiError }>({ path })
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    api<Record<string, unknown>>('GET', path).then((r) => live && setState({ path, rows: r[key] as T[], next: r.next_cursor as string | null }), (error) => live && setState({ path, error }))
    return () => { live = false }
  }, [path, key, round])
  const now = state.path === path ? state : undefined
  const more = async () => {
    if (!now?.rows || !now.next) return
    setBusy(true)
    try {
      const r = await api<Record<string, unknown>>('GET', `${path}&cursor=${now.next}`)
      setState((s) => s === now ? { path, rows: [...now.rows!, ...(r[key] as T[])], next: r.next_cursor as string | null } : s)
    } catch (error) { setState((s) => s === now ? { ...now, error: error as ApiError } : s) }
    setBusy(false)
  }
  /** Shows a changed row without asking for the whole list again. */
  const put = (same: (x: T) => boolean, row: T) => setState((s) => ({ ...s, rows: s.rows?.map((x) => same(x) ? row : x) }))
  return { rows: now?.rows, error: now?.error, next: now?.next, busy, more, put, reload: useCallback(() => setRound((n) => n + 1), []) }
}
