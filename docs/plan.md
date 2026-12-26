# Build plan

| Phase | Result | Status |
|---|---|---|
| 1 | Monorepo, schema, API contract, sign-in, roles, provider approval, driver invitations | Built |
| 2 | MapLibre map, address search, A* routes, nearby providers with real prices and ETAs | Built |
| 3 | Requests, one-at-a-time offers with stored deadlines, trip states, re-matching, prices and stock, basic driver screen | Built |
| 4 | Driver map and navigation, live positions, chat, photos, share links, SOS, ratings, simulator | Built |
| 5 | Stripe authorise and capture, Connect split, refunds, webhooks, cash | Built, tested against a local stand-in; not yet against Stripe |
| 6 | Provider and admin dashboards: hours, documents, history, reviews, live operations, trips, reports, services, settings, commission, figures | Built |
| 7 | Push and email, accessibility audit, Playwright core flow, Dockerfile, `render.yaml`, CI, [deployment guide](deployment.md), public demo (below) | Built; the Docker image and CI have not been run, and nothing is deployed |

## Decisions
- **Closed database.** Browser roles have no grants and no policies on any table. Everything goes through the C++ API, so there is one place to get permissions right. Row Level Security stays on as a second lock.
- **Roles live in `profiles.role`,** never in the token. A suspension or removal applies on the next request.
- **Timers live in Postgres** (`trip_offers.expires_at`, `trips.search_deadline`), so a restart loses nothing.
- **Unique indexes back up the row locks:** one accepted provider per trip, one open trip per driver and per customer.
- **Police and fire are helplines only.** The source project simulated patrol units; showing those would imply official services were notified.
- **Demo listings** are marked `is_demo`, lose their real brand names, and cannot hold a phone number (a database check enforces this).
- **From uber-main:** the find, choose, confirm, pay, history flow. Not kept: it let the browser set the price and mark the ride paid.
- **From MotoResQ:** the Dehradun domain and its three-sided flow (customer, provider, delivery).
- **Search and place names run on our own server** from OpenStreetMap data, so there is no per-search fee and customer locations are not sent to a geocoding company. It knows roads, areas and landmarks, not house numbers.
- **ETA** is the driver's A* route, through the pump when something is collected, plus 3 minutes at the pump. It does not know about live traffic.
- **The price** charges the road distance from the provider to the customer, plus the distance to the destination for a tow.
- **One offer at a time.** The customer's choice first, then the best within 5, 10 and 20 km. Nobody is asked twice for the same request. The search ends when nobody is left or after 5 minutes.
- **A provider is offered only as many requests as it has free drivers.** Pending offers and accepted jobs without a driver each count as one.
- **The quote is a ceiling.** A cheaper provider lowers the price; a dearer one is paid the quoted price and sees that before accepting.
- **Cancelling:** always free with cash, because there is no way to collect a fee. With a card, Rs 50 from 2 minutes after the driver sets off. Not possible once work has started. The amounts are in `platform_settings`.
- **A provider who gives up a job** before the work starts triggers a new search. After that the trip ends as `cancelled_by_provider`.
- **Trying again** after nobody was found makes a new trip at the same price, so end states stay final.
- **PIN:** five tries, then only the customer can ask for a new one.
- **Live updates come through Supabase Realtime.** Screens still ask the server every 10 to 15 seconds, and every 2 to 3 while Realtime is unavailable, so nothing depends on it.
- **Live channels belong to people, not trips.** The server addresses each update to whoever is on the trip at that moment. With one channel per trip, a driver who was replaced would keep hearing it.
- **A new route** needs two positions in a row off the line; one wild reading proves nothing. The ETA stops counting down after 30 seconds without a signal, and the screen says so.
- **Position history** keeps at most one point every 15 seconds.
- **Offline driver:** positions and the stages up to "arrived" are saved on the phone and sent later. The PIN and finishing need a signal, because the server checks them.
- **Share links** last 12 hours, or until an hour after the job, and can be stopped. They never show a phone number, price, PIN, note or chat.
- **Ratings:** the customer's stars count for the provider and the driver. Once each, within 7 days.
- **SOS** opens the numbers to call and what to read out. It does not claim that anyone was alerted.
- **Demo drivers** move at 4 times real speed (`DEMO_SPEED`) and skip the PIN.
- **Payment company:** Stripe, chosen on 26 December 2026 knowing that Stripe accounts in India are invite-only and that its documentation lists UPI only for businesses outside India. Razorpay stays possible behind `server/src/payments/gateway.hpp`.
- **Opening hours** decide who is asked: a provider who is online but closed gets no requests. Hours use the city's time zone.
- **What a provider changes alone:** phone, travel distance, services, hours, prices and stock. Name, address and location were part of the approval, so they stay fixed.
- **Approving without documents is possible.** The admin sees that none were sent. An accepted document cannot be removed by the provider.
- **Reports:** the customer and the provider can each report a problem for 30 days. The admin's answer goes only to the one who asked. An admin can read a trip's messages only once somebody has reported it.
- **Ending a stuck trip:** an admin can end any running trip with a reason. The customer pays nothing and it does not count against the provider.
- **Cash commission:** providers owe it, the admin sees the sum per provider and records the payment. Nothing is taken automatically.
- **Figures** count a trip on the Indian day it was requested. Requests whose card was never confirmed are left out. Demo trips count only while demo mode is on.
- **Emergency services** can be reworded by an admin but not priced or switched off.
- **Payments stay on the local stand-in** until the owner adds Stripe test keys. Nothing has run against Stripe yet.

- **Notifications** are written in the same transaction as the change they report. A timer sends push messages and receipts afterwards, so a slow push service never delays a trip.
- **Push messages** are encrypted by our own server for each device (Web Push with VAPID). No notification company is involved.
- **Email receipts** go through Resend and only to confirmed addresses. Text messages have an interface (`Texter`) and no implementation yet.
- **An account is verified** when its email or its phone number is confirmed.

- **Location:** the app listens for up to 8 seconds and keeps the best reading. One vaguer than 150 m, usual on a computer without GPS, only shows an area on the map: nothing is searched or booked until the person searches for their place or confirms the pin. One vaguer than 5 km, usual on a computer with its Wi-Fi off, is not used at all and the app says how to improve it. A driver's reading vaguer than 500 m keeps them online but does not move them.
- **Look:** black on white with grey fills, chosen by the owner on 26 December 2026 after Uber's website. The name, icon and drawings are our own. Red is kept for emergencies and mistakes.

## Public demo (built, not deployed)
Anyone can open a link and try the customer's side of the core flow alone. How to set it up: [deployment.md](deployment.md#public-demo).

**A separate site, never a switch on the real one.** It has its own web address, client, server and Supabase project. Production keeps refusing `DEMO_MODE` and `STRIPE_API_BASE`.

| Part | How it works |
|---|---|
| Server setting | `APP_ENV=demo` has the same https and origin checks as production, requires demo mode and the payments stand-in, and refuses real Stripe, email and push keys |
| Database mark | `supabase/demo.sql` marks the database. A demo server refuses one without the mark, and a production server refuses one with it |
| What is open | A short list in `server/src/api/demo_site.cpp`. Everything else, including applying as a provider, answers no |
| Visitors | A Supabase guest account at one press, without email or phone |
| Payments | The stand-in runs beside the server. Visitors pick a pretend card from a list; there is no field for a card number |
| Warning | On every page: "Demo. No real help will come. In an emergency call 112." The 112 and 108 buttons stay real |
| Privacy | GPS, photos and free text are off. Everything is erased daily and at each server start |

**Not in this version:** trying the provider, driver and admin sides. Shared accounts would let visitors see and change each other's trips.
