'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { usePages } from '@/components/lists'
import { Gate } from '@/components/session'
import { Button, Loading, Panel, Problem } from '@/components/ui'
import { api, type Me } from '@/lib/api'
import { t } from '@/lib/i18n'
import { linkOf, say, type Note } from '@/lib/notes'
import { pushState, startPush, stopPush, type PushState } from '@/lib/push'
import { useChannel } from '@/lib/realtime'

export default function Page() {
  return <Gate>{(me) => <Notes me={me} />}</Gate>
}

function Notes({ me }: { me: Me }) {
  const { rows, error, next, busy, more, reload } = usePages<Note>('/v1/notifications?', 'notifications')
  useChannel(`user:${me.id}`, (event) => { if (event === 'notification' && rows && !rows.some((n) => !n.read)) reload() })
  const newest = rows?.[0]
  useEffect(() => {
    // Seen once it is on a visible screen. What was new stays marked until the page is opened again.
    if (!newest || newest.read) return
    const seen = () => { if (document.visibilityState === 'visible') api('POST', '/v1/notifications/read', { up_to: newest.id }).catch(() => {}) }
    seen()
    document.addEventListener('visibilitychange', seen)
    return () => document.removeEventListener('visibilitychange', seen)
  }, [newest])
  const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  return (
    <div className="mx-auto grid max-w-2xl gap-6 pt-4">
      <h1 className="text-4xl font-bold tracking-tight">{t.notes.title}</h1>
      <Device />
      {error && <Problem message={error.message} onRetry={reload} />}
      {!rows && !error && <Loading />}
      {rows?.length === 0 && <p className="text-lg text-soft">{t.notes.none}</p>}
      <ul className="border-t border-line empty:hidden">
        {rows?.map((n) => {
          const [title, body] = say(t.notes, n)
          return (
            <li key={n.id} className="border-b border-line">
              <Link href={linkOf(n)} className="block py-4">
                <span className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <strong className="text-xl">{title}{!n.read && <span className="ml-2 rounded bg-cap px-2 text-base font-semibold text-on-cap">{t.notes.unread}</span>}</strong>
                  <time dateTime={n.created_at} className="text-base text-soft">{when.format(new Date(n.created_at))}</time>
                </span>
                <span className="block break-words">{body}</span>
              </Link>
            </li>
          )
        })}
      </ul>
      {next && <Button tone="plain" busy={busy} onClick={more}>{t.notes.more}</Button>}
    </div>
  )
}

/** Turns push messages on for this browser. The key comes from the server; without one there is nothing to offer. */
function Device() {
  const [state, setState] = useState<PushState>('loading')
  const [key, setKey] = useState<string | null>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    api<{ push_key: string | null }>('GET', '/v1/notifications').then((r) => setKey(r.push_key), () => {})
    const look = () => { pushState().then(setState, () => setState('unsupported')) }
    look()
    addEventListener('focus', look) // back from the browser's settings
    return () => removeEventListener('focus', look)
  }, [])
  if (!key || state === 'loading') return null
  const run = async (go: () => Promise<PushState>) => {
    setBusy(true); setFailed(false)
    try { setState(await go()) } catch { setFailed(true) }
    setBusy(false)
  }
  return (
    <Panel title={t.notes.device}>
      <p role="status" className="mb-4 last:mb-0">{{ on: t.notes.on, off: t.notes.deviceBody, blocked: t.notes.blocked, iphone: t.notes.iphone, unsupported: t.notes.unsupported }[state]}</p>
      {failed && <div className="mb-4"><Problem message={t.notes.failed} /></div>}
      {state === 'off' && <Button busy={busy} onClick={() => run(() => startPush(key))}>{t.notes.turnOn}</Button>}
      {state === 'on' && <Button tone="plain" busy={busy} onClick={() => run(async () => { await stopPush(); return 'off' })}>{t.notes.turnOff}</Button>}
    </Panel>
  )
}
