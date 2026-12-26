'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Point } from '@/lib/geo'
import { t } from '@/lib/i18n'

export type Fix = Point & { accuracy: number }
/** Metres. A computer without GPS often answers from its network and can be kilometres off, so anything vaguer than this has to be confirmed. */
export const ROUGH = 150
/** Vaguer than this, usual on a computer with its Wi-Fi off, not even the area is worth showing: only typing or the map helps. */
export const USELESS = 5000
const GOOD = 40, SETTLE = 8000, GIVE_UP = 20000

/** Listens for a few seconds and gives the best reading: the first one is usually the worst. */
export function useLocate(onFound: (p: Fix) => void) {
  const [state, setState] = useState<{ busy: boolean; problem?: string }>({ busy: false })
  const cancel = useRef(() => {})
  const stop = useCallback(() => { cancel.current(); setState((s) => s.busy || s.problem ? { busy: false } : s) }, [])
  const locate = useCallback(() => {
    cancel.current()
    if (!navigator.geolocation) { setState({ busy: false, problem: t.map.noFix }); return }
    setState({ busy: true })
    let best: Fix | undefined, settle: ReturnType<typeof setTimeout> | undefined
    const end = (problem?: string) => {
      cancel.current()
      setState({ busy: false, problem: best ? undefined : problem })
      if (best) onFound(best)
    }
    const watch = navigator.geolocation.watchPosition(
      ({ coords: c }) => {
        if (!best || c.accuracy < best.accuracy) best = { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy }
        if (best.accuracy <= GOOD) end()
        else settle ??= setTimeout(end, SETTLE)
      },
      (e) => { if (e.code === e.PERMISSION_DENIED) end(t.map.denied); else if (!best) end(t.map.noFix) },
      { enableHighAccuracy: true, timeout: GIVE_UP, maximumAge: 0 }) // never an old reading from somewhere else
    const limit = setTimeout(() => end(t.map.noFix), GIVE_UP + 1000)
    cancel.current = () => { navigator.geolocation.clearWatch(watch); clearTimeout(settle); clearTimeout(limit); cancel.current = () => {} }
  }, [onFound])
  useEffect(() => () => cancel.current(), [])
  return { ...state, locate, stop }
}
