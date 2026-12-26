'use client'
import Link from 'next/link'
import { useEffect } from 'react'
import type { Me } from '@/lib/api'
import { t } from '@/lib/i18n'
import { useLive } from '@/lib/live'
import { keepPush } from '@/lib/push'
import { useChannel } from '@/lib/realtime'

export function Bell({ me }: { me: Me }) {
  const { data, load } = useLive<{ unread: number }>('/v1/notifications', 60000)
  useChannel(`user:${me.id}`, (event) => { if (event === 'notification') load() })
  useEffect(() => { keepPush().catch(() => {}) }, [me.id])
  const n = data?.unread ?? 0
  return (
    <Link href="/notifications" aria-label={t.notes.open(n)} className="relative inline-flex size-12 items-center justify-center">
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4zM10 21.500h4" /></svg>
      {n > 0 && <span aria-hidden="true" className="absolute top-0.5 right-0 min-w-6 rounded-full bg-cap px-1 text-center text-sm leading-6 font-bold text-on-cap">{n > 99 ? '99+' : n}</span>}
      <span role="status" className="sr-only">{n > 0 && t.notes.open(n)}</span>
    </Link>
  )
}
