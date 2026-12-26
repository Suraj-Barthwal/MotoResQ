'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useSession } from '@/components/session'
import { Button, buttonClass, Field, Loading, Problem } from '@/components/ui'
import { api, ApiError } from '@/lib/api'
import { t } from '@/lib/i18n'

const KEY = 'motoresq.invite'

export default function Page() {
  const s = useSession()
  const router = useRouter()
  const [token, setToken] = useState<string>()
  const [error, setError] = useState<ApiError>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    // Kept for this tab so it survives signing in, and taken out of the address bar.
    const fromLink = location.hash.slice(1)
    if (fromLink) { sessionStorage.setItem(KEY, fromLink); history.replaceState(null, '', location.pathname) }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the link is only readable in the browser
    setToken(sessionStorage.getItem(KEY) ?? '')
  }, [])
  if (token === undefined || s.status === 'loading') return <Loading />
  if (!token) return <div className="pt-6"><Problem message={t.invite.bad} /></div>
  if (s.status === 'error') return <div className="pt-6"><Problem message={s.message} onRetry={s.reload} /></div>
  const bad = error?.fields ?? {}
  return (
    <div className="mx-auto max-w-md pt-6">
      <h1 className="mb-2 text-4xl font-bold tracking-tight">{t.invite.title}</h1>
      {s.status === 'signed-out' ? <>
        <p className="mb-5 text-lg">{t.invite.signInFirst}</p>
        <Link href="/sign-in?next=/invite" className={buttonClass()}>{t.home.signIn}</Link>
      </> : (
        <form className="grid gap-4" onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true); setError(undefined)
          try {
            await api('POST', '/v1/invites/accept', { token, ...Object.fromEntries(new FormData(e.currentTarget)) })
            sessionStorage.removeItem(KEY)
            await s.reload()
            router.replace('/driver')
          } catch (x) { setError(x as ApiError); setBusy(false) }
        }}>
          <p className="text-lg text-soft">{t.invite.lead}</p>
          <Field label={t.invite.name} name="display_name" required maxLength={80} defaultValue={s.me.full_name} autoComplete="name" error={bad.display_name} />
          <Field label={t.invite.phone} name="phone" type="tel" required defaultValue={s.me.phone ?? ''} autoComplete="tel" hint={t.account.phoneHint} error={bad.phone} />
          <Field label={t.invite.plate} name="plate" required autoCapitalize="characters" error={bad.plate} />
          <Field label={t.invite.label} name="vehicle_label" maxLength={60} hint={t.invite.labelHint} error={bad.vehicle_label} />
          {error && <Problem message={error.message} />}
          <Button type="submit" busy={busy}>{t.invite.join}</Button>
        </form>
      )}
    </div>
  )
}
