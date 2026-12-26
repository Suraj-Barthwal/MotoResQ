// NEXT_PUBLIC_ values are compiled into the browser bundle, so nothing secret may ever be added here.
function need(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is not set. Copy client/.env.example to client/.env.local.`)
  return value.replace(/\/+$/, '')
}
export const env = {
  apiUrl: need('NEXT_PUBLIC_API_URL', process.env.NEXT_PUBLIC_API_URL),
  supabaseUrl: need('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL),
  supabaseKey: need('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY),
  // OpenFreeMap needs no key, which suits development. Point these at MapTiler or Stadia styles in production.
  mapLight: process.env.NEXT_PUBLIC_MAP_STYLE_LIGHT || 'https://tiles.openfreemap.org/styles/positron',
  mapDark: process.env.NEXT_PUBLIC_MAP_STYLE_DARK || 'https://tiles.openfreemap.org/styles/dark',
  // Empty: only cash. The script may come from the local stand-in in development, never with a live key.
  stripeKey: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '',
  stripeJs: (!process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.startsWith('pk_live_') && process.env.NEXT_PUBLIC_STRIPE_JS) || 'https://js.stripe.com/endive/stripe.js',
  // The public demo: guests only, pretend money, no GPS, photos or free text. Set together with APP_ENV=demo on the server.
  demo: process.env.NEXT_PUBLIC_DEMO === 'true',
  google: process.env.NEXT_PUBLIC_AUTH_GOOGLE === 'true',
  phone: process.env.NEXT_PUBLIC_AUTH_PHONE === 'true',
}
