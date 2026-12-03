# leap-dome-sync

Node.js microservice that syncs the products of the **Leap** marketplace (TOP-IX) to the **DOME** catalog (TM Forum APIs).

For every Leap product it creates or updates on DOME:

- a **productSpecification** (name, description, brand, characteristics from the variants, images);
- a **productOfferingPrice** "Contact us" (created only once);
- a **productOffering** in the configured catalog, referencing the spec and the price.

The Leap ↔ DOME mapping is stored in a local SQLite database.

## How a sync works

1. Reads all products from the Leap catalog (see [Reading from Leap](#reading-from-leap)).
2. For each product, reads the mapping from the DB and, if an offering exists, checks it with `GET /productOffering/{id}`:

| DOME response | Action |
|---|---|
| 200, active offering | **PATCH** of the spec and/or offering **only if their Leap data changed** (see [Change detection](#change-detection)); `lifecycleStatus`, `validFor` and the price are never touched |
| 200, `Retired` / `Obsolete` offering | **no action**: the product stays out of the catalog |
| 404 (environment wiped) | mapping reset and **recreation** from scratch |
| any other error (5xx, timeout, 401…) | product **skipped**, error logged; never recreate when in doubt |

3. New products: **POST** spec → price → offering, saving each id as soon as it is created. If a previous attempt was interrupted, the spec and price already created (and never linked to an offering) are reused.

### Change detection

After every successful POST/PATCH the service stores a fingerprint (SHA-256) of the data sent to DOME, separately for the spec and for the offering (`spec_hash`, `offering_hash`). At the next cycle a part is PATCHed only if its fingerprint changed, so unchanged products cause no writes on DOME.

- The fingerprint covers the PATCH payload, including values coming from the configuration (brand, categories, image base URL): changing them updates every product once.
- Random characteristic ids are left out of the fingerprint.
- If a PATCH fails, its fingerprint is not saved and it is retried at the next cycle.
- Manual edits made directly on DOME are **not** detected: use `POST /sync?force=true` to PATCH every product regardless of the fingerprints.

Only one sync at a time: if one is already running, `POST /sync` answers **409** and the scheduler skips the cycle.

### Reading from Leap

Leap is an Inertia.js (Laravel) app: the catalog page returns JSON when called with the `X-Inertia` header.

- **Inertia version**: Leap answers **409** if `X-Inertia-Version` is missing or outdated. The service then reads the current version from the catalog HTML page, keeps it in memory and retries. The version changes on every Leap release; no configuration is needed.
- **Single request**: Leap currently ignores the category filter and always returns every product, so the catalog is read with one request and `category_id` explicitly empty (without it Leap applies the first category as the default filter).
- **No pagination**: the product list is not paginated today. If pagination keys ever appear in the response, a warning is written to the console and to `sync-errors.log`.
- Any read error aborts the sync (it is never treated as an empty catalog).

### Mapping

| DOME field | Leap source |
|---|---|
| `name` | `title` |
| `description` | `description` |
| `productNumber` | `sku`, otherwise `codice` |
| `brand` | Leap vendor if present, otherwise `DOME_COMPANY_NAME` |
| `productSpecCharacteristic` | variant properties of type `input`: name from `label`, description from `tooltip`, values from the options; a property repeated in several variants is added once |
| `attachment` | `product_presentation` blocks of subtype `image` (MIME type from the extension) |
| offering `category` | `DOME_CATEGORIES`, otherwise the Leap `category_id` |

## Configuration

Copy `.env.example` to `.env` and fill in the values. The configuration is validated at startup: if something required is missing the service does not start and prints what to fix.

| Variable | Required | Description |
|---|---|---|
| `LEAP_MARKET_URL` | yes | Leap catalog URL |
| `DOME_MARKET_URL` | yes | DOME API base URL (e.g. `https://dome-marketplace-sbx.org/catalog`) |
| `DOME_CATALOG_ID` | yes | DOME catalog where offerings are created (`urn:ngsi-ld:catalog:…`) |
| `DOME_COMPANY_ID` | yes | Seller organization (`urn:ngsi-ld:organization:…`) |
| `DOME_VERIFIER_URL` | yes | DOME verifier issuer URL (see [Authentication](#authentication)) |
| `DOME_LEAR_CREDENTIAL_MACHINE_TOKEN` | yes | LEARCredentialMachine JWT |
| `DOME_LEAR_CREDENTIAL_MACHINE_PRIVATE_KEY` | yes | P-256 private key of the machine `did:key` (hex, PEM or JWK) |
| `DOME_ORGANIZATION` | recommended | Value of the `X-Organization` header (e.g. `VATIT-…`) |
| `DOME_COMPANY_NAME` | recommended | Brand of the product specifications |
| `DOME_CATEGORIES` | no | Offering categories: comma-separated UUIDs or a JSON array |
| `DOME_IMAGE_BASE_URL` | no | Base URL for Leap images with a relative path |
| `SCHEDULER_ENABLED` | no | `false` = single sync and exit (default `true`) |
| `SCHEDULER_PATTERN` | no | Cron expression (default `*/10 * * * *`) |
| `CONTROL_API_PORT` | no | HTTP port (default `3000`) |
| `CONTROL_API_HOST` | no | Interface the API listens on (default `127.0.0.1`; set to `0.0.0.0` by `compose.yml` inside the container) |
| `DB_PATH` | no | SQLite DB path (default `data/sync.db`) |
| `LOG_DIR` | no | Error log folder (default `logs/`) |

### Authentication

The service authenticates to DOME with a **LEARCredentialMachine** (a Verifiable Credential issued to the organization's machine) and the machine's private key: they are exchanged at the DOME verifier for a 15-minute access token, renewed automatically. No human login is needed.

At startup the service checks that the key belongs to the credential, that the credential is valid and grants the powers needed to publish products (`ProductOffering`: `Create`, `Update`), and warns 30 days before it expires. If a check fails it does not start.

Details, flow and the reusable module: [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md).

## Running

### Local

```bash
npm install
npm start          # or: npm run dev (watch + debugger on 127.0.0.1:9229)
```

Single sync without API or scheduler:

```bash
SCHEDULER_ENABLED=false npm start
```

### Docker

```bash
docker compose up -d --build
```

- The configuration comes from `.env` via `env_file` (it is not copied into the image).
- `./data` (DB) and `./logs` (error log) are mounted as volumes and survive the containers.
- Port 3000 is exposed on `127.0.0.1` only.

### Debugging with VSCode

```bash
docker compose -f compose.yml -f compose.debug.yml up --build
```

Then start the **Attach to Docker remote** configuration in VSCode (debugger on `localhost:9229`). Locally you can use **Launch index.js (local)** directly.

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Service status and last sync (`inProgress`, `lastStartedAt`, `lastFinishedAt`, `lastStatus`, `lastError`) |
| `POST` | `/sync` | Runs a sync and returns the per-product result; **409** if a sync is already running |
| `POST` | `/sync?force=true` | Same, but PATCHes every mapped product even if its Leap data did not change |

Per-product statuses in the `/sync` response: `ok`, `unchanged` (nothing to update), `partial` (one of the two PATCHes failed), `retired` (offering retired, excluded), `skipped` (check failed), `error`. For PATCHes, `patched` tells which parts were updated.

Syncs run automatically via the internal scheduler (`SCHEDULER_PATTERN`, every 10 minutes by default): no external cron is needed. `/sync` is for running a sync right away (e.g. after a change on Leap, without waiting for the next cycle) and for debugging, from the machine running the service:

```bash
curl -X POST http://127.0.0.1:3000/sync              # sync now
curl -X POST "http://127.0.0.1:3000/sync?force=true" # sync now, PATCH everything
```

> `/sync` has no authentication, so the API listens on localhost only (`127.0.0.1`, both locally and, via the port mapping, with Docker). Do not set `CONTROL_API_HOST` to a public interface without adding authentication first.

## Data and logs

- **`data/sync.db`**: table `product_mappings` (`leap_id`, `dome_specification_id`, `dome_price_id`, `dome_offering_id`, `spec_hash`, `offering_hash`). Schema migrations run automatically at startup.
- **`logs/sync-errors.log`**: one JSON line per error (step, message, HTTP status, URL, truncated response body). Headers, and therefore the token, are never logged.

## Structure

```
src/
  index.js              startup, config validation, Express API
  env.js                environment variable validation
  scheduler.js          cron job
  controller.js         sync logic (check, PATCH, POST, lock)
  transformer.js        Leap → DOME TM Forum payload mapping
  lib/
    domeAuth.js         DOME machine-to-machine authentication (reusable, no dependencies)
  services/
    leapMarketApi.js    Leap catalog reading (Inertia)
    domeMarketApi.js    DOME API calls
    database.js         SQLite (Leap ↔ DOME mapping)
    errorLog.js         error log file
```

## Known limitations

- **Single instance**: the lock against concurrent syncs is in memory.
- **Manual edits on DOME** are not detected by change detection: see `POST /sync?force=true`.
- **One GET per mapped product** at every cycle, to detect wiped or retired offerings.
- **Products removed from Leap**: they are not retired on DOME (in sandbox/dev the platform cleans up periodically).
- **Credential renewal**: the machine credential lasts about one year and must be renewed by the issuer (startup warning 30 days before).
