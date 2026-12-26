import type { Quote } from './geo'
import { t } from './i18n'

export type Status = 'searching' | 'offered' | 'accepted' | 'driver_assigned' | 'en_route_to_pickup' | 'picked_up' | 'en_route_to_customer' | 'arrived'
  | 'in_service' | 'transporting' | 'completed' | 'cancelled_by_customer' | 'cancelled_by_provider' | 'no_provider_found'
/** Where the driver is and how far they still have to go. Times and distances are missing while they stand still. */
export type Live = {
  trip_id: string; lat: number; lng: number; heading: number | null; seconds_ago: number; leg?: 'pickup' | 'customer' | 'destination' | null
  leg_seconds?: number | null; leg_m?: number | null; eta_seconds?: number | null; distance_m?: number | null; route_version?: number | null
}
export type Message = { id: string; from: 'customer' | 'driver' | 'provider'; body: string; client_id: string; created_at: string }
/** The server leaves out whatever the caller may not see. */
export type Method = 'card' | 'online' | 'cash'
export type Payment = {
  state: 'needs_card' | 'held' | 'later' | 'cash' | 'charging' | 'due' | 'paid' | 'refunded' | 'partially_refunded' | 'disputed' | 'none'
  amount_paise: number; refunded_paise: number; method: string | null; again: boolean; problem: string | null; tip_paise: number; tip_allowed: boolean
}
export type Trip = {
  id: string; code: string; status: Status; version: number; service_id: string; need: string; service_name: string
  needs_pickup: boolean; transports: boolean; item: string | null; item_id: string | null; quantity: number | null
  lat: number | null; lng: number | null; address: string | null; dest_lat: number | null; dest_lng: number | null; destination_name: string | null
  note: string | null; payment_method: Method; price: Quote; total_paise: number; quoted_paise?: number; payout_paise?: number
  payment?: Payment; cancel_fee_paise?: number; cancel_reason: string | null; pin?: string; pin_locked: boolean; eta_seconds: number | null
  live: Live | null; my_stars: number | null; report: { status: 'open' | 'resolved'; answer: string | null } | null; photos: { problem: boolean; proof: boolean; driver: boolean }
  created_at: string; ended_at: string | null; asked?: number; next?: Status | null
  vehicle: { label: string; plate: string | null; kind: string } | null
  offer?: { provider_name: string; seconds_left: number } | null
  provider: { id: string; name: string; phone: string | null; lat: number; lng: number; is_demo: boolean; rating: number | null; rating_count: number } | null
  driver: { id: string; name: string; phone: string | null; vehicle_kind: string; vehicle_label: string; plate: string | null; is_demo: boolean; rating: number | null; rating_count: number } | null
  customer?: { name: string; phone: string | null; rating: number | null; rating_count: number }
  events: { status: Status; at: string; by: string }[]
}
export type Offer = {
  id: string; trip_id: string; need: string; item: string | null; quantity: number | null; address: string; destination_name: string | null; note: string | null
  payment_method: Method; total_paise: number; payout_paise: number; distance_m: number; eta_seconds: number; seconds_left: number
}
export type Work = {
  offers: Offer[]; jobs: Trip[]
  drivers: { id: string; name: string; online: boolean; reachable: boolean; busy: boolean; vehicle_kind: string; at: { lat: number; lng: number; heading: number | null; seconds_ago: number } | null }[]
}

const ended: Status[] = ['completed', 'cancelled_by_customer', 'cancelled_by_provider', 'no_provider_found']
export const isOpen = (s: Status) => !ended.includes(s)
/** Before the driver arrives, the customer may still change their mind. */
export const canCancel = (s: Status) => isOpen(s) && s !== 'in_service' && s !== 'transporting'
export const amount = (x: { item: string | null; quantity: number | null }) => x.item ? `${x.item}, ${t.find.litres(x.quantity ?? 0)}` : ''
export const when = (iso: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
export const clock = (iso: string) => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
