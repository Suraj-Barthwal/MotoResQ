import type { Metadata } from 'next'
import { Suspense } from 'react'
import { env } from '@/lib/env'
import { t } from '@/lib/i18n'
import { Guest } from './guest'
import { SignIn } from './sign-in'

export const metadata: Metadata = { title: t.auth.signIn }
export default function Page() {
  return <Suspense>{env.demo ? <Guest /> : <SignIn />}</Suspense>
}
