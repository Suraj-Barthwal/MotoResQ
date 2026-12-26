# Architecture

```
Browser (Next.js) --- sign-in ---> Supabase Auth
   |  |                                  |  publishes signing keys (JWKS)
   |  +-- private channels <-- Supabase Realtime
   |                                     v
   +------- HTTPS + access token --> C++ server (Drogon) ---> Postgres + PostGIS
                                         +--> Stripe, Resend, browser push services
```

## A request
1. `serve()` in `server/src/api/app.cpp` applies the rate limits: per account when signed in, per address when not (many phones can share one mobile address).
2. The token is verified against cached JWKS keys. Only ES256 and RS256 are accepted, and the algorithm is taken from our key, not from the token. An unknown key id triggers at most one refresh every 30 seconds.
3. Role, suspension and ownership are read from Postgres.
4. The handler validates input with `Fields`, which reports every bad field at once.
5. Changes that touch several rows run in `in_transaction()`, which replies only after the commit is confirmed.

Errors always look like `{"error": {"code", "message", "request_id", "fields"?}}`. The same request id is in the JSON log line.

## Roles
| Change | Only way it happens |
|---|---|
| Sign up | Always a customer; sign-up metadata is ignored except for the name |
| Customer to provider | An admin approves the application |
| Customer to driver | Accepts an invitation sent to their verified email by an approved provider |
| Customer to admin | An existing admin, or `private.grant_first_admin()` once |

## First admin
Sign up in the app and confirm the email. Then run this in the Supabase SQL editor. It works only while there is no admin.

```sql
select private.grant_first_admin('you@example.com');
```

## Maps and cities

The server loads every `<city>.graph` (roads) and `<city>.places.tsv` (search) in `DATA_DIR` at start. To add a city:

1. Build both files with `tools/build_graph.py` and `tools/build_places.py`. Each file starts with its usage; the Overpass query is in the second.
2. Put them in `server/data/`, named after the city's id.
3. Add the city to `public.cities` in a new migration.

`GET /v1/providers/nearby` lets PostGIS find who can help, then runs A* for each on worker threads and ranks them in `domain/matching.cpp`. Prices come only from `domain/pricing.cpp`.

The browser draws tiles from the style in `NEXT_PUBLIC_MAP_STYLE_LIGHT` and `_DARK`. Left empty, it uses OpenFreeMap, which needs no key but has no uptime guarantee. Use MapTiler or Stadia in production, with the key limited to your domains.

## Requests and offers

`domain/trip.cpp` is the only list of allowed changes. `lock_trip()` locks the trip row and `move()` applies one change and writes `trip_events` in the same transaction. Locks are always taken in the order trip, provider, driver, stock.

`dispatch()` offers a searching trip to the next provider. It runs right after a request, a decline or a give-up. A timer checks Postgres every second for offers past their deadline and searches that were interrupted, so a crash or deploy only delays them.

With `DEMO_MODE=true`, demo providers accept after 4 seconds, and their driver does the whole job along the real route (`simulator.cpp`). Without it they are never listed or asked. The server refuses to start with it in production.

## Live tracking

1. The driver's browser posts its position every 4 seconds during a job, or every 20 while waiting (`client/src/lib/reporting.ts`).
2. The server checks it, finds it on the route, updates the ETA, and finds a new route if the driver left the old one (`track()` in `live.cpp`, `domain/progress.cpp`).
3. After the change is saved, it sends the news to each person's private Realtime channel: `user:{id}` or `provider:{id}`. `private.can_listen()` decides who may join a channel, and browsers can never send on one.
4. The other screens glide the marker to the new place. `trip_live` holds the latest progress, so a restart loses nothing.

**Limits of a web app.** Phones pause web pages when the screen locks or another app is in front, so tracking stops then. The driver page keeps the screen on where the browser allows it and says so on screen. Customers see "No signal from your helper" after 25 seconds. Reliable tracking with a locked phone needs a native app.

**Photos** go from the browser straight to private storage, redrawn first, which removes the location a camera stores in the file. The server checks that the file belongs to the sender and hands out links that last 10 minutes.

`SUPABASE_SECRET_KEY` on the server is needed for both. It is required in production and must never reach the client.

## Dashboards
- **Provider** (`/provider?tab=…`): now, history, earnings, prices, drivers, reviews, business. New requests appear on every tab.
- **Admin** (`/admin?tab=…`): live, trips, reports, providers, people, payments, figures, services, settings. The live tab asks the server every 5 seconds.
- **Documents** are uploaded from the browser to the private `provider-documents` bucket. The server checks the path belongs to the sender and gives out links that last 10 minutes.
- **Opening hours** are checked in the database by `private.open_now()`, so search and matching always agree.
- Every admin change is written to `audit_logs`. An admin never sees a trip's PIN, and sees its messages only after somebody reported a problem.
- New kinds of service still need a migration. The admin page edits the existing ones.

## Notifications
- `server/src/api/notify.cpp` writes a row in `notifications` with the change itself. The bell in the header hears about it through the person's private channel.
- A timer every 2 seconds sends waiting push messages and receipts, and tries again with growing pauses. A device that has gone is forgotten.
- `server/src/notify/webpush.cpp` encrypts each message (RFC 8291) and signs it with `VAPID_PRIVATE_KEY`. `client/src/app/sw.js/route.ts` shows it, and also serves the offline page with the 112 and 108 buttons.
- `server/src/notify/channels.hpp` holds the interfaces for email (`Mailer`, done with Resend) and text messages (`Texter`, for later).

## Layout
| Path | Contents |
|---|---|
| `client/src/app` | Pages. `client/src/lib/i18n.ts` holds all wording |
| `client/src/proxy.ts` | Session refresh and redirects (Next.js 16 name for middleware) |
| `server/src/api` | Endpoints and shared request handling |
| `server/src/auth` | Token verification |
| `server/src/routing` | A* over the OpenStreetMap graph in `server/data` |
| `supabase/migrations` | Schema and security. Never edit an applied file; add a new one |
| `tools/local-stack` | Postgres, PostGIS and Supabase Auth, Realtime and Storage without Docker |

Map data © OpenStreetMap contributors, ODbL.

## Payments
- **Interface:** `server/src/payments/gateway.hpp` is all the server needs from a payment company. `stripe.cpp` implements it. A Razorpay version would implement the same functions, and the client would need its form.
- **Order of work:** a trip change records what should happen to the money in the same transaction (`payments.todo`). A timer carries it out within a second and retries with growing pauses. A crash in between loses nothing.
- **Truth:** webhooks are verified, stored by event id and answered at once. Each only triggers a question to Stripe about the present state, so late, repeated or reordered events do no harm.
- **Card:** the price is held at booking and no provider is asked before that. Completion captures it, a free cancellation releases it, and a late cancellation captures only the fee. If the hold is missing at the end, the amount becomes due and blocks the next request.
- **Split:** destination charges, because Stripe does not support separate transfers in India. The provider's account is fixed when the hold is made, so if another provider takes over, the old hold is released and the customer confirms again.
- **No payout account:** the platform keeps the provider's share. Admin > Payments > Owed to providers lists these; pay them by bank transfer and enter the reference.
- **Cash:** recorded with the commission the provider owes. Admin > Payments > Owed to us shows the sum per provider; collect it yourself and mark it as received. Nothing is taken automatically.
- **Disputes:** shown under Needs attention and answered in the Stripe dashboard. Stripe takes a lost dispute from the platform; recovering the provider's part is done by hand there.
- **UPI:** Stripe's documentation lists UPI only for businesses outside India.

### Setting up Stripe (test mode)
1. In the Stripe dashboard, turn on test mode or a sandbox, then Connect. In the Connect onboarding options allow India and the Express dashboard.
2. Copy the secret key to `STRIPE_SECRET_KEY` in `.env` and the publishable key to `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` in `client/.env.local`. Delete `STRIPE_API_BASE` and `NEXT_PUBLIC_STRIPE_JS`.
3. Locally, run `stripe listen --forward-to localhost:8787/v1/webhooks/stripe --forward-connect-to localhost:8787/v1/webhooks/stripe` and put the `whsec_` value it prints in `STRIPE_WEBHOOK_SECRET`.
4. When deployed, add two webhook endpoints for `https://YOUR-API/v1/webhooks/stripe`: one for your account (`payment_intent.*`, `charge.refunded`, `refund.*`, `charge.dispute.*`) and one for connected accounts (`account.updated`, `payout.*`). Put both secrets in `STRIPE_WEBHOOK_SECRET`, separated by a comma.
5. Going live means the same steps with live keys.
