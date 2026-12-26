'use client'
import { useCallback, useEffect, useState } from 'react'
import { Button, Field, Loading, Problem } from '@/components/ui'
import { api, ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'

type Values = { commission_bps: number; offer_seconds: number; search_seconds: number; search_radii_m: number[]; cancel_fee_paise: number; cancel_grace_seconds: number }

export function Settings() {
  const [v, setV] = useState<Values>()
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const load = useCallback(() => api<Values>('GET', '/v1/admin/settings').then((x) => { setV(x); setError(undefined) }, setError), [])
  useEffect(() => { load() }, [load])
  if (!v) return error ? <Problem message={error.message} onRetry={load} /> : <Loading />
  const w = t.ops.settings, bad = error?.fields ?? {}
  return (
    <form className="grid max-w-xl gap-5" onChange={() => setSaved(false)} onSubmit={async (e) => {
      e.preventDefault()
      const f = new FormData(e.currentTarget), n = (k: string) => Number(f.get(k))
      setBusy(true); setError(undefined)
      try {
        setV(await api<Values>('PUT', '/v1/admin/settings', {
          commission_bps: Math.round(n('commission') * 100), offer_seconds: n('offer'), search_seconds: n('search'), cancel_fee_paise: Math.round(n('fee') * 100), cancel_grace_seconds: n('grace'),
          search_radii_m: String(f.get('radii')).split(',').map((x) => Math.round(Number(x) * 1000)),
        }))
        setSaved(true)
      } catch (x) { setError(x as ApiError) }
      setBusy(false)
    }}>
      <p className="text-soft">{t.ops.settingsNote}</p>
      <Field label={w.commission_bps} name="commission" type="number" min={0} max={50} step="0.01" required defaultValue={v.commission_bps / 100} error={bad.commission_bps} />
      <Field label={w.offer_seconds} name="offer" type="number" min={10} max={120} required defaultValue={v.offer_seconds} error={bad.offer_seconds} />
      <Field label={w.search_seconds} name="search" type="number" min={60} max={1800} required defaultValue={v.search_seconds} error={bad.search_seconds} />
      <Field label={w.search_radii_m} hint={t.ops.radiiHint} name="radii" inputMode="decimal" required defaultValue={v.search_radii_m.map((x) => x / 1000).join(', ')} error={bad.search_radii_m} />
      <Field label={w.cancel_fee_paise} name="fee" type="number" min={0} max={1000} step="0.01" required defaultValue={v.cancel_fee_paise / 100} error={bad.cancel_fee_paise} />
      <Field label={w.cancel_grace_seconds} name="grace" type="number" min={0} max={1800} required defaultValue={v.cancel_grace_seconds} error={bad.cancel_grace_seconds} />
      {error && !Object.keys(bad).length && <Problem message={error.message} />}
      <div className="flex items-center gap-4"><Button type="submit" busy={busy}>{t.account.save}</Button><span role="status">{saved && t.account.saved}</span></div>
    </form>
  )
}
