import { createBrowserClient } from '@supabase/ssr'
import { env } from '../env'

// createBrowserClient already returns one shared instance in the browser.
export const supabase = () => createBrowserClient(env.supabaseUrl, env.supabaseKey)
