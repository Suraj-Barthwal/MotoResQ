'use client'
import Link from 'next/link'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { api, ApiError, type Me, type Role } from '@/lib/api'
import { t } from '@/lib/i18n'
import { supabase } from '@/lib/supabase/client'
import { buttonClass, Loading, Problem } from './ui'

type State = { status: 'loading' } | { status: 'signed-out' } | { status: 'error'; message: string } | { status: 'ready'; me: Me }
type Session = State & { reload: () => Promise<void> }
const Context = createContext<Session>({ status: 'loading', reload: async () => {} })
export const useSession = () => useContext(Context)

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const reload = useCallback(async () => {
    try {
      setState({ status: 'ready', me: await api<Me>('GET', '/v1/me') })
    } catch (e) {
      const err = e as ApiError
      setState(err.status === 401 ? { status: 'signed-out' } : { status: 'error', message: err.message })
    }
  }, [])
  useEffect(() => {
    // Fires once with the stored session, then on every sign-in and sign-out, including other tabs.
    const { data } = supabase().auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') setState({ status: 'signed-out' })
      // The auth client holds a lock during this callback, so the request has to start after it returns.
      else if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN') setTimeout(reload, 0)
    })
    return () => data.subscription.unsubscribe()
  }, [reload])
  return <Context.Provider value={{ ...state, reload }}>{children}</Context.Provider>
}

export const homeFor = (me: Me) => ({ customer: me.provider ? '/provider' : '/account', provider: '/provider', driver: '/driver', admin: '/admin' })[me.role]

/** Renders its content only for the given roles. The server enforces the same rule on every request. */
export function Gate({ roles, children }: { roles?: Role[]; children: (me: Me) => React.ReactNode }) {
  const s = useSession()
  if (s.status === 'loading') return <Loading />
  if (s.status === 'error') return <div className="pt-6"><Problem message={s.message} onRetry={s.reload} /></div>
  if (s.status === 'signed-out') return <Notice text={t.errors.signedOut} href="/sign-in" action={t.auth.signIn} />
  if (roles && !roles.includes(s.me.role)) return <Notice text={t.errors.noAccess} href="/" action={t.errors.goHome} />
  return children(s.me)
}

function Notice({ text, href, action }: { text: string; href: string; action: string }) {
  return (
    <div className="pt-10">
      <h1 className="mb-5 text-3xl font-bold">{text}</h1>
      <Link className={buttonClass()} href={href}>{action}</Link>
    </div>
  )
}
