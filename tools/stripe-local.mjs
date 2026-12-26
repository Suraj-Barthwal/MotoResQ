// A small stand-in for Stripe, for development and tests without a Stripe account. No real money, cards or network.
// It covers only what MotoResQ uses, refuses parameters it does not know, and signs its webhooks like Stripe does.
// Run: node tools/stripe-local.mjs     The server refuses to start with it in production.
import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

const PORT = Number(process.env.STRIPE_LOCAL_PORT ?? 12111)
const HOOK = process.env.STRIPE_LOCAL_HOOK ?? 'http://127.0.0.1:8787/v1/webhooks/stripe'
const SECRET = process.env.STRIPE_LOCAL_SECRET ?? 'whsec_local_stand_in'
const PUBLIC = process.env.STRIPE_LOCAL_PUBLIC ?? `http://127.0.0.1:${PORT}/_test` // where the browser finds the card list
const VERSION = '2026-12-16.endive'
const db = { customers: {}, intents: {}, refunds: {}, accounts: {}, disputes: {}, payouts: {}, sessions: {}, cards: {} }
const replies = new Map() // Idempotency-Key -> { sent, status, body }
let faults = [], hooks = true
const id = (p) => `${p}_${randomBytes(12).toString('hex')}`
const now = () => Math.floor(Date.now() / 1000)

class Refused extends Error { constructor(status, code, message, extra = {}) { super(message); Object.assign(this, { status, code, extra }) } }
const missing = (what) => new Refused(404, 'resource_missing', `No such ${what}`)
const find = (kind, key) => db[kind][key] ?? (() => { throw missing(`${kind}: '${key}'`) })()

const sign = (body, secret = SECRET, t = now()) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
function send(type, object, account) {
  const body = JSON.stringify({ id: id('evt'), object: 'event', api_version: VERSION, created: now(), livemode: false, type, ...(account ? { account } : {}), data: { object } })
  const go = (left) => fetch(HOOK, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sign(body) }, body })
    .then((r) => { if (!r.ok) throw new Error(String(r.status)) }).catch(() => left && setTimeout(go, 2000, left - 1))
  if (hooks) go(30)
}

const intent = (p) => ({ ...p, latest_charge: p.charge ? { ...p.charge, application_fee: p.charge.fee ? { id: 'fee_1', amount: p.charge.fee, amount_refunded: p.charge.fee_refunded } : null } : null, charge: undefined, saved: undefined })
const changed = (p, type) => { send(`payment_intent.${type}`, intent(p)); return intent(p) }
const share = (n, part, whole) => Math.round((n * part) / whole)

const allowed = {
  'POST /v1/payment_intents': /^(amount|currency|customer|description|automatic_payment_methods\[enabled\]|metadata\[payment_id\]|expand\[\]|capture_method|transfer_data\[destination\]|application_fee_amount)$/,
  'POST /v1/payment_intents/:id/capture': /^(amount_to_capture|application_fee_amount|expand\[\])$/,
  'POST /v1/payment_intents/:id/cancel': /^expand\[\]$/,
  'POST /v1/refunds': /^(payment_intent|amount|reverse_transfer|refund_application_fee)$/,
  'POST /v1/customers': /^(email|name|metadata\[user_id\])$/,
  'POST /v1/customer_sessions': /^(customer|components\[payment_element\]\[(enabled|features\]\[payment_method_(redisplay|save|save_usage|remove))\])$/,
  'POST /v1/accounts': /^(controller\[(fees\]\[payer|losses\]\[payments|stripe_dashboard\]\[type)\]|capabilities\[(card_payments|transfers)\]\[requested\]|business_profile\[name\]|email|metadata\[provider_id\])$/,
  'POST /v1/account_links': /^(account|type|return_url|refresh_url)$/,
}
const api = {
  'POST /v1/payment_intents'(_, f) {
    const amount = Number(f.amount)
    if (!Number.isInteger(amount) || amount < 50) throw new Refused(400, 'amount_too_small', 'Amount must be at least ₹0.50 inr')
    if (f.currency !== 'inr') throw new Refused(400, 'invalid_currency', 'Only inr here')
    find('customers', f.customer)
    const to = f['transfer_data[destination]'], fee = f.application_fee_amount && Number(f.application_fee_amount)
    if (to && !find('accounts', to).capabilities.transfers.startsWith('active')) throw new Refused(400, 'insufficient_capabilities_for_transfer', 'Your destination account needs the transfers capability')
    if (fee && !to) throw new Refused(400, 'parameter_missing', 'application_fee_amount needs transfer_data[destination]')
    if (fee > amount) throw new Refused(400, 'amount_too_large', 'Fee is above the amount')
    const p = { id: id('pi'), object: 'payment_intent', amount, amount_received: 0, currency: 'inr', customer: f.customer, description: f.description, status: 'requires_payment_method', capture_method: f.capture_method ?? 'automatic_async',
      metadata: { payment_id: f['metadata[payment_id]'] }, transfer_data: to ? { destination: to } : null, application_fee_amount: fee || null, last_payment_error: null, cancellation_reason: null }
    p.client_secret = `${p.id}_secret_${randomBytes(8).toString('hex')}`
    db.intents[p.id] = p
    return changed(p, 'created')
  },
  'GET /v1/payment_intents/:id': (key) => intent(find('intents', key)),
  'POST /v1/payment_intents/:id/capture'(key, f) {
    const p = find('intents', key), amount = Number(f.amount_to_capture ?? p.amount), fee = Number(f.application_fee_amount ?? 0)
    if (p.status !== 'requires_capture') throw new Refused(400, 'payment_intent_unexpected_state', `This PaymentIntent could not be captured because it has a status of ${p.status}.`)
    if (amount > p.amount || amount < 1) throw new Refused(400, 'amount_too_large', 'More than was authorised')
    if (fee && !p.transfer_data) throw new Refused(400, 'parameter_missing', 'application_fee_amount needs transfer_data[destination]')
    Object.assign(p, { status: 'succeeded', amount_received: amount })
    Object.assign(p.charge, { captured: true, amount_captured: amount, fee })
    return changed(p, 'succeeded')
  },
  'POST /v1/payment_intents/:id/cancel'(key) {
    const p = find('intents', key)
    if (['succeeded', 'canceled'].includes(p.status)) throw new Refused(400, 'payment_intent_unexpected_state', `You cannot cancel this PaymentIntent because it has a status of ${p.status}.`)
    p.status = 'canceled'
    return changed(p, 'canceled')
  },
  'POST /v1/refunds'(_, f) {
    const p = find('intents', f.payment_intent), amount = Number(f.amount), c = p.charge
    if (p.status !== 'succeeded') throw new Refused(400, 'charge_not_captured', 'Nothing has been charged')
    if (amount > p.amount_received - c.amount_refunded) throw new Refused(400, 'amount_too_large', 'Refund amount is greater than the unrefunded amount on the charge')
    if (f.reverse_transfer && !p.transfer_data) throw new Refused(400, 'invalid', 'There is no transfer to reverse')
    c.amount_refunded += amount
    if (f.reverse_transfer) c.reversed += amount
    if (f.refund_application_fee) c.fee_refunded = Math.min(c.fee, share(c.fee, c.amount_refunded, p.amount_received))
    const r = { id: id('re'), object: 'refund', amount, status: 'succeeded', payment_intent: p.id, charge: c.id }
    db.refunds[r.id] = r
    send('refund.created', r); send('charge.refunded', { id: c.id, payment_intent: p.id })
    return r
  },
  'GET /v1/refunds/:id': (key) => find('refunds', key),
  'GET /v1/disputes/:id': (key) => find('disputes', key),
  'POST /v1/customers'(_, f) { const c = { id: id('cus'), object: 'customer', email: f.email ?? null }; db.cards[c.id] = []; return db.customers[c.id] = c },
  'POST /v1/customer_sessions'(_, f) { find('customers', f.customer); const s = id('cuss_secret'); db.sessions[s] = f.customer; return { client_secret: s, customer: f.customer } },
  'POST /v1/accounts'() { const a = { id: id('acct'), object: 'account', details_submitted: false, payouts_enabled: false, capabilities: { transfers: 'inactive' } }; return db.accounts[a.id] = a },
  'GET /v1/accounts/:id': (key) => find('accounts', key),
  'POST /v1/account_links'(_, f) { find('accounts', f.account); return { object: 'account_link', url: `http://127.0.0.1:${PORT}/onboarding?${new URLSearchParams({ account: f.account, back: f.return_url })}` } },
  'POST /v1/accounts/:id/login_links': (key) => ({ object: 'login_link', url: `http://127.0.0.1:${PORT}/dashboard?account=${find('accounts', key).id}` }),
  'GET /v1/payouts/:id': (key, _, account) => { const p = find('payouts', key); if (p.account !== account) throw missing(`payout: '${key}'`); return p },
}

/** What Stripe.js does when a customer confirms. `card` is a Stripe test card number, or "upi". */
function confirm({ client_secret, card, save, authenticated }) {
  const p = Object.values(db.intents).find((x) => x.client_secret === client_secret)
  if (!p) throw missing('payment_intent')
  if (!['requires_payment_method', 'requires_action'].includes(p.status)) throw new Refused(400, 'payment_intent_unexpected_state', 'This payment was already confirmed or cancelled.')
  const declined = { 4000000000000002: ['card_declined', 'generic_decline', 'Your card was declined.'], 4000000000009995: ['card_declined', 'insufficient_funds', 'Your card has insufficient funds.'] }[card]
  const failed = declined ?? (authenticated === false ? ['payment_intent_authentication_failure', null, 'We could not verify you with your bank. Choose another way to pay or try again.'] : null)
  if (failed) {
    Object.assign(p, { status: 'requires_payment_method', last_payment_error: { code: failed[0], decline_code: failed[1], message: failed[2] } })
    changed(p, 'payment_failed')
    throw new Refused(402, failed[0], failed[2])
  }
  if (card === 'upi' && p.capture_method === 'manual') throw new Refused(400, 'payment_method_unsupported', 'UPI cannot hold an amount.')
  if (card === '4000003560000123' && authenticated === undefined) { p.status = 'requires_action'; return changed(p, 'requires_action') }
  const hold = p.capture_method === 'manual', last4 = card === 'upi' ? '' : String(card).slice(-4)
  Object.assign(p, { status: hold ? 'requires_capture' : 'succeeded', amount_received: hold ? 0 : p.amount, last_payment_error: null })
  p.charge = { id: id('ch'), object: 'charge', captured: !hold, amount: p.amount, amount_captured: hold ? 0 : p.amount, amount_refunded: 0, fee: hold ? 0 : p.application_fee_amount ?? 0, fee_refunded: 0, reversed: 0, payment_intent: p.id,
    payment_method_details: card === 'upi' ? { type: 'upi', upi: {} } : { type: 'card', card: { brand: 'visa', last4, capture_before: hold ? now() + 7 * 86400 : null } } }
  if (save && last4 && !db.cards[p.customer].includes(card)) db.cards[p.customer].push(card)
  return changed(p, hold ? 'amount_capturable_updated' : 'succeeded')
}

const test = {
  confirm,
  cards: ({ session }) => ({ cards: db.cards[db.sessions[session]] ?? [] }),
  forget: ({ session, card }) => { const c = db.sessions[session]; db.cards[c] = (db.cards[c] ?? []).filter((x) => x !== card); return {} },
  /** Where the money of one payment ended up. */
  money: ({ intent: key }) => { const p = find('intents', key), c = p.charge; return { status: p.status, customer_paid: p.amount_received - (c?.amount_refunded ?? 0), destination: p.transfer_data?.destination ?? null,
    provider_got: p.transfer_data ? p.amount_received - (c?.fee ?? 0) - (c?.reversed ?? 0) + (c?.fee_refunded ?? 0) : 0, commission: (c?.fee ?? 0) - (c?.fee_refunded ?? 0) } },
  intents: ({ payment_id }) => Object.values(db.intents).filter((p) => p.metadata.payment_id === payment_id).map(intent),
  expire: ({ intent: key }) => { const p = find('intents', key); Object.assign(p, { status: 'canceled', cancellation_reason: 'expired' }); return changed(p, 'canceled') },
  dispute: ({ intent: key }) => { const p = find('intents', key), d = { id: id('dp'), object: 'dispute', payment_intent: p.id, charge: p.charge.id, status: 'needs_response', amount: p.amount_received }; db.disputes[d.id] = d; send('charge.dispute.created', d); return d },
  close: ({ dispute, status }) => { const d = find('disputes', dispute); d.status = status; send('charge.dispute.closed', d); return d },
  ready: ({ account }) => { const a = find('accounts', account); Object.assign(a, { details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } }); send('account.updated', a, a.id); return a },
  payout: ({ account, amount, status = 'paid' }) => { const p = { id: id('po'), object: 'payout', account, amount, status, arrival_date: now() }; db.payouts[p.id] = p; send(`payout.${status}`, p, account); return p },
  refundFails: ({ refund }) => { const r = find('refunds', refund), c = find('intents', r.payment_intent).charge; r.status = 'failed'; c.amount_refunded -= r.amount; c.reversed -= Math.min(c.reversed, r.amount); c.fee_refunded = 0; send('refund.failed', r); return r },
  /** The next `times` calls whose "METHOD path" contains `match` fail: `status`, or `drop` after doing the work. */
  fault: (x) => { faults.push({ times: 1, ...x }); return {} },
  reset: () => { faults = []; hooks = true; return {} },
  hooks: ({ on }) => { hooks = on; return {} },
  sign: ({ body, secret, t }) => ({ header: sign(body, secret, t) }),
}

const page = (title, body) => `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:18px system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem"><p><b>Local stand-in, not Stripe</b></p><h1>${title}</h1>${body}`
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' }
createServer(async (req, res) => {
  const reply = (status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type, ...cors }); res.end(type === 'application/json' ? JSON.stringify(body) : body) }
  const url = new URL(req.url, 'http://x'), chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString()
  try {
    if (req.method === 'OPTIONS') return reply(204, {})
    if (url.pathname === '/stripe.js') return reply(200, `(${browser})(${JSON.stringify(PUBLIC)})`, 'text/javascript')
    if (url.pathname === '/onboarding' && req.method === 'GET') return reply(200, page('Set up payouts', `<p>Stripe would ask for bank and identity details here.</p><form method="post" action="/onboarding?${escape(url.searchParams)}"><button style="font:inherit;padding:.75rem 1.25rem">Finish setup</button></form>`), 'text/html')
    if (url.pathname === '/onboarding' && req.method === 'POST') { test.ready({ account: url.searchParams.get('account') }); res.writeHead(303, { Location: url.searchParams.get('back') }); return res.end() }
    if (url.pathname === '/dashboard') return reply(200, page('Payout account', '<p>Stripe would show payouts and balances here.</p>'), 'text/html')
    if (url.pathname.startsWith('/_test/')) {
      const go = Object.hasOwn(test, url.pathname.slice(7)) && test[url.pathname.slice(7)]
      return go ? reply(200, go(raw ? JSON.parse(raw) : {})) : reply(404, {})
    }
    if (!/^Bearer (sk|rk)_test_/.test(req.headers.authorization ?? '')) throw new Refused(401, 'invalid_api_key', 'Use a test key with the stand-in')
    if (req.headers['stripe-version'] !== VERSION) throw new Refused(400, 'version', `Expected Stripe-Version ${VERSION}`)
    const parts = url.pathname.split('/'), named = [...parts]
    if (parts.length > 3) named[3] = ':id'
    const route = `${req.method} ${named.join('/')}`, form = Object.fromEntries(req.method === 'GET' ? url.searchParams : new URLSearchParams(raw))
    if (!api[route]) throw new Refused(404, 'unknown_url', `Unrecognized request URL (${req.method}: ${url.pathname})`)
    for (const k of Object.keys(form)) if (req.method === 'POST' ? !allowed[route]?.test(k) : k !== 'expand[]') throw new Refused(400, 'parameter_unknown', `Received unknown parameter: ${k}`)
    const fault = faults.find((x) => x.times > 0 && `${req.method} ${url.pathname}`.includes(x.match))
    if (fault) fault.times--
    if (fault && !fault.drop) throw new Refused(fault.status ?? 500, fault.code ?? 'api_error', fault.message ?? 'Something went wrong on our end')
    const key = req.headers['idempotency-key'], sent = route + parts[3] + raw, old = key && replies.get(key)
    if (old && old.sent !== sent) throw new Refused(400, 'idempotency_key_in_use', 'Keys for idempotent requests can only be used with the same parameters they were first used with.')
    let out = old
    if (!out) {
      try { out = { sent, status: 200, body: api[route](parts[3], form, req.headers['stripe-account']) } }
      catch (e) { if (!(e instanceof Refused)) throw e; out = { sent, status: e.status, body: { error: { code: e.code, message: e.message } } } }
      if (key) replies.set(key, structuredClone(out))
    }
    if (fault?.drop) return req.socket.destroy()
    reply(out.status, out.body)
  } catch (e) {
    if (!(e instanceof Refused)) console.error(e)
    if (!res.headersSent) reply(e.status ?? 500, { error: { code: e.code ?? 'api_error', message: e.message } })
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Local Stripe stand-in on http://127.0.0.1:${PORT}, webhooks to ${HOOK}`))

/** Runs in the browser in place of https://js.stripe.com: the same calls, with a list of test cards instead of a card form. */
function browser(base) {
  const post = (what, body) => fetch(`${base}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => {
    const j = await r.json()
    if (j.error) throw j.error
    return j
  })
  const cards = { 4000003560000008: 'Visa 0008, works', 4000003560000123: 'Visa 0123, asks for bank approval', 4000000000000002: 'Visa 0002, declined', 4000000000009995: 'Visa 9995, not enough money', upi: 'UPI, works for direct payments' }
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e }
  window.Stripe = () => ({
    elements: ({ clientSecret, customerSessionClientSecret }) => {
      const state = { clientSecret, heard: {} }
      state.submit = async () => ({})
      state.create = () => ({
        on: (what, go) => { state.heard[what] = go },
        async mount(at) {
          const el = typeof at === 'string' ? document.querySelector(at) : at
          const saved = customerSessionClientSecret ? (await post('cards', { session: customerSessionClientSecret })).cards : []
          state.card = make('select', { id: 'local-card' })
          for (const c of saved) state.card.append(make('option', { value: c, textContent: `Saved card ${c.slice(-4)}` }))
          for (const [value, textContent] of Object.entries(cards)) if (!saved.includes(value)) state.card.append(make('option', { value, textContent }))
          state.save = make('input', { type: 'checkbox', id: 'local-save' })
          state.box = make('div', {}, make('p', { textContent: 'Pretend payments. No real card is used, and no money moves.' }), make('label', { htmlFor: 'local-card', textContent: 'Test card' }), state.card,
            make('p', {}, state.save, make('label', { htmlFor: 'local-save', textContent: ' Save this card' })))
          state.card.style.cssText = 'display:block;width:100%;min-height:48px;margin:4px 0 12px;font:inherit;color:inherit;background:transparent;border:1px solid'
          el.replaceChildren(state.box)
          state.heard.ready?.()
        },
        destroy() { state.box?.remove() }, unmount() { state.box?.remove() },
      })
      return state
    },
    confirmPayment: async ({ elements: s }) => {
      try {
        const body = { client_secret: s.clientSecret, card: s.card.value, save: s.save.checked }
        let p = await post('confirm', body)
        if (p.status === 'requires_action') {
          const authenticated = await new Promise((done) => s.box.append(make('p', { id: 'local-bank' }, 'Your bank asks: approve this payment? ',
            make('button', { type: 'button', textContent: 'Approve', onclick: () => done(true) }), ' ', make('button', { type: 'button', textContent: 'Refuse', onclick: () => done(false) }))))
          document.getElementById('local-bank').remove()
          p = await post('confirm', { ...body, authenticated })
        }
        return { paymentIntent: p }
      } catch (error) { return { error: { type: 'card_error', message: error.message ?? 'The stand-in is not running.' } } }
    },
  })
}
