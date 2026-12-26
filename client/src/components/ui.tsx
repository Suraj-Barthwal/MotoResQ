'use client'
import { useId } from 'react'
import { t } from '@/lib/i18n'

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'main' | 'plain' | 'danger'; busy?: boolean }
const tones = {
  main: 'bg-sign text-on-sign border-transparent hover:opacity-85',
  plain: 'bg-fill text-ink border-transparent hover:bg-line',
  danger: 'bg-transparent text-danger border-danger',
}
export const buttonClass = (tone: keyof typeof tones = 'main') =>
  `inline-flex min-h-12 items-center justify-center gap-2 rounded-lg border px-5 py-2 text-lg font-semibold transition duration-150 active:scale-[.98] disabled:opacity-60 ${tones[tone]}`

export function Button({ tone = 'main', busy, className = '', children, disabled, type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={`${buttonClass(tone)} ${className}`} disabled={disabled || busy} aria-busy={busy} {...rest}>{children}</button>
}

const control = 'min-h-12 w-full rounded-lg border border-transparent bg-fill px-4 text-lg text-ink transition-colors focus:border-ink aria-[invalid=true]:border-danger aria-[invalid=true]:border-2'

export function Field({ label, error, hint, ...rest }: React.InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; hint?: string }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      <input id={id} className={control} aria-invalid={!!error} aria-describedby={error || hint ? `${id}-note` : undefined} {...rest} />
      {(error || hint) && <p id={`${id}-note`} className={`mt-1 text-base ${error ? 'font-medium text-danger' : 'text-soft'}`}>{error ? `${label} ${error}` : hint}</p>}
    </div>
  )
}

export function Select({ label, options, error, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string; options: Record<string, string>; error?: string }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      <select id={id} className={control} aria-invalid={!!error} {...rest}>
        {Object.entries(options).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
      {error && <p className="mt-1 text-base font-medium text-danger">{label} {error}</p>}
    </div>
  )
}

export function Problem({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-lg border-2 border-danger bg-panel p-4">
      <p>{message}</p>
      {onRetry && <Button tone="plain" className="mt-3" onClick={onRetry}>{t.retry}</Button>}
    </div>
  )
}

export function Loading() {
  return <p role="status" className="py-10 text-lg text-soft">{t.loading}…</p>
}

export function Panel({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-panel p-5">
      {title && <h2 className="mb-4 text-2xl font-bold">{title}</h2>}
      {children}
    </section>
  )
}

export function Area({ label, error, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; error?: string }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      <textarea id={id} rows={3} className={`${control} py-2`} aria-invalid={!!error} aria-describedby={error ? `${id}-note` : undefined} {...rest} />
      {error && <p id={`${id}-note`} className="mt-1 text-base font-medium text-danger">{label} {error}</p>}
    </div>
  )
}
