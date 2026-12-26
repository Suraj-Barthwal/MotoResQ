# MotoResQ

Connects stranded vehicle owners with nearby petrol pumps, mechanics and tow trucks. Next.js client, C++20 server, Supabase.
To put it online, follow [docs/deployment.md](docs/deployment.md).
See [docs/plan.md](docs/plan.md) for what is built, [docs/architecture.md](docs/architecture.md) for how it works and [docs/openapi.yaml](docs/openapi.yaml) for the API.

## Run it locally (Windows)

You need Node 22+, Visual Studio 2022 Build Tools with C++, and WSL with Ubuntu.

**1. Database and sign-in.** Without Docker, in Ubuntu from the repository folder:

```bash
bash tools/local-stack/setup.sh     # once, downloads into ~/.motoresq-dev
bash tools/local-stack/start.sh     # keep it running; --reset wipes the local database
```

With Docker, `npx supabase start` replaces both.

The start script prints `SUPABASE_SECRET_KEY`. Put it in `.env` in the next step: live tracking and photos need it.

**2. Server.** In PowerShell. The first build compiles OpenSSL and Drogon and takes a while; later builds take seconds.

```powershell
copy .env.example .env
powershell -ExecutionPolicy Bypass -File tools\server.ps1 build
powershell -ExecutionPolicy Bypass -File tools\server.ps1 run
```

**Payments stand-in.** In another PowerShell window. It plays Stripe with test cards and no real money; skip it once you have Stripe keys.

```powershell
node tools/stripe-local.mjs
```

**3. Client.**

```powershell
cd client
copy .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000. Confirmation emails appear at http://127.0.0.1:54321/mail (light stack) or http://127.0.0.1:54324 (Supabase CLI).
To try a whole job alone, book with a provider marked as demo: its driver comes to you along real roads (`DEMO_MODE`, `DEMO_SPEED`).
To get push messages, run `node tools/vapid.mjs`, add the line it prints to `.env` and restart the server. Receipts appear on the same page as the confirmation emails.
To make yourself the first admin, see [docs/architecture.md](docs/architecture.md#first-admin).

## Tests

```powershell
powershell -File tools\server.ps1 test   # C++: tokens, validation, configuration, A* against Dijkstra
cd client; npm test; npm run lint; npm run typecheck
cd tests; npm install; npm run rls; npm run api   # need the stack, the server, the payments stand-in and SUPABASE_SECRET_KEY
cd tests; npm run restart   # crash and demo-driver tests; stop the server first, it starts its own
cd tests; npx playwright install chromium; npm run e2e   # also needs the client running
cd client; npm run build:demo; cd ../tests; npm run demo   # public demo; also needs tools/local-stack/demo.sh
```

GitHub Actions runs all of these on every push (`.github/workflows/ci.yml`).

## With Docker
`docker compose up` runs the server, client and payments stand-in after `npx supabase start`. See the notes at the top of [docker-compose.yml](docker-compose.yml). This has not been tried yet.

The integration tests refuse to run against anything but this machine.
