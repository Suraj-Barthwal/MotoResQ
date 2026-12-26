'use client'
import { api } from './api'

export type PushState = 'loading' | 'on' | 'off' | 'blocked' | 'iphone' | 'unsupported'

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()

export async function pushState(): Promise<PushState> {
  if (!supported()) return /iPhone|iPad/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1) ? 'iphone' : 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  return Notification.permission === 'granted' && await current() ? 'on' : 'off'
}
async function save(s: PushSubscription) {
  const { endpoint, keys } = s.toJSON()
  await api('POST', '/v1/push-subscriptions', { endpoint, p256dh: keys?.p256dh, auth: keys?.auth })
}
/** Asks for permission, so it must be called from a tap. */
export async function startPush(key: string): Promise<PushState> {
  if (await Notification.requestPermission() !== 'granted') return Notification.permission === 'denied' ? 'blocked' : 'off'
  const { pushManager } = await navigator.serviceWorker.ready
  await (await pushManager.getSubscription())?.unsubscribe() // it may belong to an older server key
  const s = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) })
  try { await save(s) } catch (e) { await s.unsubscribe(); throw e }
  return 'on'
}
/** Tells the server again who uses this browser: it may have lost the address, or someone else may have signed in. */
export async function keepPush() {
  if (await pushState() === 'on') await save((await current())!)
}
/** Before signing out, so the next person at this device does not get this person's messages. Never holds up signing out. */
export async function stopPush() {
  try {
    const s = supported() ? await current() : null
    if (!s) return
    const gone = api('DELETE', '/v1/push-subscriptions', { endpoint: s.endpoint }).catch(() => {})
    await s.unsubscribe()
    await Promise.race([gone, new Promise((ok) => setTimeout(ok, 2000))])
  } catch { /* the push service drops the address by itself */ }
}
