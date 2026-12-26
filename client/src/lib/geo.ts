import { t } from './i18n'

export type Point = { lat: number; lng: number }
export type Place = Point & { name: string; kind?: string; detail?: string }
/** Where the map opens before we know anything: the clock tower in the launch city. */
export const CITY: Point = { lat: 30.3245, lng: 78.0418 }
export type Quote = { base_paise: number; distance_paise: number; items_paise: number; discount_paise: number; total_paise: number; distance_m: number }
export type Nearby = Point & {
  id: string; name: string; kind: string; is_demo: boolean; distance_m: number; eta_seconds: number
  rating: number | null; rating_count: number; quote: Quote; route: string; recommended: boolean
}

/** Decodes Google's polyline format into [lng, lat] pairs, the order maps expect. */
export function decodePolyline(s: string): [number, number][] {
  const out: [number, number][] = []
  let i = 0, lat = 0, lng = 0
  const next = () => {
    let value = 0, shift = 0, byte
    do { byte = s.charCodeAt(i++) - 63; value |= (byte & 31) << shift; shift += 5 } while (byte >= 32)
    return value & 1 ? ~(value >> 1) : value >> 1
  }
  while (i < s.length) { lat += next(); lng += next(); out.push([lng / 1e5, lat / 1e5]) }
  return out
}

export const distance = (m: number) => m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} ${t.units.m}` : `${(m / 1000).toFixed(1)} ${t.units.km}`
export const minutes = (seconds: number) => Math.max(1, Math.ceil(seconds / 60))
export const samePoint = (a: Point, b: Point) => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6
