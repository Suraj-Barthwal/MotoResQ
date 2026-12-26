'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api'

/**
 * Keeps one resource fresh by asking again every `every` milliseconds, at once when the tab or the connection comes back,
 * and soon after a failure.
 * The last good answer stays on screen while `error` says why it may be out of date.
 */
export function useLive<T>(path: string | null, every: number) {
  const [state, setState] = useState<{ path: string; data: T; at: number }>()
  const [error, setError] = useState<ApiError>()
  const turn = useRef(0) // an answer that was overtaken by a newer one is dropped
  const load = useCallback(async () => {
    if (!path) return true
    const mine = ++turn.current
    try {
      const data = await api<T>('GET', path)
      if (mine === turn.current) { setState({ path, data, at: Date.now() }); setError(undefined) }
      return true
    } catch (e) {
      if (mine === turn.current) setError(e as ApiError)
      return false
    }
  }, [path])
  /** Shows the answer to a change straight away. */
  const put = useCallback((data: T) => { if (path) { turn.current++; setState({ path, data, at: Date.now() }); setError(undefined) } }, [path])
  useEffect(() => {
    if (!path) return
    let timer: ReturnType<typeof setTimeout>, gone = false
    const go = async () => { const fine = await load(); if (!gone) timer = setTimeout(go, fine ? every : Math.min(every, 3000)) }
    timer = setTimeout(go, 0)
    const wake = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', wake)
    addEventListener('online', wake)
    addEventListener('offline', wake)
    return () => { gone = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); removeEventListener('online', wake); removeEventListener('offline', wake) }
  }, [path, every, load])
  const current = state?.path === path ? state : undefined
  return { data: current?.data, at: current?.at ?? 0, error, load, put }
}

/** Whole seconds left of a time the server gave as "seconds from now", so a wrong phone clock does not matter. */
export function useSecondsLeft(seconds: number, at: number) {
  const [now, setNow] = useState(at)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [])
  return Math.max(0, Math.ceil((at + seconds * 1000 - Math.max(now, at)) / 1000))
}
