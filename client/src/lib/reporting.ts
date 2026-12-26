'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api'
import type { Point } from './geo'
import { t } from './i18n'
import type { Live, Status, Trip } from './trip'

type Position = Point & { recorded_at: string; accuracy_m: number; heading?: number; speed_mps?: number }
const QUEUE = 'motoresq.positions', STAGES = 'motoresq.stages', MOST = 200

function read<T>(key: string): T[] {
  try { const v = JSON.parse(localStorage.getItem(key) ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
function write(key: string, list: unknown[]) {
  try { if (list.length) localStorage.setItem(key, JSON.stringify(list)); else localStorage.removeItem(key) } catch { /* private window: kept in memory only */ }
}

/** Shares the position while online: every 4 seconds on a job, every 20 while waiting. Without signal it saves them and sends them later. */
export function useReporting(online: boolean, working: boolean, onLive: (l: Live | null) => void) {
  const [fix, setFix] = useState<Position>()
  const [trouble, setTrouble] = useState('')
  const [queued, setQueued] = useState(false)
  const tell = useRef(onLive)
  useEffect(() => { tell.current = onLive })
  useEffect(() => {
    if (!online) { write(QUEUE, []); return }
    let last: Position | undefined, sent = 0, sending = false, queue = read<Position>(QUEUE)
    const every = working ? 4000 : 20000
    const send = async () => {
      if (!last || sending || Date.now() - sent < every - 300) return
      sending = true
      sent = Date.now()
      if (queue.at(-1)?.recorded_at !== last.recorded_at) queue.push(last)
      if (queue.length > MOST) queue = queue.filter((_, i) => i % 2 || i > MOST / 2) // a long silence keeps its shape, with fewer points
      const batch = queue.slice()
      try {
        const r = await api<{ live: Live | null }>('POST', '/v1/driver/locations', { positions: batch })
        queue = queue.slice(batch.length)
        setTrouble(''); setQueued(false)
        tell.current(r.live)
      } catch (e) {
        const { status, message } = e as ApiError
        if (status >= 400 && status < 500 && status !== 401 && status !== 429) { queue = []; setTrouble(message) } // such as outside the city: sending it again cannot help
        else setQueued(true)
      }
      write(QUEUE, queue.slice(-MOST))
      sending = false
    }
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        const c = p.coords
        last = {
          lat: c.latitude, lng: c.longitude, recorded_at: new Date(p.timestamp).toISOString(), accuracy_m: Math.min(c.accuracy, 100000),
          ...(c.heading != null && !Number.isNaN(c.heading) ? { heading: c.heading } : {}), ...(c.speed != null ? { speed_mps: Math.min(c.speed, 100) } : {}),
        }
        setFix(last)
        send()
      },
      (e) => setTrouble(e.code === e.PERMISSION_DENIED ? t.driver.denied : t.driver.noFix),
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 30000 })
    // Someone standing still produces no new readings, but is still there.
    const timer = setInterval(send, 1000)
    const back = () => { sent = 0; send() }
    addEventListener('online', back)
    return () => { navigator.geolocation.clearWatch(watch); clearInterval(timer); removeEventListener('online', back) }
  }, [online, working])
  return { fix, trouble, queued }
}

type Stage = { trip: string; to: Status; lat?: number; lng?: number }
/** Stages that need nothing from the server can be tapped without signal. */
const offlineSafe: Status[] = ['en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'arrived']
function following(s: Status, needsPickup: boolean): Status | null {
  switch (s) {
    case 'driver_assigned': return needsPickup ? 'en_route_to_pickup' : 'en_route_to_customer'
    case 'en_route_to_pickup': return 'picked_up'
    case 'picked_up': return 'en_route_to_customer'
    case 'en_route_to_customer': return 'arrived'
    case 'arrived': return 'in_service'
    default: return null
  }
}

/** Moves a job on. A tap without signal counts at once on this phone and reaches the server, in order, when there is signal. */
export function useStages(trip: Trip | null | undefined, put: (t: Trip) => void, reload: () => void) {
  const [saved, setSaved] = useState<Stage[]>([])
  const list = useRef<Stage[]>([])
  const busy = useRef(false)
  const done = useRef({ put, reload })
  useEffect(() => { done.current = { put, reload } })
  const keep = useCallback((l: Stage[]) => { list.current = l; write(STAGES, l); setSaved(l) }, [])

  const flush = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      while (list.current.length) {
        const { trip: id, ...body } = list.current[0]
        const now = await api<Trip>('POST', `/v1/trips/${id}/advance`, body)
        const rest = list.current.slice(1)
        if (!rest.length) done.current.put(now)
        keep(rest)
      }
    } catch (e) {
      const { status } = e as ApiError
      if (status >= 400 && status < 500 && status !== 401 && status !== 429) { keep([]); done.current.reload(); throw e } // the job changed meanwhile
    } finally { busy.current = false }
  }, [keep])

  useEffect(() => {
    const first = setTimeout(() => { if (read(STAGES).length) keep(read<Stage>(STAGES)) }, 0)
    const again = () => { if (list.current.length) flush().catch(() => {}) }
    const timer = setInterval(again, 4000)
    addEventListener('online', again)
    return () => { clearTimeout(first); clearInterval(timer); removeEventListener('online', again) }
  }, [flush, keep])

  const mine = trip ? saved.filter((s) => s.trip === trip.id) : []
  const shown = trip && mine.length ? { ...trip, status: mine.at(-1)!.to, next: following(mine.at(-1)!.to, trip.needs_pickup) } : trip
  const go = useCallback(async (to: Status, where: Partial<Point>, pin?: string) => {
    if (!trip) return
    if (offlineSafe.includes(to)) { keep([...list.current.filter((s) => s.trip === trip.id), { trip: trip.id, to, ...where }]); await flush(); return }
    await flush()
    if (list.current.length) throw new ApiError(0, 'offline', t.errors.offline)
    done.current.put(await api<Trip>('POST', `/v1/trips/${trip.id}/advance`, { to, ...where, ...(pin ? { pin } : {}) }))
  }, [trip, keep, flush])
  return { shown, waiting: mine.length > 0, go }
}

/** Keeps the screen on, where the browser can. */
export function useAwake(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | undefined, gone = false
    const get = async () => {
      if (document.visibilityState !== 'visible') return
      try { lock = await navigator.wakeLock.request('screen'); if (gone) lock.release() } catch { /* low battery or not allowed; the page also asks to keep the screen on */ }
    }
    get()
    document.addEventListener('visibilitychange', get) // the browser drops it whenever the page is hidden
    return () => { gone = true; document.removeEventListener('visibilitychange', get); lock?.release().catch(() => {}) }
  }, [on])
}
