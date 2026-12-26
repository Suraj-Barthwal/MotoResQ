'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { homeFor, useSession } from '@/components/session'
import { Button, Field, Loading, Problem } from '@/components/ui'
import { t } from '@/lib/i18n'
import { safeNext } from '@/lib/next-path'
import { supabase } from '@/lib/supabase/client'

/** Where email links and Google land. The auth client exchanges the code in the address by itself. */
export function Callback() {
  const s = useSession()
  const router = useRouter()
  const params = useSearchParams()
  const reset = params.get('reset') === '1'
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const next = safeNext(params.get('next'))
  useEffect(() => {
    if (s.status === 'ready' && !reset) router.replace(next ?? homeFor(s.me))
    // A link opened in another browser confirms the email but cannot sign in here.
    if (s.status === 'signed-out') router.replace(`/sign-in?state=${params.get('error') || location.hash.includes('error') || reset ? 'failed' : 'confirmed'}${next ? `&next=${next}` : ''}`)
  }, [s, reset, next, params, router])

  if (s.status === 'error') return <div className="pt-8"><Problem message={s.message} onRetry={s.reload} /></div>
  if (!reset || s.status !== 'ready') return <Loading />
  return (
    <form className="mx-auto grid max-w-md gap-4 pt-8" onSubmit={async (e) => {
      e.preventDefault()
      setBusy(true); setError('')
      const { error: failed } = await supabase().auth.updateUser({ password: String(new FormData(e.currentTarget).get('password')) })
      setBusy(false)
      if (failed) setError(failed.code === 'weak_password' ? t.auth.weak : t.auth.failed)
      else router.replace(homeFor(s.me))
    }}>
      <h1 className="text-4xl font-bold tracking-tight">{t.auth.setPassword}</h1>
      <Field label={t.auth.newPassword} name="password" type="password" autoComplete="new-password" minLength={10} required hint={t.auth.passwordHint} />
      {error && <Problem message={error} />}
      <Button type="submit" busy={busy}>{t.auth.setPassword}</Button>
    </form>
  )
}
