'use client'
import { useCallback, useState } from 'react'
import { Button, Problem } from '@/components/ui'
import { api } from '@/lib/api'
import { CITY, type Place, type Point } from '@/lib/geo'
import { t } from '@/lib/i18n'
import { MapView } from './map-view'
import { PlaceSearch } from './place-search'
import { ROUGH, USELESS, useLocate, type Fix } from './use-locate'

/** Sets a fixed place: GPS, search, or a pin on the map. */
export function LocationPicker({ value, onChange }: { value?: Point; onChange: (p: Point) => void }) {
  const [named, setNamed] = useState<Place>()
  const [area, setArea] = useState<Fix>() // a rough reading only moves the map
  const choose = useCallback((p: Point) => {
    onChange({ lat: p.lat, lng: p.lng })
    setNamed(undefined); setArea(undefined)
    api<Place>('GET', `/v1/reverse-geocode?lat=${p.lat}&lng=${p.lng}`, undefined, false).then(setNamed, (e) => setNamed({ ...p, name: e.message }))
  }, [onChange])
  const found = useCallback((p: Fix) => { if (p.accuracy > ROUGH) setArea(p); else choose(p) }, [choose])
  const { busy, problem, locate, stop } = useLocate(found)
  const pick = useCallback((p: Point) => { stop(); choose(p) }, [stop, choose])
  const near = area && area.accuracy <= USELESS ? area : undefined
  return (
    <div className="grid gap-3">
      <Button tone="plain" busy={busy} onClick={locate}>{busy ? `${t.map.locating}…` : t.map.locate}</Button>
      {problem && <Problem message={problem} />}
      {area && <p role="alert" className="rounded-lg bg-fill p-4">{area.accuracy > USELESS ? `${t.map.useless(area.accuracy)} ${t.map.improve}` : t.map.rough(area.accuracy)}</p>}
      <PlaceSearch label={t.map.search} near={value ?? CITY} onPick={pick} />
      <MapView pin={near ?? value ?? CITY} radius={near?.accuracy} onPin={pick} className="relative h-72 overflow-hidden rounded-xl" />
      <p role="status" className="min-h-6 text-base">{value ? named?.name ?? '' : t.map.placePin}</p>
    </div>
  )
}
