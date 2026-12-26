'use client'
import { useSecondsLeft } from '@/lib/live'
import { t } from '@/lib/i18n'

/** A shrinking bar with the seconds in words. Announced once, not every second. */
export function Countdown({ seconds, at, of = 30 }: { seconds: number; at: number; of?: number }) {
  const left = useSecondsLeft(seconds, at)
  return (
    <div role="timer" aria-live="off">
      <p className="mb-1 text-lg"><strong className="text-2xl tabular-nums">{left}</strong> {t.trip.secondsLeft}</p>
      <div className="h-3 overflow-hidden rounded-full bg-line"><div className="h-full origin-left bg-cap transition-transform duration-300" style={{ transform: `scaleX(${Math.min(1, left / of)})` }} /></div>
    </div>
  )
}
