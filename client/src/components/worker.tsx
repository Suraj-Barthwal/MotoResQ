'use client'
import { useEffect } from 'react'

/** Starts the service worker, which shows push messages and the offline page. Everything works without it. */
export function Worker() {
  useEffect(() => { navigator.serviceWorker?.register('/sw.js', { updateViaCache: 'none' }).catch(() => {}) }, [])
  return null
}
