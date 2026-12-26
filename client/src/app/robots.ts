import type { MetadataRoute } from 'next'
import { env } from '@/lib/env'

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', ...(env.demo ? { disallow: '/' } : { allow: '/', disallow: ['/account', '/admin', '/driver', '/provider', '/trip', '/share', '/invite', '/auth', '/notifications'] }) } }
}
