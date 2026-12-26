import { env } from './env'
import { t } from './i18n'

/** The few parts of Stripe.js this app uses. Loaded from Stripe itself, as it requires, and only when someone pays. */
type Element = { mount: (at: HTMLElement) => void; destroy: () => void; on: (what: 'ready' | 'loaderror', go: (e?: unknown) => void) => void }
export type Elements = { create: (kind: 'payment', options?: object) => Element }
export type Stripe = {
  elements: (o: { clientSecret: string; customerSessionClientSecret?: string; appearance?: object; locale?: string }) => Elements
  confirmPayment: (o: { elements: Elements; confirmParams: { return_url: string }; redirect: 'if_required' }) => Promise<{ error?: { type?: string; message?: string }; paymentIntent?: { status: string } }>
}
declare global { interface Window { Stripe?: (key: string) => Stripe } }

let loading: Promise<Stripe> | undefined
export function loadStripe(): Promise<Stripe> {
  loading ??= new Promise<Stripe>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = env.stripeJs
    s.onload = () => window.Stripe ? resolve(window.Stripe(env.stripeKey)) : reject(new Error(t.pay.noForm))
    s.onerror = () => { s.remove(); reject(new Error(t.pay.noForm)) }
    document.head.append(s)
  }).catch((e) => { loading = undefined; throw e })
  return loading
}

/** The payment form in the colours of the page around it. */
export function appearance() {
  const css = getComputedStyle(document.documentElement), color = (name: string) => css.getPropertyValue(`--${name}`).trim()
  return {
    theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'stripe',
    variables: { colorPrimary: color('sign'), colorBackground: color('panel'), colorText: color('ink'), colorTextSecondary: color('soft'), colorDanger: color('danger'), borderRadius: '8px', fontSizeBase: '18px', spacingUnit: '5px' },
  }
}
