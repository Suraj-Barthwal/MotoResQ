'use client'
import { Button, Problem } from '@/components/ui'
import { rupees, type Service } from '@/lib/api'
import { distance, minutes, type Nearby } from '@/lib/geo'
import { t } from '@/lib/i18n'

type Props = {
  list?: Nearby[]; error?: string; chosen?: Nearby; onChoose: (id: string) => void
  item?: Service['items'][number]; quantity: number; onRetry: () => void
}
export function Providers({ list, error, chosen, onChoose, item, quantity, onRetry }: Props) {
  if (error) return <Problem message={error} onRetry={onRetry} />
  if (!list) return (
    <div role="status">
      <p className="mb-3 text-lg text-soft">{t.find.looking}…</p>
      {[0, 1, 2].map((i) => <div key={i} className="mb-3 h-24 animate-pulse rounded-xl bg-fill" />)}
    </div>
  )
  if (!list.length) return (
    <div role="status" className="rounded-xl border border-line bg-panel p-4">
      <p className="mb-1 text-xl font-bold">{t.find.none}</p>
      <p className="mb-3">{t.find.noneBody}</p>
      <Button tone="plain" onClick={onRetry}>{t.retry}</Button>
    </div>
  )
  return (
    <fieldset>
      <legend className="mb-4 text-3xl font-bold tracking-tight lg:text-4xl">{t.find.choose}</legend>
      {list.map((p) => {
        const on = p.id === chosen?.id
        const q = p.quote
        return (
          <div key={p.id} className={`mb-3 rounded-xl border-2 transition-colors has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink ${on ? 'border-ink bg-panel' : 'border-transparent bg-fill hover:bg-line'}`}>
            <label className="flex min-h-20 cursor-pointer items-center gap-4 p-4">
              <input type="radio" name="provider" className="sr-only" checked={on} onChange={() => onChoose(p.id)} aria-describedby={`${p.id}-more`} />
              <span className="min-w-0 flex-1">
                <strong className="block text-xl leading-tight font-bold">{p.name}</strong>
                <span className="block text-lg font-medium">{t.find.away(minutes(p.eta_seconds))}</span>
                <span id={`${p.id}-more`} className="text-base text-soft">{distance(p.distance_m)}, {p.rating === null ? t.find.unrated : t.find.rated(p.rating, p.rating_count)}</span>
              </span>
              <span className="shrink-0 text-right"><strong className="block text-2xl font-bold">{rupees(q.total_paise)}</strong>{p.recommended && <span className="mt-1 inline-block rounded-full bg-sign px-3 text-base font-semibold text-on-sign">{t.find.best}</span>}</span>
            </label>
            {on && (
              <dl className="mx-4 grid grid-cols-[1fr_auto] gap-y-1 border-t border-line py-3 text-base">
                <dt>{t.find.base}</dt><dd className="text-right">{rupees(q.base_paise)}</dd>
                <dt>{t.find.travel} ({distance(q.distance_m)})</dt><dd className="text-right">{rupees(q.distance_paise)}</dd>
                {item && <><dt>{item.name}, {t.find.litres(quantity)}</dt><dd className="text-right">{rupees(q.items_paise)}</dd></>}
                <dt className="font-bold">{t.find.total}</dt><dd className="text-right font-bold">{rupees(q.total_paise)}</dd>
              </dl>
            )}
          </div>
        )
      })}
    </fieldset>
  )
}
