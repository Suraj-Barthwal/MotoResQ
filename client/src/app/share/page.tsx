import type { Metadata } from 'next'
import { Follow } from './follow'

// The token after "#" is a secret, so this page stays out of search results.
export const metadata: Metadata = { title: 'Shared trip', robots: { index: false, follow: false } }
export default function Page() { return <Follow /> }
