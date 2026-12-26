import { env } from './env'
import { t } from './i18n'
import { supabase } from './supabase/client'

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields: Record<string, string> = {}, public requestId = '') {
    super(message)
  }
}

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, auth = true, extra: Record<string, string> = {}): Promise<T> {
  const headers = { ...extra }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (auth) {
    const { data } = await supabase().auth.getSession()
    if (!data.session) throw new ApiError(401, 'not_signed_in', t.errors.signedOut)
    headers.Authorization = `Bearer ${data.session.access_token}`
  }
  let res: Response
  try {
    res = await fetch(env.apiUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) })
  } catch {
    throw new ApiError(0, 'offline', navigator.onLine ? t.errors.unreachable : t.errors.offline)
  }
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    const e = json?.error
    throw new ApiError(res.status, e?.code ?? 'server_error', e?.message ?? t.errors.server, e?.fields ?? {}, e?.request_id ?? '')
  }
  return json as T
}

/** Sent with a change, so repeating it after a lost reply does not do it twice. */
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

export type Role = 'customer' | 'provider' | 'driver' | 'admin'
export type ProviderStatus = 'pending' | 'approved' | 'rejected' | 'suspended'
export type Me = {
  id: string; email: string; email_verified: boolean; role: Role; full_name: string; phone: string | null; locale: 'en' | 'hi'
  provider: { id: string; name: string; status: ProviderStatus; status_reason: string | null; online: boolean } | null
  driver: { id: string; online: boolean; provider_id: string; provider_name: string } | null
}
export type Service = {
  id: string; category: 'roadside' | 'emergency'; need: string; name: string; description: string; helpline: string | null; base_paise: number
  transports_to: 'garage' | 'provider' | null; items: { id: string; name: string; unit: string; default_price_paise: number; max_quantity: number }[]
}
export type Vehicle = { id: string; kind: string; label: string; plate: string | null; fuel: string | null }
export type Provider = {
  id: string; name: string; kind: string; phone: string | null; address: string; lat: number; lng: number; service_radius_m: number
  status: ProviderStatus; status_reason: string | null; online: boolean; auto_assign: boolean; services: string[]
  opening_hours: Hours; open_now: boolean; commission_bps: number
}
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
/** Empty: always open. A day without a range is closed. */
export type Hours = Partial<Record<typeof DAYS[number], [string, string][]>>
export type Doc = { id: string; kind: string; status: 'pending' | 'accepted' | 'rejected'; note: string | null; uploaded_at: string; link: string | null; pdf: boolean }
export type Catalogue = {
  services: { id: string; name: string; base_paise: number | null; per_km_paise: number | null; standard_base_paise: number; standard_per_km_paise: number }[]
  items: { id: string; name: string; unit: string; price_paise: number | null; standard_price_paise: number; stock: number }[]
}
export type Driver = { id: string; display_name: string; phone: string; vehicle_kind: string; vehicle_label: string; plate: string; online: boolean }
export type Invite = { id: string; email: string; vehicle_kind: string; expires_at: string }

export const rupees = (paise: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100)
