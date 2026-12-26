'use client'
import { useCallback, useEffect, useState } from 'react'

let audio: AudioContext | undefined
function ring() {
  if (audio?.state !== 'running') return
  for (const [i, hz] of [880, 1175, 880, 1175].entries()) {
    const tone = audio.createOscillator(), level = audio.createGain(), from = audio.currentTime + i * 0.18
    tone.frequency.value = hz
    level.gain.setValueAtTime(0.0001, from)
    level.gain.exponentialRampToValueAtTime(0.5, from + 0.02)
    level.gain.exponentialRampToValueAtTime(0.0001, from + 0.17)
    tone.connect(level).connect(audio.destination)
    tone.start(from); tone.stop(from + 0.18)
  }
  navigator.vibrate?.([200, 100, 200])
}

/** Rings while `ringing`. Browsers stay silent until the person has touched the page, so `ready` says whether it can be heard. */
export function useChime(ringing: boolean) {
  const [ready, setReady] = useState(false)
  const unlock = useCallback(async () => {
    audio ??= new AudioContext()
    if (audio.state !== 'running') await audio.resume()
    setReady(audio.state === 'running')
  }, [])
  useEffect(() => {
    const go = () => { unlock().catch(() => {}) }
    addEventListener('pointerdown', go, { once: true })
    addEventListener('keydown', go, { once: true })
    return () => { removeEventListener('pointerdown', go); removeEventListener('keydown', go) }
  }, [unlock])
  useEffect(() => {
    if (!ringing) return
    ring()
    const timer = setInterval(ring, 2500)
    return () => clearInterval(timer)
  }, [ringing, ready])
  return { ready, unlock }
}
