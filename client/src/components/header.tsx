'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { t } from '@/lib/i18n'
import { supabase } from '@/lib/supabase/client'
import { Bell } from './bell'
import { homeFor, useSession } from './session'
import { stopPush } from '@/lib/push'

export function Header() {
  const s = useSession()
  const router = useRouter()
  const link = 'inline-flex min-h-12 items-center rounded-full px-4 font-semibold transition-colors hover:bg-fill'
  return (
    <header className="border-b border-line">
      <div className="mx-auto flex w-full max-w-[100rem] flex-wrap items-center justify-between gap-x-4 px-4 py-2 lg:px-6">
        <Link href="/" className="inline-flex min-h-12 items-center text-2xl font-bold tracking-tight">{t.brand}</Link>
        {s.status === 'ready' && (
          <nav className="flex items-center sm:gap-1">
            <Bell me={s.me} />
            <Link href={homeFor(s.me)} className={`${link} bg-fill hover:bg-line max-sm:px-3`}><span className="max-w-16 truncate sm:max-w-60">{s.me.full_name || s.me.email || t.demo.guest}</span></Link>
            <button className={`${link} max-sm:px-2`} onClick={async () => { await stopPush(); await supabase().auth.signOut({ scope: 'local' }); router.push('/') }}>{t.auth.signOut}</button>
          </nav>
        )}
        {s.status === 'signed-out' && <Link href="/sign-in" className="inline-flex min-h-11 items-center rounded-full bg-sign px-5 font-semibold text-on-sign transition-opacity hover:opacity-85">{t.auth.signIn}</Link>}
      </div>
    </header>
  )
}
