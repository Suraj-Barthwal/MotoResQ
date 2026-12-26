import { t } from '@/lib/i18n'
import { linkOf, say } from '@/lib/notes'

export const dynamic = 'force-static'

const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const call = (n: string, what: string) => `<a class="call" href="tel:${n}"><b>${n}</b> ${safe(what)}</a>`
const offline = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${safe(t.offline.title)}</title>
<style>:root{color-scheme:light dark;--g:#fff;--i:#000}@media(prefers-color-scheme:dark){:root{--g:#000;--i:#fff}}body{margin:0;padding:3rem 1rem;background:var(--g);color:var(--i);font:1.125rem/1.5 system-ui,sans-serif}main{max-width:30rem;margin:auto;display:grid;gap:1rem}h1{margin:0;font-size:2.25rem;line-height:1.1}p{margin:0}
a,button{min-height:3.5rem;display:flex;align-items:center;justify-content:center;gap:.6rem;border-radius:.5rem;font:600 1.125rem system-ui,sans-serif;text-decoration:none}.call{background:#b3161b;color:#fff}.call b{font-size:2rem}button{background:none;color:inherit;border:1px solid currentColor}:focus-visible{outline:3px solid currentColor;outline-offset:2px}</style>
<main><h1>${safe(t.offline.title)}</h1><p>${safe(t.offline.body)}</p>${call('112', t.home.call112)}${call('108', t.home.call108)}<button onclick="location.reload()">${safe(t.offline.again)}</button></main><script>setInterval(()=>fetch('/icon.svg',{cache:'no-store'}).then(r=>r.ok&&location.reload(),()=>{}),3000)</script></html>`

// Nothing of the app is cached: prices, trips and maps must never be old. Only the offline page is kept, inside this file.
const code = `const words = ${JSON.stringify({ kinds: t.notes.kinds, longMessage: t.notes.longMessage, other: t.notes.other })}
const say = ${say.toString()}
const linkOf = ${linkOf.toString()}
const offline = ${JSON.stringify(offline)}
addEventListener('install', () => skipWaiting())
addEventListener('activate', (e) => e.waitUntil(clients.claim()))
addEventListener('fetch', (e) => {
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => new Response(offline, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })))
})
addEventListener('push', (e) => {
  let n = { kind: '', data: {} }
  try { n = e.data.json() } catch {}
  const [title, body] = say(words, n)
  // One message per trip and subject: a newer one takes the place of the older one and still makes a sound.
  const tag = (n.trip_id || n.id || 'x') + (n.kind === 'message' ? ':message' : n.kind === 'new_request' ? ':request' : '')
  e.waitUntil(registration.showNotification(title, { body, tag, renotify: true, icon: '/icon-192.png', badge: '/badge.png', requireInteraction: n.kind === 'new_request', vibrate: [200, 100, 200], data: { url: linkOf(n) } }))
})
addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL(e.notification.data.url, location.origin).href
  e.waitUntil(clients.matchAll({ type: 'window' }).then(async (all) => {
    const there = all.find((c) => c.url === url) ?? all[0]
    if (!there) return clients.openWindow(url)
    await there.focus()
    if (there.url !== url) await there.navigate(url).catch(() => clients.openWindow(url))
  }))
})
`
export const GET = () => new Response(code, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } })
