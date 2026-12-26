'use client'
import { useEffect, useState } from 'react'
import { Loading, Problem } from '@/components/ui'
import { api, rupees, type ApiError } from '@/lib/api'
import { minutes } from '@/lib/geo'
import { t } from '@/lib/i18n'

type Day = { day: string; requests: number; completed: number; revenue_paise: number }
type Metrics = {
  requests: number; open: number; completed: number; cancelled: number; unanswered: number; completion_rate: number | null; acceptance_rate: number | null; average_arrival_seconds: number | null
  revenue_paise: number; cash_revenue_paise: number; paid_paise: number; includes_demo: boolean; days: Day[]; services: { name: string; requests: number; completed: number }[]
}
const indian = (daysAgo: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() - daysAgo * 86400000)
const short = (d: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(d))
const percent = (x: number | null) => x === null ? '–' : `${Math.round(x * 100)}%`

export function Figures() {
  const [span, setSpan] = useState(7)
  const [m, setM] = useState<Metrics>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<ApiError>()
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    api<Metrics>('GET', `/v1/admin/metrics?from=${indian(span - 1)}&to=${indian(0)}`).then((r) => { if (live) { setM(r); setError(undefined); setBusy(false) } }, (e) => { if (live) { setError(e); setBusy(false) } })
    return () => { live = false }
  }, [span, round])
  const w = t.ops.figures, n = t.ops.notes
  const tiles: [string, string, string][] = m ? [
    [w.requests, m.requests.toLocaleString('en-IN'), ''], [w.completion, percent(m.completion_rate), n.completion(m.completed, m.cancelled + m.unanswered)], [w.acceptance, percent(m.acceptance_rate), n.acceptance],
    [w.arrival, m.average_arrival_seconds === null ? '–' : `${minutes(m.average_arrival_seconds)} ${t.units.min}`, n.arrival], [w.revenue, rupees(m.revenue_paise), n.revenue(rupees(m.cash_revenue_paise))], [w.paid, rupees(m.paid_paise), n.paid],
  ] : []
  return (
    <div className="grid gap-8">
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t.ops.period}</legend>
        {[7, 30, 90].map((d) => <label key={d} className="flex min-h-12 cursor-pointer items-center rounded-lg border border-transparent bg-fill px-4 font-semibold has-checked:border-transparent has-checked:bg-sign has-checked:text-on-sign has-focus-visible:outline-3 has-focus-visible:outline-ink">
          <input type="radio" name="span" className="sr-only" checked={span === d} onChange={() => { setSpan(d); setBusy(true) }} />{t.ops.days(d)}</label>)}
      </fieldset>
      {error && <Problem message={error.message} onRetry={() => setRound(round + 1)} />}
      {!m ? !error && <Loading /> : (
        <div aria-busy={busy} className={`grid gap-8 ${busy ? 'opacity-50' : ''}`}>
          {m.includes_demo && <p className="rounded-lg bg-cap p-4 font-medium text-on-cap">{t.ops.demo}</p>}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-7 lg:grid-cols-3">{tiles.map(([k, v, note]) => <div key={k}><dt className="font-medium">{k}</dt><dd className="text-4xl font-bold tracking-tight">{v}</dd>{note && <dd className="text-base text-soft">{note}</dd>}</div>)}</dl>
          <Columns days={m.days} />
          {m.services.length > 0 && <section><h2 className="mb-2 text-2xl font-bold">{t.ops.byService}</h2>
            <Table head={[t.ops.service, w.requests, t.ops.done]} rows={m.services.map((s) => [s.name, s.requests, s.completed])} /></section>}
        </div>
      )}
    </div>
  )
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto"><table className="w-full max-w-2xl">
      <thead><tr>{head.map((h, i) => <th key={h} scope="col" className={`border-b border-field py-2 ${i ? 'pl-4 text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r[0]}>{r.map((c, i) => i ? <td key={i} className="border-b border-line py-2 pl-4 text-right tabular-nums">{c}</td> : <th key={i} scope="row" className="border-b border-line py-2 text-left font-normal">{c}</th>)}</tr>)}</tbody>
    </table></div>
  )
}

/** Requests per day. One day at a time is read out above the columns, by pointer or by arrow keys. */
function Columns({ days }: { days: Day[] }) {
  const [at, setAt] = useState<number>()
  const top = Math.max(...days.map((d) => d.requests)), step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find((s) => s * 4 >= top) ?? Math.ceil(top / 4)
  const most = Math.max(step, Math.ceil(top / step) * step), ticks = Array.from({ length: most / step + 1 }, (_, i) => i * step)
  const seen = at === undefined ? undefined : days[at]
  return (
    <section aria-labelledby="per-day">
      <h2 id="per-day" className="text-2xl font-bold">{t.ops.chart}</h2>
      <p role="status" className="mb-3 min-h-14 sm:min-h-7">{seen ? <><strong>{seen.requests}</strong> <span className="text-soft">{short(seen.day)}. {t.ops.done}: {seen.completed}. {t.ops.figures.revenue}: {rupees(seen.revenue_paise)}</span></> : <span className="text-soft">{t.ops.chartHint}</span>}</p>
      <div className="grid grid-cols-[auto_1fr] gap-x-2">
        <div aria-hidden="true" className="relative h-52 w-10 text-right text-base text-soft">{ticks.map((x) => <span key={x} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${100 * x / most}%` }}>{x}</span>)}</div>
        <div className="relative h-52" tabIndex={0} role="group" aria-label={`${t.ops.chart}. ${t.ops.chartHint}`} onPointerLeave={() => setAt(undefined)}
          onKeyDown={(e) => { const go = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (go) { e.preventDefault(); setAt(Math.min(days.length - 1, Math.max(0, (at ?? (go > 0 ? -1 : days.length)) + go))) } }}>
          {ticks.map((x) => <span key={x} aria-hidden="true" className="absolute inset-x-0 border-t border-line" style={{ bottom: `${100 * x / most}%` }} />)}
          <div className="absolute inset-0 flex">{days.map((d, i) => (
            <span key={d.day} className="flex h-full flex-1 items-end justify-center px-px" onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)}>
              <span className={`w-full max-w-6 rounded-t bg-sign ${at !== undefined && at !== i ? 'opacity-50' : ''}`} style={{ height: `${100 * d.requests / most}%` }} />
            </span>
          ))}</div>
        </div>
        <div aria-hidden="true" className="col-start-2 mt-2 flex justify-between text-base text-soft"><span>{short(days[0].day)}</span><span>{short(days[days.length - 1].day)}</span></div>
      </div>
      <details className="mt-3"><summary className="min-h-12 cursor-pointer content-center font-semibold underline">{t.ops.table}</summary>
        <Table head={[t.ops.day, t.ops.figures.requests, t.ops.done, t.ops.figures.revenue]} rows={days.map((d) => [short(d.day), d.requests, d.completed, rupees(d.revenue_paise)])} /></details>
    </section>
  )
}
