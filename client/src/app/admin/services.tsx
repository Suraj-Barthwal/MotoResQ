'use client'
import { useState } from 'react'
import { useList } from '@/components/lists'
import { Button, Field, Loading, Problem } from '@/components/ui'
import { api, rupees, type ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'

type Item = { id: string; name: string; unit: string; default_price_paise: number; max_quantity: number; active: boolean }
type Row = { id: string; category: 'roadside' | 'emergency'; need: string; name: string; description: string; helpline: string | null; base_paise: number; per_km_paise: number; active: boolean; items: Item[] }
const paise = (v: FormDataEntryValue | null) => Math.round(Number(v) * 100)

export function Services() {
  const { rows, error, reload } = useList<Row>('/v1/admin/services', 'services')
  const [open, setOpen] = useState('')
  if (!rows) return error ? <Problem message={error.message} onRetry={reload} /> : <Loading />
  return (
    <ul className="max-w-3xl">{rows.map((s) => (
      <li key={s.id} className="border-b border-line py-4">
        {open === s.id ? <Edit s={s} onDone={() => { setOpen(''); reload() }} onCancel={() => setOpen('')} /> : (
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold">{s.name}{!s.active && <span className="ml-2 rounded bg-cap px-2 text-base font-semibold text-on-cap">{t.ops.off}</span>}</h2>
              <p>{s.need}. {s.description}</p>
              <p className="text-soft">{s.helpline ? t.ops.emergencyNote : `${rupees(s.base_paise)} + ${rupees(s.per_km_paise)} / ${t.units.km}`}{s.items.filter((i) => i.active).map((i) => `, ${i.name} ${rupees(i.default_price_paise)} / ${i.unit}`).join('')}</p>
            </div>
            <Button tone="plain" aria-label={`${t.ops.edit} ${s.name}`} onClick={() => setOpen(s.id)}>{t.ops.edit}</Button>
          </div>
        )}
      </li>
    ))}</ul>
  )
}

function Edit({ s, onDone, onCancel }: { s: Row; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError>()
  const bad = error?.fields ?? {}, money = { type: 'number', min: 0, step: '0.01', inputMode: 'decimal' as const, required: true }
  const tick = (name: string, on: boolean, label: string) => <label className="flex min-h-12 items-center gap-3 text-lg"><input type="checkbox" name={name} defaultChecked={on} className="size-6 accent-(--sign)" />{label}</label>
  return (
    <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault()
      const f = new FormData(e.currentTarget)
      setBusy(true); setError(undefined)
      try {
        await api('PUT', `/v1/admin/services/${s.id}`, {
          need: f.get('need'), name: f.get('name'), description: f.get('description'), active: s.category === 'emergency' || f.has('active'),
          ...(s.category === 'roadside' ? { base_paise: paise(f.get('base')), per_km_paise: paise(f.get('km')) } : {}),
          items: s.items.map((i) => ({ id: i.id, default_price_paise: paise(f.get(`${i.id}.price`)), max_quantity: Number(f.get(`${i.id}.most`)), active: f.has(`${i.id}.on`) })),
        })
        onDone()
      } catch (x) { setError(x as ApiError); setBusy(false) }
    }}>
      <Field label={t.ops.name} name="name" required minLength={2} maxLength={40} defaultValue={s.name} error={bad.name} />
      <Field label={t.ops.need} name="need" required minLength={2} maxLength={40} defaultValue={s.need} error={bad.need} />
      <Field label={t.ops.description} name="description" required minLength={2} maxLength={120} defaultValue={s.description} error={bad.description} />
      {s.category === 'emergency' ? <p className="text-soft">{t.ops.emergencyNote}</p> : <>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.ops.base} name="base" {...money} defaultValue={s.base_paise / 100} error={bad.base_paise} />
          <Field label={t.ops.perKm} name="km" {...money} defaultValue={s.per_km_paise / 100} error={bad.per_km_paise} />
        </div>
        {s.items.map((i) => (
          <fieldset key={i.id}><legend className="text-lg font-bold">{i.name}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t.ops.price(i.unit)} name={`${i.id}.price`} {...money} defaultValue={i.default_price_paise / 100} error={bad[`${i.id}.default_price_paise`]} />
              <Field label={t.ops.most(i.unit)} name={`${i.id}.most`} type="number" min={1} max={1000} step={1} required defaultValue={i.max_quantity} error={bad[`${i.id}.max_quantity`]} />
            </div>
            {tick(`${i.id}.on`, i.active, t.ops.on)}
          </fieldset>
        ))}
        <p className="text-soft">{t.ops.priceNote}</p>
        {tick('active', s.active, `${s.name}: ${t.ops.on.toLowerCase()}`)}
      </>}
      {error && <Problem message={error.message} />}
      <div className="flex gap-3"><Button type="submit" busy={busy}>{t.account.save}</Button><Button tone="plain" onClick={onCancel}>{t.cancel}</Button></div>
    </form>
  )
}
