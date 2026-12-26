'use client'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { useEffect, useRef, useState } from 'react'
import { supabase } from './supabase/client'

type Hear = (event: string, payload: Record<string, unknown>) => void
type Room = { channel?: RealtimeChannel; people: Set<{ hear: Hear; up: (on: boolean) => void }>; up: boolean; closed: boolean }
const rooms = new Map<string, Room>()

/** Several components may listen to one private channel; it is joined once and left when the last one goes. */
function join(topic: string) {
  const room: Room = { people: new Set(), up: false, closed: false }
  rooms.set(topic, room)
  const client = supabase()
  client.realtime.setAuth().then(() => {
    if (room.closed) return
    room.channel = client.channel(topic, { config: { private: true } })
      .on('broadcast', { event: '*' }, (m) => room.people.forEach((p) => p.hear(m.event, m.payload ?? {})))
      .subscribe((status) => { // the library joins again by itself after a lost connection
        room.up = status === 'SUBSCRIBED'
        room.people.forEach((p) => p.up(room.up))
      })
  }).catch(() => {}) // the screens keep asking the server instead
  return room
}

/** Calls `hear` for every live update on a private channel. Returns whether updates are arriving, so a screen knows how often to ask by itself. */
export function useChannel(topic: string | undefined, hear: Hear) {
  const [up, setUp] = useState(false)
  const latest = useRef(hear)
  useEffect(() => { latest.current = hear })
  useEffect(() => {
    if (!topic) return
    const room = rooms.get(topic) ?? join(topic)
    const me = { hear: (e: string, p: Record<string, unknown>) => latest.current(e, p), up: setUp }
    room.people.add(me)
    const timer = setTimeout(() => setUp(room.up), 0)
    return () => {
      clearTimeout(timer)
      room.people.delete(me)
      setTimeout(() => { // moving between pages joins again at once, so do not hang up straight away
        if (room.people.size || room.closed) return
        room.closed = true
        rooms.delete(topic)
        if (room.channel) supabase().removeChannel(room.channel)
      }, 1000)
    }
  }, [topic])
  return up
}
