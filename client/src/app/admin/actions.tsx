'use client'
import { useState } from 'react'
import { Button, Field, Problem } from '@/components/ui'
import type { ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'

type Act = { text: string; go: (reason: string) => Promise<unknown> }
/** `plain` runs at once, `confirmed` asks first, `reasoned` asks for a reason first. */
export function Actions({ label, subject, plain, confirmed, reasoned, onDone }: { label: string; subject: string; plain?: Act; confirmed?: Act; reasoned?: Act; onDone: () => void }) {
  const [open, setOpen] = useState<Act>()
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const run = async (a: Act, reason = '') => {
    setBusy(true); setError(undefined)
    try { await a.go(reason); setOpen(undefined); onDone() } catch (e) { setError(e as ApiError) }
    setBusy(false)
  }
  return (
    <div className="grid content-start gap-3 md:w-80">
      {open ? (
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); run(open, String(new FormData(e.currentTarget).get('reason') ?? '')) }}>
          {open === reasoned && <Field label={label} name="reason" required minLength={3} maxLength={300} autoFocus error={error?.fields.reason} />}
          <div className="flex gap-3"><Button type="submit" tone="danger" busy={busy}>{t.admin.confirm}: {open.text}</Button><Button tone="plain" onClick={() => setOpen(undefined)}>{t.cancel}</Button></div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-3 md:justify-end">
          {plain && <Button busy={busy} aria-label={`${plain.text} ${subject}`} onClick={() => run(plain)}>{plain.text}</Button>}
          {confirmed && <Button tone="plain" aria-label={`${confirmed.text}: ${subject}`} onClick={() => setOpen(confirmed)}>{confirmed.text}</Button>}
          {reasoned && <Button tone="danger" aria-label={`${reasoned.text} ${subject}`} onClick={() => setOpen(reasoned)}>{reasoned.text}</Button>}
        </div>
      )}
      {error && <Problem message={error.message} />}
    </div>
  )
}
