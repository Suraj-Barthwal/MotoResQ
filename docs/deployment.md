# Putting MotoResQ online

You create every account and enter every key yourself. Nothing here has been deployed yet. Do the steps in this order: later ones need values from earlier ones.

## What it costs each month
Prices were read from each company's site on 26 December 2026. They exclude tax and can change.

| Part | Plan | Per month |
|---|---|---|
| Render, server | 0.5 CPU, 512 MB, always on | [$7](https://render.com/pricing) |
| Render, client | 0.5 CPU, 512 MB | [$7](https://render.com/pricing) |
| Supabase | Pro. The Free plan [pauses a project after a week without use](https://supabase.com/pricing) | [$25](https://supabase.com/pricing) |
| Map tiles | Stadia Maps, the cheapest plan that [allows commercial use](https://stadiamaps.com/pricing/) (MapTiler: [$30](https://www.maptiler.com/cloud/pricing/)) | $20 |
| Email | Resend Free: [3,000 a month, at most 100 a day](https://resend.com/pricing) | $0 |
| Stripe | No monthly fee. [2% for cards issued in India, 3% for others](https://stripe.com/in/pricing), before Connect fees | per payment |
| **Total** | | **about $59** |

Extra: a domain name, and text messages if you turn on phone sign-in. The public demo adds about $14 for its two Render services, plus its own Supabase project.
To try things first, Supabase Free and OpenFreeMap (no key) bring it down to about $14.

## 1. GitHub
1. Create a private repository and push this folder to its `main` branch. `.gitignore` keeps `.env`, `client/.env.local` and builds out; check with `git status` before the first commit.
2. In `render.yaml` (and `render.demo.yaml`) replace `OWNER` with your GitHub name in small letters.
3. Wait for the **ci** workflow under *Actions*. The first run compiles every C++ library and is slow. It publishes `ghcr.io/OWNER/motoresq-server`.
4. The image is private. Create a token at *Settings > Developer settings > Personal access tokens (classic)* with only `read:packages`, for Render.

## 2. Supabase
1. Create a project in **Southeast Asia (Singapore)**. Keep the database password.
2. Create the tables from this folder. The second command asks for the password:
   ```powershell
   npx supabase link --project-ref YOUR_REF
   npx supabase db push
   ```
   Do **not** run `supabase/seed.sql` or `supabase/demo.sql` here. They are for development and for the demo project.
3. *Authentication > URL Configuration*: set the site URL to your client's address and add `https://YOUR-CLIENT/auth/callback` to the redirect URLs.
4. *Authentication > Sign In / Providers*: keep **Confirm email** on. Leave **anonymous sign-ins off**.
5. *Authentication > Emails > SMTP*: enter your email company's details (step 4). Supabase's own sender allows [2 emails an hour](https://supabase.com/docs/guides/auth/auth-smtp), which is only enough to try.
6. *Realtime > Settings*: turn off **Allow public access**, so every channel is private.
7. Copy these for step 5:

| Value | Where |
|---|---|
| `DATABASE_URL` | *Connect > Session pooler* (port 5432). Put in the password and add `?sslmode=require` at the end. The direct address works only over IPv6 |
| `SUPABASE_URL` | *Settings > API* |
| `SUPABASE_SECRET_KEY` | *Settings > API Keys > Secret key*. Server only |
| Publishable key | *Settings > API Keys*. For the client |

## 3. Stripe
1. Follow *Setting up Stripe* in [architecture.md](architecture.md#setting-up-stripe-test-mode). New accounts in India are by invitation.
2. Begin with test keys. Without `STRIPE_SECRET_KEY` the app runs with cash only.
3. Once the server has an address, add **two** webhook endpoints, both to `https://YOUR-SERVER/v1/webhooks/stripe`:
   - your account: `payment_intent.*`, `charge.refunded`, `refund.*`, `charge.dispute.*`
   - connected accounts: `account.updated`, `payout.*`

   Put both signing secrets in `STRIPE_WEBHOOK_SECRET`, separated by a comma.

## 4. Email, push and maps
- **Email:** create a Resend account, verify your domain, and create an API key for `EMAIL_API_KEY`. `EMAIL_FROM` is for example `MotoResQ <receipts@your-domain>`. For Supabase's SMTP use Resend's SMTP details. Without a key, receipts stay in the app only.
- **Push messages:** run `node tools/vapid.mjs` and use the value it prints. Make a new one for production and keep it: changing it silences every device until its owner turns notifications on again.
- **Maps:** create a Stadia Maps or MapTiler key, limit it to your domains, and use the light and dark style links.

## 5. Render
1. *Workspace Settings > Container Registry Credentials*: add one named `github`, with your GitHub name and the token from step 1.
2. *New > Blueprint*, choose the repository. Render reads `render.yaml` and asks for the values below.
3. Render adds letters to a name that is taken. After the first deploy, check both addresses and correct the ones that name them. The client has to be built again after any change to a `NEXT_PUBLIC_` value: *Manual Deploy*.

| Service | Setting | Value |
|---|---|---|
| server | `APP_URL`, `ALLOWED_ORIGINS` | The client's address, without a slash at the end |
| server | `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Step 2 |
| server | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Step 3, or empty for cash only |
| server | `VAPID_PRIVATE_KEY`, `EMAIL_API_KEY`, `EMAIL_FROM` | Step 4 |
| client | `NEXT_PUBLIC_API_URL` | The server's address |
| client | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Step 2 |
| client | `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_test_…`, later `pk_live_…`. Empty: cash only |
| client | `NEXT_PUBLIC_MAP_STYLE_LIGHT`, `NEXT_PUBLIC_MAP_STYLE_DARK` | Step 4 |

4. On the server's *Settings* page copy the **Deploy Hook** and save it on GitHub under *Settings > Secrets and variables > Actions* as `RENDER_DEPLOY_HOOK`. From then on a push to `main` that passes every test goes live by itself.
5. Open `https://YOUR-SERVER/ready`. It must say `{"database":true}`. If the server does not start, its log lists each wrong setting by name.

## 6. Your first admin
Sign up in the app, confirm the email, then run this in the Supabase SQL editor. It works only while there is no admin:

```sql
select private.grant_first_admin('you@example.com');
```

Then approve providers under *Admin > Providers* and check the prices, commission and fees under *Services* and *Settings*.

## 7. Google sign-in (optional)
1. In Google Cloud, create an OAuth client of type *Web application*. Its redirect address is `https://YOUR_REF.supabase.co/auth/v1/callback`.
2. Enter the client ID and secret in Supabase, *Authentication > Sign In / Providers > Google*.
3. Set `NEXT_PUBLIC_AUTH_GOOGLE` to `true` on the client and deploy it again.

Phone sign-in works the same way with `NEXT_PUBLIC_AUTH_PHONE`, once an SMS company is set up in Supabase. India also requires the sender and message templates to be registered.

## 8. Your own domain
1. Add `www.your-domain` to the client and `api.your-domain` to the server under *Settings > Custom Domains*, and create the DNS records Render shows.
2. Change `APP_URL`, `ALLOWED_ORIGINS`, `NEXT_PUBLIC_API_URL`, the Supabase URL settings and both Stripe webhook addresses. Limit the map key to the new domain.

## 9. Going live
- [ ] Loose petrol: confirm in writing with the pumps and their oil company that delivering it is allowed, and in which containers.
- [ ] A full job on three phones with Stripe **test** keys: hold, charge, refund, a declined card and one that asks for bank approval. Compare the amounts in Stripe with *Admin > Payments*.
- [ ] Swap the test keys for live ones: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (from new live endpoints) and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`. Nothing else changes.
- [ ] One small real payment and its refund.
- [ ] Privacy policy, terms and a support contact, checked by someone who knows Indian law. The app has none yet.
- [ ] Supabase backups are on, and you know how to restore one.
- [ ] Render notifications are on for failed deploys and health checks.

## Updating
- Database changes first: add a file to `supabase/migrations`, run `npx supabase db push`, then push the code. Keep each change readable by the version still running.
- Render starts the new server before it stops the old one. Trips and countdowns live in the database, so none are lost.
- To go back, choose an earlier deploy in Render and press *Rollback*.

## Public demo
A separate site where anyone can try the customer's side with demo helpers and pretend money. It refuses to start on the real database, and the real server refuses to start on the demo's.

1. Create a **second** Supabase project in Singapore. Run the migrations as in step 2, then `supabase/seed.sql` and `supabase/demo.sql` in its SQL editor, in that order.
2. *Authentication > Sign In / Providers*: turn **anonymous sign-ins on** and email sign-ups **off**.
3. In Render, *New > Blueprint*, and give `render.demo.yaml` as the path. `PUBLIC_URL` is the demo server's own address, and `NEXT_PUBLIC_STRIPE_JS` is that address followed by `/demo-pay/stripe.js`.
4. Save its deploy hook on GitHub as `RENDER_DEMO_DEPLOY_HOOK`.

Everything visitors do is erased once a day and whenever the server restarts. Supabase allows [30 guest sign-ins an hour from one address](https://supabase.com/docs/guides/auth/auth-anonymous) unless you change it.

To try it on this computer, with the normal local stack running:

```powershell
wsl -d Ubuntu bash tools/local-stack/demo.sh
```
```powershell
cd client; npm run build:demo; cd ../tests; npm run demo
```
