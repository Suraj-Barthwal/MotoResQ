'use client'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '@/lib/api'
import { useStored } from '@/lib/browser-state'
import { t } from '@/lib/i18n'
import { useLive } from '@/lib/live'
import { useChannel } from '@/lib/realtime'
import { clock, type Message } from '@/lib/trip'
import { Button } from './ui'

type Draft = { body: string; client_id: string; failed: boolean }

/** Messages between the people on one trip. Closed until someone opens it; the button says how many are unread. */
export function Chat({ trip, topic, as, name, quick }: { trip: string; topic: string; as: Message['from']; name: string; quick: string[] }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [read, setRead] = useStored(`read:${trip}`, 0)
  const list = useRef<HTMLUListElement>(null)
  const [up, setUp] = useState(false)
  const { data, load } = useLive<{ messages: Message[] }>(`/v1/trips/${trip}/messages`, up ? 30000 : 4000)
  const isUp = useChannel(topic, (event, p) => { if (event === 'message' && p.trip_id === trip) load() })
  if (up !== isUp) setUp(isUp)
  const messages = data?.messages ?? []
  const theirs = messages.filter((m) => m.from !== as).length
  const unread = Math.max(0, theirs - read)
  const waiting = drafts.filter((d) => !messages.some((m) => m.client_id === d.client_id))
  useEffect(() => {
    if (!open) return
    if (theirs > read) setRead(theirs)
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [open, theirs, read, setRead, messages.length, waiting.length])

  const send = async (body: string, client_id: string = crypto.randomUUID()) => {
    setDrafts((d) => [...d.filter((x) => x.client_id !== client_id), { body, client_id, failed: false }])
    try {
      await api('POST', `/v1/trips/${trip}/messages`, { body, client_id })
      await load()
    } catch (e) {
      // Sent again with the same id, a message that did arrive is not repeated.
      if (e instanceof ApiError) setDrafts((d) => d.map((x) => x.client_id === client_id ? { ...x, failed: true } : x))
    }
  }
  return (
    <section aria-label={t.chat.title}>
      <Button tone={unread ? 'main' : 'plain'} className="w-full" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? t.chat.close : t.chat.open(name)}{!open && unread > 0 && <span className="rounded-full bg-cap px-3 text-on-cap">{t.chat.unread(unread)}</span>}
      </Button>
      <p role="status" className="sr-only">{!open && unread > 0 ? `${t.chat.unread(unread)}: ${messages.filter((m) => m.from !== as).at(-1)?.body}` : ''}</p>
      {open && (
        <div className="mt-3 rounded-xl border border-line bg-panel p-3">
          <ul ref={list} role="log" aria-label={t.chat.title} tabIndex={0} className="grid max-h-72 content-start gap-2 overflow-y-auto">
            {!messages.length && !waiting.length && <li className="text-soft">{t.chat.empty}</li>}
            {messages.map((m) => (
              <li key={m.id} className={`max-w-[85%] rounded-xl px-3 py-2 ${m.from === as ? 'justify-self-end bg-sign text-on-sign' : 'justify-self-start bg-fill'}`}>
                {m.from !== as && <span className="sr-only">{t.chat.from[m.from]}: </span>}
                <span className="text-lg break-words whitespace-pre-wrap">{m.body}</span>
                <time dateTime={m.created_at} className="ml-2 text-base opacity-80">{clock(m.created_at)}</time>
              </li>
            ))}
            {waiting.map((d) => (
              <li key={d.client_id} className="max-w-[85%] justify-self-end rounded-xl border border-field px-3 py-2">
                <span className="text-lg break-words">{d.body}</span>
                {d.failed ? <button type="button" className="ml-2 min-h-12 font-semibold text-danger underline" onClick={() => send(d.body, d.client_id)}>{t.chat.retry}</button> : <span className="ml-2 text-soft">{t.chat.sending}…</span>}
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            {quick.map((q) => <button key={q} type="button" className="min-h-12 rounded-full border border-field px-4 text-base" onClick={() => send(q)}>{q}</button>)}
          </div>
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { send(text.trim()); setText('') } }}>
            <input aria-label={t.chat.write} placeholder={t.chat.write} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} autoComplete="off" enterKeyHint="send"
              className="min-h-12 min-w-0 flex-1 rounded-lg border border-transparent bg-fill px-3 text-lg text-ink placeholder:text-soft" />
            <Button type="submit">{t.chat.send}</Button>
          </form>
        </div>
      )}
    </section>
  )
}
