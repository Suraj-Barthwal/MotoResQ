'use client'
import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import { useLive } from './live'
import { useChannel } from './realtime'
import { isOpen, type Live, type Trip } from './trip'

export type Step = { turn: 'start' | 'left' | 'right' | 'straight' | 'arrive'; road: string; distance_m: number; at_m: number }
export type Way = { leg: Live['leg']; polyline: string; polyline_after: string; total_m: number; steps: Step[]; route_version: number }
/** A position and the time on this device when it was true. */
export type Seen = Live & { at: number }

/** The time, updated every second. Zero until the page is running in the browser. */
export function useNow() {
  const [now, setNow] = useState(0)
  useEffect(() => {
    const go = () => setNow(Date.now())
    const first = setTimeout(go, 0), timer = setInterval(go, 1000)
    return () => { clearTimeout(first); clearInterval(timer) }
  }, [])
  return now
}

/** One trip that stays current: told by Realtime when it changes, and asking by itself while Realtime is not available. */
export function useTrip(id: string, topic: string) {
  const [moved, setMoved] = useState<Seen>()
  const [open, setOpen] = useState(true)
  const [up, setUp] = useState(false)
  const live = useLive<Trip>(`/v1/trips/${id}`, !open ? 60000 : up ? 15000 : 2000)
  const { data: trip, load, at } = live
  const isUp = useChannel(topic, (event, p) => {
    if (p.trip_id !== id) return
    if (event === 'changed') load()
    if (event === 'position') { const x = p as unknown as Live; setMoved({ ...x, at: Date.now() - x.seconds_ago * 1000 }) }
  })
  if (up !== isUp) setUp(isUp)
  if (trip && open !== isOpen(trip.status)) setOpen(isOpen(trip.status))
  useEffect(() => { if (up) load() }, [up, load]) // whatever happened while nobody was telling us
  const asked: Seen | undefined = trip?.live ? { ...trip.live, at: at - trip.live.seconds_ago * 1000 } : undefined
  const seen = moved && asked && moved.at > asked.at ? moved : asked
  return { ...live, seen, up }
}

/** The line to drive, fetched again whenever the server says it changed. */
export function useWay(id: string | undefined, seen: Pick<Live, 'leg' | 'route_version'> | undefined | null) {
  const [way, setWay] = useState<Way & { id: string }>()
  const version = seen?.leg ? seen.route_version : undefined
  const get = useCallback(() => { if (id) api<Way>('GET', `/v1/trips/${id}/route`).then((w) => setWay({ ...w, id }), () => {}) }, [id])
  useEffect(() => {
    if (version === undefined) return
    const timer = setTimeout(get, 0)
    addEventListener('online', get)
    return () => { clearTimeout(timer); removeEventListener('online', get) }
  }, [version, get])
  return way?.id === id ? way : undefined
}

/** The turn coming up, and how far it is. */
export function nextTurn(way: Pick<Way, 'steps' | 'total_m'>, left_m: number) {
  const done = way.total_m - left_m
  const step = way.steps.find((s) => s.turn !== 'start' && s.at_m > done + 10) ?? way.steps.at(-1)
  return step && { step, in_m: Math.max(0, step.at_m - done) }
}
