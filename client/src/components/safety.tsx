'use client'
import { useRef, useState } from 'react'
import { api, type ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'
import type { Trip } from '@/lib/trip'
import { Button, buttonClass, Problem } from './ui'

/** A link for someone at home. */
export function ShareTrip({ trip }: { trip: Trip }) {
  const [link, setLink] = useState('')
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (go: () => Promise<void>) => {
    setBusy(true); setProblem(''); setNote('')
    try { await go() } catch (e) { setProblem((e as ApiError).message) }
    setBusy(false)
  }
  const share = () => run(async () => {
    const url = link || (await api<{ url: string }>('POST', `/v1/trips/${trip.id}/share`, {})).url
    setLink(url)
    if (navigator.share) {
      try { await navigator.share({ title: t.share.title, text: t.share.text, url }); return } catch (e) { if ((e as Error).name === 'AbortError') return }
    }
    try { await navigator.clipboard.writeText(url); setNote(t.share.copied) } catch { setNote(t.share.copyYourself) }
  })
  const stop = () => run(async () => { await api('DELETE', `/v1/trips/${trip.id}/share`); setLink(''); setNote(t.share.stopped) })
  return (
    <div className="grid gap-2">
      <Button tone="plain" className="w-full" busy={busy} onClick={share}>{t.share.button}</Button>
      {link && <><input readOnly aria-label={t.share.link} value={link} onFocus={(e) => e.target.select()} className="min-h-12 w-full rounded-lg border border-transparent bg-fill px-3 text-base text-ink" />
        <button type="button" className="min-h-12 font-semibold underline" onClick={stop}>{t.share.stop}</button></>}
      <p role="status" className="text-base text-soft empty:hidden">{note}</p>
      {problem && <Problem message={problem} />}
    </div>
  )
}

/** Always in reach on the map. Nothing here says that anyone official has been told, because nobody has. */
export function Sos({ trip }: { trip: Trip }) {
  const box = useRef<HTMLDialogElement>(null)
  return (
    <section aria-label={t.sos.section}>
      <button type="button" className="absolute top-9 left-3 z-1 lg:top-14 lg:left-[31rem] min-h-14 rounded-lg border-2 border-white bg-call px-6 text-xl font-bold tracking-tight text-white shadow-lg" onClick={() => box.current?.showModal()}>{t.sos.button}</button>
      <dialog ref={box} aria-labelledby="sos" className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-2xl border-4 border-call bg-panel p-5 text-ink backdrop:bg-black/70">
        <h2 id="sos" className="mb-3 text-3xl font-bold tracking-tight">{t.sos.title}</h2>
        <div className="grid gap-3">
          {[['112', t.home.call112], ['108', t.home.call108]].map(([n, what]) => <a key={n} href={`tel:${n}`} className="flex min-h-16 items-center justify-center gap-3 rounded-lg bg-call text-white"><strong className="text-4xl">{n}</strong><span className="text-lg">{what}</span></a>)}
          <div className="rounded-lg bg-fill p-3">
            <p className="font-semibold">{t.sos.tell}</p>
            <p className="text-xl">{trip.address}</p>
            {trip.lat != null && trip.lng != null && <p className="text-lg tabular-nums">{trip.lat.toFixed(5)}, {trip.lng.toFixed(5)}</p>}
            {trip.driver?.plate && <p className="mt-1 text-lg">{t.sos.plate} <strong>{trip.driver.plate}</strong></p>}
          </div>
          <p className="text-base">{t.sos.honest}</p>
          <button type="button" className={buttonClass('plain')} onClick={() => box.current?.close()}>{t.sos.close}</button>
        </div>
      </dialog>
    </section>
  )
}
