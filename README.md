# Grove Spoke Dispatch

A bridge service that pushes Grove Bedding's **Open Purchase Orders** from
Cin7 Omni into **Spoke Dispatch** (Circuit for Teams) as schedulable delivery
stops. Scotland-only by design — POs delivering to English, Welsh or NI
postcodes are filtered out before they reach Spoke.

This service is a sibling to `Grove-PDF-Router` and `Grove-Bedding-Dashboard`.
It runs as serverless Node.js on Vercel and is consumed by the dashboard's
dispatch page through a thin `spoke-dispatch-connection/` proxy.

## What this is (Session 1 scope)

The backend foundation only — no UI yet. Specifically:

- Cin7 Omni Purchase Orders fetcher (Open status only)
- Scottish-postcode validator via the postcodes.io free API
- Geocoder (lat/lng) for every PO — needed for map pins later
- Spoke Dispatch (Circuit) API client
- Connection-test endpoints for both APIs
- Push and unpush endpoints (Cin7 PO → Spoke Stop, and back out)
- Firestore tracking of which POs have been pushed (idempotency)

The dashboard UI (three-pane map view, drag-and-drop) is **Session 3**.

---

## How it works

```
        ┌──────────────────┐
        │   Cin7 Omni      │  GET /PurchaseOrders?where=Status='Open'
        │  PurchaseOrders  │
        └────────┬─────────┘
                 │
                 ▼
        ┌──────────────────┐  postcodes.io lookup
        │  Grove Spoke     │  ─→  is postcode Scottish?
        │  Dispatch        │  ─→  what's the lat/lng?
        │  (this repo)     │
        └────────┬─────────┘
                 │
                 ▼
        ┌──────────────────┐  POST /plans/{date}/stops
        │  Spoke Dispatch  │     with full address, recipient,
        │  (Circuit)       │     order info, package count
        └──────────────────┘
                 │
                 ▼
        ┌──────────────────┐
        │  Firestore       │  spokeDispatch/{cin7PoId}
        │  push tracking   │  status: pushed | failed | removed
        └──────────────────┘
```

### Scottish-postcode logic

We do **not** maintain a hand-curated list of Scottish postcodes. Instead,
every postcode is looked up via `https://api.postcodes.io/postcodes/{pc}`
(free, no auth) which returns a `country` field derived from Royal Mail +
Office for National Statistics data. That handles border cases (e.g. TD15
Berwick is England, TD1 Galashiels is Scotland) automatically — better than
any prefix list could.

A postcode is "Scottish" if and only if `country === "Scotland"`. Unresolved
postcodes (404 from postcodes.io, or network failure) are treated as
**non-Scottish** to fail safe.

### Plan-per-day model

When a PO is pushed, we look for a Spoke Plan with title `Scotland YYYY-MM-DD`
(matching the PO's ETD). If none exists for that date, we create one. The PO
becomes a Stop on that plan. Multiple POs with the same ETD share the same
plan.

This matches the user's mental model ("Thursday's run") and gives Spoke a
natural unit to optimise.

---

## API endpoints

All endpoints return JSON. CORS is open (`Access-Control-Allow-Origin: *`)
because the dashboard frontend calls them.

| Method | Path | Purpose |
|--------|------|---------|
| GET    | `/api/status`              | Health check: shows which env vars are set |
| GET    | `/api/cin7-test`           | Verifies Cin7 credentials, fetches one PO sample |
| GET    | `/api/spoke-test`          | Verifies Spoke API key, lists drivers + depots |
| GET    | `/api/postcode-check?postcode=EH4+3LU` | Tests the Scottish filter |
| POST   | `/api/postcode-check`      | Bulk postcode check: body `{"postcodes":[...]}` |
| GET    | `/api/cin7-pos`            | List Open POs, enriched with geo + push status |
| GET    | `/api/spoke-plans`         | List Spoke plans in a date window |
| GET    | `/api/spoke-stops?planId=plans/abc` | Stops on a specific plan (for map drawing) |
| POST   | `/api/push-po`             | Push a Cin7 PO to Spoke. Body: `{"cin7PoId":"1234"}` |
| POST   | `/api/unpush-po`           | Remove a PO's stop from Spoke. Body: `{"cin7PoId":"1234"}` |

### `/api/cin7-pos` query parameters

- `onlyScottish=true` — return only Scottish postcodes (default: false; returns all)
- `onlyWithEtd=true` — return only POs with an ETD populated (default: false)
- `onlyOpen=true` — Cin7 status filter (default: true; pass `false` to include all)
- `max=500` — safety cap on rows returned (default: 1000, max: 5000)

### `/api/push-po` body

```json
{ "cin7PoId": "1234", "force": false }
```

`force: true` bypasses the "already pushed" check. Use sparingly — normally
you'd want the idempotency.

Failure reasons (HTTP 422 unless noted):

- `no_etd` — PO has no Estimated Delivery Date in Cin7
- `no_postcode` — PO has no delivery postcode
- `not_scottish` — Postcode resolves to England/Wales/NI/unknown
- `already_pushed` (HTTP 409) — Use `force: true` to override
- `po_not_found` (HTTP 404) — Cin7 doesn't know this ID
- `push_failed` (HTTP 5xx) — Spoke API error; see `error` field

---

## Local development

```bash
# Clone, install
git clone https://github.com/level-one-ai/Grove-Spoke-Dispatch
cd Grove-Spoke-Dispatch
npm install

# Set up env (see .env.example)
cp .env.example .env
# Edit .env with your credentials

# Run locally
npx vercel dev
# Then hit http://localhost:3000/api/status
```

---

## Deployment to Vercel

1. Push this repo to GitHub: `github.com/level-one-ai/Grove-Spoke-Dispatch`
2. In Vercel, **Add New Project** → import the repo
3. Framework preset: Other / leave blank
4. Build command: leave default (none needed)
5. Output directory: leave default
6. Set environment variables (Production, Preview, Development all checked):

   | Variable | Value |
   |----------|-------|
   | `CIN7_API_USERNAME` | (your Cin7 Omni API username) |
   | `CIN7_API_KEY` | (your Cin7 Omni API connection key) |
   | `SPOKE_API_KEY` | (generated in Spoke → Settings → Integrations → API) |
   | `FIREBASE_PROJECT_ID` | `grove-pdf-router` (or your dedicated Spoke project) |
   | `FIREBASE_CLIENT_EMAIL` | (from the Firebase service account JSON) |
   | `FIREBASE_PRIVATE_KEY` | (full private_key from the JSON, including BEGIN/END lines) |

   The Firebase service account needs **Cloud Datastore User** at minimum.
   You can re-use the existing router's service account — there's no conflict
   because we write to a separate collection (`spokeDispatch`).

7. Deploy.
8. Verify in this order (hit each URL once):
   - `https://<your-deployment>.vercel.app/api/status`
     → All env values should be `true`.
   - `https://<your-deployment>.vercel.app/api/cin7-test`
     → Should return `ok: true` and a sample PO.
   - `https://<your-deployment>.vercel.app/api/spoke-test`
     → Should return `ok: true` and your drivers/depots.
   - `https://<your-deployment>.vercel.app/api/postcode-check?postcode=EH1+1YZ`
     → Should return `scottish: true`.
   - `https://<your-deployment>.vercel.app/api/postcode-check?postcode=SW1A+1AA`
     → Should return `scottish: false`.

---

## Wiring into the dashboard

See the separate `dashboard-connection-patch/` directory in the zip you
received. It contains:

1. A `spoke-dispatch-connection/` folder to drop into the dashboard repo
2. The rewrites to add to the dashboard's `vercel.json`
3. The env var to add to the dashboard's Vercel project
   (`SPOKE_DISPATCH_BASE_URL` pointing at this service's deployment URL)

The frontend will then call `/api/spoke-dispatch/...` on the dashboard, which
proxies to this service — exactly the same pattern as the PDF Router.

---

## What's NOT in this build yet

These are future-session work:

- **Session 2** — Bulk push button (auto-push all Open + Scottish + ETD POs in one go), proper retry logic, cron for auto-pushing nightly
- **Session 3** — Dashboard UI: three-pane Leaflet map, lists, pin clustering
- **Session 4** — Drag-and-drop add/remove from routes (this exists as raw API
  endpoints already — `push-po` / `unpush-po` — but no UI to drive them)

---

## Pre-deployment review notes (May 14, 2026)

Fixes applied during deep-search verification before initial push:

1. **Cin7 WHERE clause casing** — changed `Status='Open'` to `status='Open'`.
   Cin7 Omni's WHERE clauses are case-sensitive and use camelCase field names
   matching JSON response keys (confirmed against the existing PDF Router's
   working Cin7 calls). PascalCase would silently return zero rows.
2. **Integer ID quoting in WHERE clauses** — `fetchPurchaseOrderById` used
   `where=id='1234'` (quoted), but Cin7's `id` is an integer type. Changed to
   `where=id=1234` (unquoted) — quoted form returns zero rows.
3. **Recipient name construction** — was concatenating company name with
   person name producing strings like "The Designer Rooms Mark Smith". Now
   prefers company OR person, never both. This is what drivers see in the
   Spoke app, so it matters.
4. **Firestore read scaling** — `cin7-pos` was reading the entire push-status
   collection on every request. Switched to a focused `getStatusForIds()`
   query that scales with the visible PO count, not the collection size.
   Also added a 5,000-row safety cap to `getAll()`.
5. **Stop notes length** — Spoke caps `notes` at 2000 chars. Added truncation
   safety and now puts `deliveryInstructions` first (most important for
   drivers), then the Cin7 PO reference, then internal/production notes.

---

## Important file map

```
api/
  status.js          Health check + env-var introspection
  cin7-test.js       Cin7 connection ping
  cin7-pos.js        ★ The big one: enriched PO list (called heavily by UI)
  spoke-test.js      Spoke connection ping
  spoke-plans.js     List Spoke plans in a date window
  spoke-stops.js     List stops on a plan (for route drawing on the map)
  postcode-check.js  Standalone postcode tester
  push-po.js         ★ Push one Cin7 PO → Spoke Stop
  unpush-po.js       Remove a Spoke Stop tied to a Cin7 PO

lib/
  cin7.js            Cin7 Omni Basic Auth client (PurchaseOrders endpoint)
  spoke.js           Spoke (Circuit) Bearer-token client
  postcodes.js       postcodes.io client + Scottish filter (★ source of truth)
  firestore.js       Push-status tracking (collection: spokeDispatch)
  transform.js       Cin7 PO → Spoke Stop shape conversion
```

The `★` marked files are the ones you'll touch most often as the system evolves.
