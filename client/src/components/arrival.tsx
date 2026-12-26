'use client'
import { distance, minutes } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { useNow, type Seen } from '@/lib/journey'
import type { Status } from '@/lib/trip'

/** Positions normally come every few seconds. After this long, say so instead of showing an old place as current. */
export const SILENT = 25000
const travelling: Status[] = ['driver_assigned', 'en_route_to_pickup', 'picked_up', 'en_route_to_customer', 'transporting']
const ago = (ms: number) => ms < 60000 ? t.track.seconds(Math.round(ms / 1000)) : t.track.minutes(Math.floor(ms / 60000))

/** Minutes and distance left, and an honest note when the helper's signal is gone. */
export function Arrival({ status, seen, fallback }: { status: Status; seen?: Seen; fallback?: number | null }) {
  const now = useNow()
  const age = seen && now ? Math.max(0, now - seen.at) : 0
  const live = travelling.includes(status) && seen?.eta_seconds != null
  // The time runs on between two positions, but not for longer than 30 seconds: without signal we do not know.
  const seconds = live ? Math.max(0, seen!.eta_seconds! - Math.min(30, age / 1000)) : fallback
  const silent = !!seen && age > SILENT && (travelling.includes(status))
  if (!travelling.includes(status) && status !== 'accepted') return null
  return (
    <div className="mb-5">
      {seconds != null && (
        <p className="text-xl">{status === 'transporting' ? t.track.towEta : t.trip.about} <strong className="text-4xl tabular-nums">{minutes(seconds)}</strong> {t.units.min}
          {live && <span className="text-soft">, {t.track.away(distance(seen!.distance_m ?? 0))}</span>}</p>
      )}
      <p role="status" className={silent ? 'mt-2 rounded-lg bg-cap p-3 font-medium text-on-cap' : 'sr-only'}>{silent ? t.track.seen(ago(age)) : ''}</p>
    </div>
  )
}
/** Whether the marker should fade because its position is old. */
export function useSilent(seen?: Seen) {
  const now = useNow()
  return !!seen && !!now && now - seen.at > SILENT
}
