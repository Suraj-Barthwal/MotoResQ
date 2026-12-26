'use client'
import { useCallback, useMemo, useSyncExternalStore } from 'react'

const changed = new EventTarget()
const subscribe = (f: () => void) => {
  changed.addEventListener('change', f)
  addEventListener('popstate', f)
  return () => { changed.removeEventListener('change', f); removeEventListener('popstate', f) }
}
const tell = () => changed.dispatchEvent(new Event('change'))
const memory = new Map<string, string>() // used when the browser blocks storage

export function readStored<T>(key: string, initial: T): T {
  try { return JSON.parse(sessionStorage.getItem(key) ?? memory.get(key) ?? 'null') ?? initial } catch { return initial }
}
/** State that survives a refresh in this tab. */
export function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const raw = useSyncExternalStore(subscribe, () => {
    try { return sessionStorage.getItem(key) ?? memory.get(key) ?? null } catch { return memory.get(key) ?? null }
  }, () => null)
  const value = useMemo(() => {
    try { return raw ? JSON.parse(raw) as T : initial } catch { return initial }
  }, [raw, initial])
  const set = useCallback((v: T) => {
    const s = JSON.stringify(v)
    memory.set(key, s)
    try { sessionStorage.setItem(key, s) } catch { /* kept in memory */ }
    tell()
  }, [key])
  return [value, set]
}
/** One address-bar parameter, so the browser's back button moves between steps without a page load. */
export function useParam(name: string): [string, (v: string) => void] {
  const value = useSyncExternalStore(subscribe, () => new URLSearchParams(location.search).get(name) ?? '', () => '')
  const set = useCallback((v: string) => {
    history.pushState(null, '', v ? `?${new URLSearchParams({ [name]: v })}` : location.pathname)
    tell()
  }, [name])
  return [value, set]
}
