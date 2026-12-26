'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useSession } from '@/components/session'
import { Button, Problem } from '@/components/ui'
import { t } from '@/lib/i18n'
import { safeNext } from '@/lib/next-path'
import { supabase } from '@/lib/supabase/client'

/** The only way in on the demo site: an account with no name, email or password. */
export function Guest() {
  const s = useSession()
  const router = useRouter()
  const next = safeNext(useSearchParams().get('next')) ?? '/'
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { if (s.status === 'ready') router.replace(next) }, [s.status, next, router])
  const start = async () => {
    setBusy(true); setFailed(false)
    const { error } = await supabase().auth.signInAnonymously()
    if (error) { setFailed(true); setBusy(false) }
  }
  return (
    <div className="mx-auto grid max-w-md gap-5 pt-8">
      <h1 className="text-4xl font-bold tracking-tight">{t.demo.title}</h1>
      <p className="text-lg">{t.demo.body}</p>
      {failed && <Problem message={t.demo.failed} />}
      <Button busy={busy} onClick={start}>{t.demo.start}</Button>
    </div>
  )
}
