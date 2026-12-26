'use client'
import { useState } from 'react'
import { Button, Field, Panel, Problem } from '@/components/ui'
import { api, ApiError, rupees, type Catalogue } from '@/lib/api'
import { t } from '@/lib/i18n'

const shown = (paise: number | null) => paise === null ? '' : String(paise / 100)
const paise = (v: FormDataEntryValue | null) => String(v ?? '').trim() === '' ? null : Math.round(Number(v) * 100)

export function Prices({ list, onSaved }: { list: Catalogue; onSaved: (c: Catalogue) => void }) {
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const money = { type: 'number', min: 0, step: '0.01', inputMode: 'decimal' as const }
  return (
    <Panel title={t.work.prices}>
      <p className="mb-4 text-soft">{t.work.rupeesHint}</p>
      <form className="grid gap-6" onChange={() => setSaved(false)} onSubmit={async (e) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        setBusy(true); setError(undefined)
        try {
          onSaved(await api<Catalogue>('PUT', '/v1/provider/catalogue', {
            services: list.services.map((s) => ({ id: s.id, base_paise: paise(f.get(`${s.id}.base`)), per_km_paise: paise(f.get(`${s.id}.km`)) })),
            items: list.items.map((i) => ({ id: i.id, price_paise: paise(f.get(`${i.id}.price`)), stock: Number(f.get(`${i.id}.stock`)) })),
          }))
          setSaved(true)
        } catch (x) { setError(x as ApiError) }
        setBusy(false)
      }}>
        {list.items.map((i) => (
          <fieldset key={i.id}>
            <legend className="mb-2 text-xl font-bold">{i.name}</legend>
            <div className="grid grid-cols-2 gap-4">
              <Field label={t.work.stock(i.unit)} name={`${i.id}.stock`} {...money} required defaultValue={i.stock} error={error?.fields[`${i.id}.stock`]} />
              <Field label={t.work.price(i.unit)} name={`${i.id}.price`} {...money} defaultValue={shown(i.price_paise)} hint={t.work.standard(rupees(i.standard_price_paise))} error={error?.fields[`${i.id}.price_paise`]} />
            </div>
          </fieldset>
        ))}
        {list.services.map((s) => (
          <fieldset key={s.id}>
            <legend className="mb-2 text-xl font-bold">{s.name}</legend>
            <div className="grid grid-cols-2 gap-4">
              <Field label={t.work.base} name={`${s.id}.base`} {...money} defaultValue={shown(s.base_paise)} hint={t.work.standard(rupees(s.standard_base_paise))} error={error?.fields[`${s.id}.base_paise`]} />
              <Field label={t.work.perKm} name={`${s.id}.km`} {...money} defaultValue={shown(s.per_km_paise)} hint={t.work.standard(rupees(s.standard_per_km_paise))} error={error?.fields[`${s.id}.per_km_paise`]} />
            </div>
          </fieldset>
        ))}
        {error && <Problem message={error.message} />}
        <div className="flex items-center gap-4"><Button type="submit" busy={busy}>{t.account.save}</Button><span role="status">{saved && t.account.saved}</span></div>
      </form>
    </Panel>
  )
}
