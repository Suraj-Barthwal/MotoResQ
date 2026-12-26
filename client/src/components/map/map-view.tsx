'use client'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { Map as MapLibre, Marker } from 'maplibre-gl'
import { useEffect, useRef, useState } from 'react'
import { env } from '@/lib/env'
import { decodePolyline, type Point } from '@/lib/geo'
import { t } from '@/lib/i18n'

export type Stop = Point & { id: string; label: string; minutes: number }
/** Someone moving. `stale` fades them when their signal is old. */
export type Vehicle = Point & { heading: number | null; kind: string; label: string; stale?: boolean }
type Props = {
  pin: Point; onPin?: (p: Point) => void; destination?: Point
  stops?: Stop[]; selected?: string; onSelect?: (id: string) => void; route?: string
  /** The rest of the way after the next stop. */
  routeAfter?: string
  vehicle?: Vehicle
  /** Metres around the pin the person may really be in, when their device is not sure. */
  radius?: number
  /** Several vehicles at once, and the places they are needed: a provider's overview. */
  fleet?: (Vehicle & { id: string })[]; places?: (Point & { id: string; label: string })[]
  /** No pin: `pin` only says where the map starts. */
  bare?: boolean
  /** Keep the vehicle in the middle, for the person driving it. */
  follow?: boolean
  /** How much of the map the sheet covers from below, in pixels. */
  covered?: number
  /** Must position the element (relative or absolute) and give it a size. */
  className: string
}
type Library = typeof import('maplibre-gl')
const dark = '(prefers-color-scheme: dark)'
/** Seen from above, nose up. Two-wheelers are narrower. */
function vehicleShape(kind: string) {
  const slim = kind === 'scooter' || kind === 'motorcycle'
  const body = slim
    ? '<path d="M28 6c3 0 5 3 5 7v28c0 5-2 8-5 8s-5-3-5-8V13c0-4 2-7 5-7z" fill="#fff" stroke="#000" stroke-width="2"/><path d="M17 17q11-5 22 0" fill="none" stroke="#000" stroke-width="3.500" stroke-linecap="round"/><rect x="24.500" y="26" width="7" height="14" rx="3" fill="#000"/>'
    : '<path d="M28 4c7 0 10 3 10 9v30c0 6-3 9-10 9s-10-3-10-9V13c0-6 3-9 10-9z" fill="#fff" stroke="#000" stroke-width="2"/><path d="M20.500 20q7.500-5 15 0l-1.500 6H22zM22 41h12l1.500 4q-7.500 3-15 0z" fill="#000"/><path d="M18 19l-3 2M38 19l3 2" stroke="#000" stroke-width="2.500" stroke-linecap="round"/><path d="M21 8l3-1.500M35 8l-3-1.500" stroke="#000" stroke-width="1.500" stroke-linecap="round"/>'
  return `<svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">${body}</svg>`
}
/** The part of a line that is still ahead of someone. */
function ahead(line: [number, number][], p: Point): [number, number][] {
  const k = Math.cos(p.lat * Math.PI / 180)
  let best = Infinity, from = 0, start: [number, number] = [p.lng, p.lat]
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], dx = (line[i][0] - ax) * k, dy = line[i][1] - ay, l = dx * dx + dy * dy
    const f = l ? Math.min(1, Math.max(0, ((p.lng - ax) * k * dx + (p.lat - ay) * dy) / l)) : 0
    const x = ax + f * (line[i][0] - ax), y = ay + f * dy, d = ((x - p.lng) * k) ** 2 + (y - p.lat) ** 2
    if (d < best) { best = d; from = i; start = [x, y] }
  }
  return line.length ? [start, ...line.slice(from)] : []
}
const FLAG = '<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><rect x="2" y="2" width="26" height="26" rx="3" fill="var(--ink)" stroke="var(--ground)" stroke-width="2"/><rect x="11" y="11" width="8" height="8" fill="var(--ground)"/></svg>'
type Car = { marker: Marker; kind: string; frame: number; turned: number; to: string }
/** Moves a vehicle from where it is drawn now to its new position, turning the shorter way round. */
function glide(car: Car, v: Vehicle) {
  const from = car.marker.getLngLat()
  cancelAnimationFrame(car.frame)
  // Without a heading from the phone, the direction of travel does.
  const east = (v.lng - from.lng) * Math.cos(v.lat * Math.PI / 180), north = v.lat - from.lat, moved = Math.hypot(east, north)
  const to = v.heading ?? (moved > 5e-5 ? Math.atan2(east, north) * 180 / Math.PI : car.turned)
  // About a kilometre at once is a gap in the signal, not a movement to act out.
  if (still() || moved > 0.01) { car.marker.setLngLat([v.lng, v.lat]).setRotation(to); car.turned = to; return }
  const start = car.turned, turn = ((to - start) % 360 + 540) % 360 - 180, began = performance.now()
  const step = (now: number) => {
    const f = Math.min(1, Math.max(0, (now - began) / 3500))
    car.marker.setLngLat([from.lng + (v.lng - from.lng) * f, from.lat + (v.lat - from.lat) * f])
    car.turned = start + turn * Math.min(1, f * 5)
    car.marker.setRotation(car.turned)
    if (f < 1) car.frame = requestAnimationFrame(step)
  }
  car.frame = requestAnimationFrame(step)
}
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

function element(className: string, html = '') {
  const e = document.createElement('div')
  e.className = className
  e.innerHTML = html
  return e
}

/** Stock dark styles hide the streets. This lifts roads and names so they can be read outdoors at night. */
function readableAtNight(map: MapLibre) {
  for (const l of map.getStyle().layers) {
    if (l.type === 'background') map.setPaintProperty(l.id, 'background-color', '#101010')
    if (l.type === 'line' && l['source-layer'] === 'transportation')
      map.setPaintProperty(l.id, 'line-color', /casing/.test(l.id) ? '#101010' : /motorway|trunk|primary|major/.test(l.id) ? '#767676' : '#484848')
    if (l.type === 'fill' && l['source-layer'] === 'building') map.setPaintProperty(l.id, 'fill-color', '#1c1c1c')
    if (l.type === 'symbol') {
      map.setPaintProperty(l.id, 'text-color', '#d6d6d6')
      map.setPaintProperty(l.id, 'text-halo-color', '#101010')
      map.setPaintProperty(l.id, 'text-halo-width', 1.5)
    }
  }
}

/** The light style is so pale that streets vanish in sunlight. Greyer roads, blue water and green parks can be told apart. */
function readableByDay(map: MapLibre) {
  for (const l of map.getStyle().layers) {
    if (l.type === 'background') map.setPaintProperty(l.id, 'background-color', '#f4f4f4')
    if (l.type === 'line' && l['source-layer'] === 'transportation' && !/rail/.test(l.id))
      map.setPaintProperty(l.id, 'line-color', /casing/.test(l.id) ? '#f4f4f4' : /motorway|trunk|primary|major/.test(l.id) ? '#b4b8c4' : '#d3d5db')
    if (l.type === 'fill' && l['source-layer'] === 'water') map.setPaintProperty(l.id, 'fill-color', '#bcdcf2')
    if (l.type === 'fill' && ['park', 'landcover'].includes(l['source-layer'] ?? '')) map.setPaintProperty(l.id, 'fill-color', '#d9ecd9')
    if (l.type === 'symbol') map.setPaintProperty(l.id, 'text-color', '#333333')
  }
}

export function MapView({ pin, onPin, destination, stops, selected, onSelect, route, routeAfter, radius, vehicle, fleet, places, bare, follow, covered = 0, className }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const latest = useRef({ onPin, onSelect, pin, covered })
  const cars = useRef(new Map<string, Car>())
  const [away, setAway] = useState(false) // the person moved the map themselves, so leave it where it is
  const marks = useRef<{ pin?: Marker; destination?: Marker; stops: Marker[] }>({ stops: [] })
  const [ready, setReady] = useState<{ lib: Library; map: MapLibre }>()
  const [styled, setStyled] = useState(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => { latest.current = { onPin, onSelect, pin, covered } })

  useEffect(() => {
    const drawn = cars.current
    let map: MapLibre | undefined, gone = false
    const scheme = matchMedia(dark)
    const style = () => scheme.matches ? env.mapDark : env.mapLight
    const restyle = () => map?.setStyle(style())
    import('maplibre-gl').then((lib) => {
      if (gone || !box.current) return
      lib.setWorkerUrl(`/maplibre/${lib.getVersion()}/maplibre-gl-worker.mjs`)
      const { pin: p } = latest.current
      map = new lib.Map({
        container: box.current, style: style(), center: [p.lng, p.lat], zoom: 14, attributionControl: false,
        pitchWithRotate: false, dragRotate: false, locale: { 'Map.Title': t.map.title },
      })
      map.touchZoomRotate.disableRotation()
      map.addControl(new lib.AttributionControl({ compact: false }), 'top-left')
      map.addControl(new lib.NavigationControl({ showCompass: false }), 'top-right')
      map.on('style.load', () => {
        if (scheme.matches) readableAtNight(map!)
        else readableByDay(map!)
        setFailed(false)
        setStyled((n) => n + 1)
      })
      map.on('error', () => { if (!map!.style?._loaded) setFailed(true) }) // the style itself could not be fetched
      map.on('idle', () => { if (box.current) box.current.dataset.streets = String(map!.queryRenderedFeatures().filter((f) => f.sourceLayer === 'transportation').length) })
      map.on('dragstart', () => setAway(true))
      map.on('click', (e) => latest.current.onPin?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }))
      scheme.addEventListener('change', restyle)
      setReady({ lib, map })
    }).catch(() => setFailed(true)) // no WebGL, or the library could not be downloaded
    return () => { gone = true; drawn.forEach((x) => cancelAnimationFrame(x.frame)); drawn.clear(); scheme.removeEventListener('change', restyle); map?.remove() }
  }, [])

  // The customer's pin.
  useEffect(() => {
    if (!ready || bare) return
    let m = marks.current.pin
    if (!m) {
      const e = element('map-pin', '<svg width="44" height="56" viewBox="0 0 44 56" aria-hidden="true"><path d="M22 54C22 54 40 35 40 21a18 18 0 1 0-36 0c0 14 18 33 18 33z" fill="var(--ink)" stroke="var(--ground)" stroke-width="2"/><circle cx="22" cy="21" r="6" fill="var(--ground)"/></svg>')
      e.setAttribute('role', 'img')
      m = marks.current.pin = new ready.lib.Marker({ element: e, anchor: 'bottom' }).setLngLat([pin.lng, pin.lat]).addTo(ready.map)
      e.setAttribute('aria-label', t.map.you)
      m.on('dragend', () => { const p = m!.getLngLat(); latest.current.onPin?.({ lat: p.lat, lng: p.lng }) })
    }
    m.setDraggable(!!onPin)
    m.setLngLat([pin.lng, pin.lat])
  }, [ready, pin.lat, pin.lng, onPin, bare])

  useEffect(() => {
    if (!ready || !destination) return
    const e = element('map-flag', FLAG)
    e.setAttribute('role', 'img')
    const m = new ready.lib.Marker({ element: e, anchor: 'center' }).setLngLat([destination.lng, destination.lat]).addTo(ready.map)
    e.setAttribute('aria-label', t.map.destination)
    return () => { m.remove() }
  }, [ready, destination])

  // Providers are small labels that say how many minutes away they are.
  useEffect(() => {
    if (!ready) return
    const made = (stops ?? []).map((s) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'map-time'
      b.setAttribute('aria-pressed', String(s.id === selected))
      b.textContent = `${s.minutes} ${t.units.min}`
      b.addEventListener('click', (e) => { e.stopPropagation(); latest.current.onSelect?.(s.id) })
      const m = new ready.lib.Marker({ element: b, anchor: 'bottom' }).setLngLat([s.lng, s.lat]).addTo(ready.map)
      b.setAttribute('aria-label', s.label)
      return m
    })
    return () => made.forEach((m) => m.remove())
  }, [ready, stops, selected])

  const lat = vehicle?.lat, lng = vehicle?.lng
  const shown = JSON.stringify(fleet ?? (vehicle ? [{ ...vehicle, id: 'one' }] : []))
  useEffect(() => {
    if (!ready) return
    const list = JSON.parse(shown) as (Vehicle & { id: string })[]
    cars.current.forEach((x, id) => { if (!list.some((v) => v.id === id && v.kind === x.kind)) { cancelAnimationFrame(x.frame); x.marker.remove(); cars.current.delete(id) } })
    for (const v of list) {
      let x = cars.current.get(v.id)
      if (!x) {
        const e = element('map-vehicle', vehicleShape(v.kind))
        e.setAttribute('role', 'img')
        x = { marker: new ready.lib.Marker({ element: e, rotationAlignment: 'map' }).setLngLat([v.lng, v.lat]).setRotation(v.heading ?? 0).addTo(ready.map), kind: v.kind, frame: 0, turned: v.heading ?? 0, to: '' }
        cars.current.set(v.id, x)
      }
      const box = x.marker.getElement(), to = `${v.lat},${v.lng},${v.heading}`
      box.setAttribute('aria-label', v.label)
      box.dataset.stale = String(!!v.stale)
      box.dataset.at = `${v.lat},${v.lng}`
      if (x.to !== to) { x.to = to; glide(x, v) }
    }
  }, [ready, shown])

  useEffect(() => {
    if (!ready || !places) return
    const { lib, map } = ready
    const made = places.map((p) => {
      const e = element('map-flag', FLAG)
      e.setAttribute('role', 'img')
      e.setAttribute('aria-label', p.label)
      return new lib.Marker({ element: e, anchor: 'center' }).setLngLat([p.lng, p.lat]).addTo(map)
    })
    return () => made.forEach((m) => m.remove())
  }, [ready, places])

  useEffect(() => {
    if (!ready || !styled) return
    const { map } = ready
    const paint = getComputedStyle(document.documentElement)
    const leg = route ? decodePolyline(route) : []
    const coordinates = [...(lat !== undefined && lng !== undefined ? ahead(leg, { lat, lng }) : leg), ...(routeAfter ? decodePolyline(routeAfter) : [])]
    const data = { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates } }
    const source = map.getSource<import('maplibre-gl').GeoJSONSource>('route')
    if (source) { source.setData(data); return }
    map.addSource('route', { type: 'geojson', data })
    const layout = { 'line-cap': 'round' as const, 'line-join': 'round' as const }
    map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout, paint: { 'line-color': paint.getPropertyValue('--panel').trim(), 'line-width': 10 } })
    map.addLayer({ id: 'route', type: 'line', source: 'route', layout, paint: { 'line-color': paint.getPropertyValue('--sign').trim(), 'line-width': 6 } })
  }, [ready, styled, route, routeAfter, lat, lng])

  useEffect(() => {
    if (!ready || !styled) return
    const { map } = ready
    const k = (radius ?? 0) / 111320, ring = Array.from({ length: 65 }, (_, i) => [pin.lng + k * Math.cos(i * Math.PI / 32) / Math.cos(pin.lat * Math.PI / 180), pin.lat + k * Math.sin(i * Math.PI / 32)])
    const data = { type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: radius ? [ring] : [] } }
    const source = map.getSource<import('maplibre-gl').GeoJSONSource>('unsure')
    if (source) { source.setData(data); return }
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim()
    map.addSource('unsure', { type: 'geojson', data })
    map.addLayer({ id: 'unsure', type: 'fill', source: 'unsure', paint: { 'fill-color': ink, 'fill-opacity': 0.08 } })
    map.addLayer({ id: 'unsure-edge', type: 'line', source: 'unsure', paint: { 'line-color': ink, 'line-width': 1.5, 'line-dasharray': [3, 3] } })
  }, [ready, styled, radius, pin.lat, pin.lng])

  // Offsets, not padding: MapLibre remembers padding and adds it to the next fitBounds, which then has no room left.
  // Keep what matters in the part of the map the sheet leaves free.
  const moving = lat !== undefined, many = fleet?.length ?? 0, overview = !!fleet
  useEffect(() => {
    if (!ready || away || follow) return
    const { lib, map } = ready
    const animate = !still()
    const size = map.getContainer().clientHeight
    const bottom = Math.min(covered, size * 0.6)
    const watching = !latest.current.onPin && (stops?.length || moving || overview) // a trip in progress: show who is coming as well
    if (route || destination || watching) {
      const b = new lib.LngLatBounds()
      if (!bare || !(many || places?.length)) b.extend([pin.lng, pin.lat])
      if (destination) b.extend([destination.lng, destination.lat])
      if (route) decodePolyline(route).forEach((p) => b.extend(p))
      if (watching) stops?.forEach((s) => b.extend([s.lng, s.lat]))
      cars.current.forEach((x) => b.extend(x.marker.getLngLat()))
      places?.forEach((p) => b.extend([p.lng, p.lat]))
      map.fitBounds(b, { padding: { top: 90, bottom: bottom + 30, left: 50, right: 70 }, maxZoom: 16, animate })
    } else if (radius) {
      const k = radius / 111320, w = k / Math.cos(pin.lat * Math.PI / 180)
      map.fitBounds([[pin.lng - w, pin.lat - k], [pin.lng + w, pin.lat + k]], { padding: { top: 60, bottom: bottom + 20, left: 20, right: 20 }, maxZoom: 16, animate })
    } else {
      map.easeTo({ center: [pin.lng, pin.lat], zoom: Math.max(map.getZoom(), 15), offset: [0, (40 - bottom) / 2], animate })
    }
  }, [ready, pin.lat, pin.lng, radius, route, destination, covered, stops, moving, many, overview, places, bare, away, follow])

  // Following: the vehicle stays in view. Watching: move only when it is about to leave the free part of the map.
  useEffect(() => {
    if (!ready || away || lat === undefined || lng === undefined) return
    const { lib, map } = ready
    const { clientHeight: h, clientWidth: w } = map.getContainer()
    const bottom = Math.min(covered, h * 0.6)
    if (follow) { map.easeTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 16), offset: [0, (100 - bottom) / 2], duration: still() ? 0 : 1500 }); return }
    if (map.isMoving()) return
    const p = map.project([lng, lat])
    if (p.x > 30 && p.x < w - 30 && p.y > 60 && p.y < h - bottom - 20) return
    const { pin: at } = latest.current
    map.fitBounds(new lib.LngLatBounds([at.lng, at.lat], [at.lng, at.lat]).extend([lng, lat]), { padding: { top: 90, bottom: bottom + 30, left: 50, right: 70 }, maxZoom: 16, animate: !still() })
  }, [ready, lat, lng, away, follow, covered])

  return (
    <div className={`map isolate bg-fill ${className}`}>
      <div ref={box} className="h-full w-full" />
      {away && (moving || fleet) && <button type="button" className="absolute top-32 right-3 z-1 min-h-12 rounded-lg border border-line bg-panel px-4 font-semibold shadow" onClick={() => setAway(false)}>{t.track.recentre}</button>}
      {failed && <p role="alert" className="absolute inset-x-4 top-4 rounded-lg bg-panel p-4">{t.map.failed}</p>}
    </div>
  )
}
