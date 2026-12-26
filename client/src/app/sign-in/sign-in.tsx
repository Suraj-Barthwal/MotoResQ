'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import type { AuthError } from '@supabase/supabase-js'
import { homeFor, useSession } from '@/components/session'
import { Button, Field, Problem } from '@/components/ui'
import { env } from '@/lib/env'
import { t } from '@/lib/i18n'
import { safeNext } from '@/lib/next-path'
import { supabase } from '@/lib/supabase/client'

function explain(e: AuthError): string {
  if (e.status === 429) return t.auth.tooMany
  if (e.code === 'invalid_credentials') return t.auth.badLogin
  if (e.code === 'email_not_confirmed') return t.auth.notConfirmed
  if (e.code === 'weak_password') return t.auth.weak
  return e.name === 'AuthRetryableFetchError' ? t.errors.unreachable : t.auth.failed
}

export function SignIn() {
  const s = useSession()
  const router = useRouter()
  const params = useSearchParams()
  const next = safeNext(params.get('next'))
  const [mode, setMode] = useState<'in' | 'up' | 'phone' | 'code' | 'sent'>('in')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState({ confirmed: t.auth.confirmed, failed: t.auth.linkFailed }[params.get('state') ?? ''] ?? '')
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (s.status === 'ready') router.replace(next ?? homeFor(s.me)) }, [s, next, router])

  const back = () => `${location.origin}/auth/callback${next ? `?next=${encodeURIComponent(next)}` : ''}`
  const run = async (action: () => Promise<{ error: AuthError | null }>) => {
    setBusy(true); setError(''); setNote('')
    const { error: e } = await action()
    setBusy(false)
    if (e) { setError(explain(e)); setUnconfirmed(e.code === 'email_not_confirmed') }
    return !e
  }
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const f = new FormData(event.currentTarget)
    const get = (k: string) => String(f.get(k) ?? '').trim()
    const auth = supabase().auth
    if (mode === 'in') await run(() => auth.signInWithPassword({ email, password: String(f.get('password')) }))
    if (mode === 'up' && await run(() => auth.signUp({ email, password: String(f.get('password')), options: { data: { full_name: get('name') }, emailRedirectTo: back() } }))) setMode('sent')
    if (mode === 'phone' && await run(() => auth.signInWithOtp({ phone }))) setMode('code')
    if (mode === 'code') await run(() => auth.verifyOtp({ phone, token: get('code'), type: 'sms' }))
  }
  const resend = async () => { if (await run(() => supabase().auth.resend({ type: 'signup', email, options: { emailRedirectTo: back() } }))) setNote(t.auth.resent) }
  const forgot = async () => {
    if (!email) return setError(t.auth.enterEmail)
    if (await run(() => supabase().auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/auth/callback?reset=1` }))) setNote(t.auth.resetSent)
  }
  const swap = (m: typeof mode) => { setMode(m); setError(''); setNote(''); setUnconfirmed(false) }
  const link = 'min-h-12 text-left font-semibold underline underline-offset-4'

  if (mode === 'sent') return (
    <div className="mx-auto max-w-md pt-8">
      <h1 className="mb-4 text-4xl font-bold tracking-tight">{t.auth.check}</h1>
      <p className="text-lg">{t.auth.checkBody} <strong className="break-all">{email}</strong>.</p>
      <p className="mt-2 mb-6 text-soft">{t.auth.checkHint}</p>
      {error && <div className="mb-4"><Problem message={error} /></div>}
      <div className="flex flex-wrap items-center gap-4"><Button tone="plain" busy={busy} onClick={resend}>{t.auth.resend}</Button><span role="status">{note}</span></div>
    </div>
  )
  return (
    <div className="mx-auto max-w-md pt-8">
      <h1 className="mb-6 text-4xl font-bold tracking-tight">{mode === 'up' ? t.auth.signUp : t.auth.signIn}</h1>
      <form key={mode} onSubmit={submit} className="grid gap-4">
        {(mode === 'in' || mode === 'up') && <>
          {mode === 'up' && <Field label={t.auth.name} name="name" autoComplete="name" required maxLength={80} />}
          <Field label={t.auth.email} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value.trim())} />
          <Field label={t.auth.password} name="password" type="password" required minLength={mode === 'up' ? 10 : undefined}
            autoComplete={mode === 'up' ? 'new-password' : 'current-password'} hint={mode === 'up' ? t.auth.passwordHint : undefined} />
        </>}
        {mode === 'phone' && <Field label={t.auth.phone} type="tel" autoComplete="tel" placeholder="+91 98765 43210" required value={phone} onChange={(e) => setPhone(e.target.value.replace(/[\s-]/g, ''))} />}
        {mode === 'code' && <Field label={t.auth.code} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required />}
        {error && <Problem message={error} />}
        <p role="status" className={note ? '' : 'sr-only'}>{note}</p>
        {unconfirmed && <Button tone="plain" busy={busy} onClick={resend}>{t.auth.resend}</Button>}
        <Button type="submit" busy={busy}>{{ in: t.auth.signIn, up: t.auth.signUp, phone: t.auth.sendCode, code: t.auth.verify }[mode]}</Button>
      </form>
      <div className="mt-4 grid gap-1">
        {env.google && <Button tone="plain" busy={busy} onClick={() => run(() => supabase().auth.signInWithOAuth({ provider: 'google', options: { redirectTo: back() } }))}>{t.auth.google}</Button>}
        {mode === 'in' && <button className={link} onClick={forgot}>{t.auth.forgot}</button>}
        <button className={link} onClick={() => swap(mode === 'in' ? 'up' : 'in')}>{mode === 'in' ? t.auth.toSignUp : mode === 'up' ? t.auth.toSignIn : t.auth.byEmail}</button>
        {env.phone && mode === 'in' && <button className={link} onClick={() => swap('phone')}>{t.auth.byPhone}</button>}
      </div>
    </div>
  )
}
