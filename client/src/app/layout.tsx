import type { Metadata, Viewport } from 'next'
import { Anek_Devanagari, Figtree } from 'next/font/google'
import { Header } from '@/components/header'
import { SessionProvider } from '@/components/session'
import { Worker } from '@/components/worker'
import { env } from '@/lib/env'
import { t } from '@/lib/i18n'
import './globals.css'

const latin = Figtree({ subsets: ['latin', 'latin-ext'], variable: '--font-latin' })
const devanagari = Anek_Devanagari({ subsets: ['devanagari'], variable: '--font-devanagari', preload: false })

export const metadata: Metadata = {
  title: { default: `${t.brand}: ${t.tagline}`, template: `%s | ${t.brand}` },
  description: t.home.lead,
  robots: env.demo ? { index: false, follow: false } : undefined,
  appleWebApp: { capable: true, title: t.brand },
}
export const viewport: Viewport = {
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#ffffff' }, { media: '(prefers-color-scheme: dark)', color: '#000000' }],
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${latin.variable} ${devanagari.variable}`}>
      <body className="flex min-h-dvh flex-col">
        <a href="#main" className="sr-only rounded-lg bg-sign p-4 font-semibold text-on-sign focus:not-sr-only focus:absolute focus:z-50">{t.skip}</a>
        {env.demo && <aside aria-label={t.demo.about} className="bg-cap px-4 py-2 text-center font-semibold text-on-cap">{t.demo.banner}</aside>}
        <SessionProvider>
          <Header />
          <main id="main" tabIndex={-1} className="outline-none mx-auto w-full max-w-5xl flex-1 px-4 pb-16">{children}</main>
        </SessionProvider>
        <Worker />
      </body>
    </html>
  )
}
