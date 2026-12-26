import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { env } from './lib/env'

// Keeps the session cookie fresh and sends signed-out visitors to sign in. This is a convenience:
// the C++ API checks identity, role and ownership again on every request.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request })
  const supabase = createServerClient(env.supabaseUrl, env.supabaseKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookies, headers) {
        cookies.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        cookies.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
        Object.entries(headers ?? {}).forEach(([k, v]) => response.headers.set(k, v))
      },
    },
  })
  const { data } = await supabase.auth.getClaims()
  if (data?.claims) return response
  const to = new URL('/sign-in', request.url)
  to.searchParams.set('next', request.nextUrl.pathname)
  return NextResponse.redirect(to)
}

// Public pages (home with the helplines, sign-in, invite) never wait on this.
export const config = { matcher: ['/account/:path*', '/provider/:path*', '/driver/:path*', '/trip/:path*', '/admin/:path*'] }
