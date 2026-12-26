'use client'
import { useState } from 'react'
import { useList } from '@/components/lists'
import { Button, buttonClass, Field, Loading, Problem } from '@/components/ui'
import { api, type ApiError, type Doc } from '@/lib/api'
import { t } from '@/lib/i18n'
import { Actions } from './actions'

const link = 'min-h-12 font-semibold underline'

/** The provider's documents, opened on request because each opening makes private links. */
export function Papers({ id, name, count, waiting }: { id: string; name: string; count: number; waiting: number }) {
  const [open, setOpen] = useState(false)
  if (!count) return <p className="font-medium">{t.ops.noDocs}</p>
  return (
    <div>
      <button aria-expanded={open} className={link} onClick={() => setOpen(!open)}>{t.ops.docs(count)}{waiting > 0 && `, ${t.ops.toCheck(waiting)}`}<span className="sr-only">: {name}</span></button>
      {open && <List id={id} />}
    </div>
  )
}
function List({ id }: { id: string }) {
  const { rows, error, reload } = useList<Doc>(`/v1/admin/providers/${id}/documents`, 'documents')
  if (!rows) return error ? <Problem message={error.message} onRetry={reload} /> : <Loading />
  return (
    <ul className="rounded-xl border border-line bg-panel px-4">{rows.map((d) => {
      const kind = t.docs.kinds[d.kind as keyof typeof t.docs.kinds], decide = (decision: string, note?: string) => api('POST', `/v1/admin/documents/${d.id}/review`, { decision, ...(note ? { note } : {}) })
      return (
        <li key={d.id} className="grid gap-3 border-b border-line py-3 last:border-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span><strong className="block">{kind}</strong>{t.docs.status[d.status]}{d.note && `: ${d.note}`}</span>
            {d.link ? <a href={d.link} target="_blank" rel="noreferrer" className={buttonClass('plain')}>{t.docs.open}<span className="sr-only"> {kind}</span></a> : <span className="text-danger">{t.docs.cannotOpen}</span>}
          </div>
          <Actions label={t.docs.note} subject={kind} onDone={reload}
            plain={d.status !== 'accepted' ? { text: t.docs.accept, go: () => decide('accept') } : undefined}
            reasoned={d.status !== 'rejected' ? { text: t.docs.reject, go: (note) => decide('reject', note) } : undefined} />
        </li>
      )
    })}</ul>
  )
}

export function Rate({ id, name, bps, onDone }: { id: string; name: string; bps: number | null; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError>()
  if (!open) return <button className={link} onClick={() => setOpen(true)}>{bps === null ? t.ops.standard : t.ops.own(`${bps / 100}%`)}<span className="sr-only">: {name}</span></button>
  return (
    <form className="my-2 grid max-w-sm gap-3" onSubmit={async (e) => {
      e.preventDefault()
      const v = String(new FormData(e.currentTarget).get('rate')).trim()
      setBusy(true); setError(undefined)
      try { await api('PUT', `/v1/admin/providers/${id}/commission`, { commission_bps: v ? Math.round(Number(v) * 100) : null }); setOpen(false); onDone() } catch (x) { setError(x as ApiError) }
      setBusy(false)
    }}>
      <Field label={t.ops.rateField} hint={t.ops.rateHint} name="rate" type="number" inputMode="decimal" min={0} max={50} step="0.01" defaultValue={bps === null ? '' : bps / 100} autoFocus error={error?.fields.commission_bps} />
      {error && <Problem message={error.message} />}
      <div className="flex gap-3"><Button type="submit" busy={busy}>{t.account.save}</Button><Button tone="plain" onClick={() => setOpen(false)}>{t.cancel}</Button></div>
    </form>
  )
}
