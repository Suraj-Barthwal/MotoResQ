'use client'
import Image from 'next/image'
import { useEffect, useRef, useState } from 'react'
import { api, type ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'
import { upload, type Bucket } from '@/lib/photo'
import type { Trip } from '@/lib/trip'
import { Button, Problem } from './ui'

/** Takes or chooses one picture, uploads it, then hands over its path. */
export function PhotoButton({ label, bucket = 'trip-photos', camera, onPath }: { label: string; bucket?: Bucket; camera?: boolean; onPath: (path: string) => Promise<void> | void }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const send = async (file?: File) => {
    if (!file) return
    setBusy(true); setProblem('')
    try { await onPath(await upload(bucket, file)) } catch (e) { setProblem((e as ApiError).message) }
    setBusy(false)
  }
  return (
    <div className="grid gap-2">
      <input ref={input} type="file" accept={bucket === 'provider-documents' ? 'image/*,application/pdf' : 'image/*'} capture={camera ? 'environment' : undefined} className="hidden" aria-label={label} tabIndex={-1}
        onChange={(e) => { send(e.target.files?.[0]); e.target.value = '' }} />
      <Button tone="plain" busy={busy} onClick={() => input.current?.click()}>{busy ? `${t.photo.sending}…` : label}</Button>
      {problem && <Problem message={problem} />}
    </div>
  )
}

export type Links = { problem: string | null; proof: string | null; driver: string | null }
/** Links to a trip's private photos. They last ten minutes, so they are asked for again before that. */
export function usePhotos(id: string | undefined, has: Trip['photos'] | undefined): Links {
  const [links, setLinks] = useState<Links & { id: string }>()
  const key = has && (has.problem || has.proof || has.driver) ? JSON.stringify(has) : ''
  useEffect(() => {
    if (!id || !key) return
    const get = () => { api<Links>('GET', `/v1/trips/${id}/photos`).then((l) => setLinks({ ...l, id }), () => {}) }
    const first = setTimeout(get, 0), timer = setInterval(get, 8 * 60000)
    return () => { clearTimeout(first); clearInterval(timer) }
  }, [id, key])
  return links?.id === id && links ? links : { problem: null, proof: null, driver: null }
}

export function Photo({ src, alt, className = '' }: { src: string; alt: string; className?: string }) {
  return <Image src={src} alt={alt} width={800} height={600} unoptimized className={`h-auto w-full rounded-lg object-cover ${className}`} />
}
