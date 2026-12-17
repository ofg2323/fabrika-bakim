# AGENTS.md

Turkish-language CMMS (factory maintenance) app: a vanilla-JS PWA SPA plus an Express/PostgreSQL REST API. No bundler, transpiler, linter, typechecker, or build step — files run as-is.

## Layout and entrypoints

- `backend/src/server.js` is the only server entrypoint. It mounts `/api/<domain>` routers, serves `fabrika-bakim.html` and root assets, and serves `/uploads/:filename`. Frontend and API are same-origin (default `http://localhost:3001`).
- `fabrika-bakim.html` is the whole UI (~5.2k lines: markup, CSS, inline JS).
- `api-client.js` is the fetch/JWT wrapper (`window.CMMS_API`); access token lives in `localStorage.cmms_token`.
- `cmms-sync.js` is the live API layer: it reassigns `window.boot`, `loadDB`, `saveX`, `deleteX`, and `reloadX` after the inline script runs. The inline versions in the HTML are the old localStorage implementation (`DB_KEY = 'cmms-db'`).
- `table-sort.js` adds automatic table sorting; `sw.js` + `manifest.json` implement the PWA.
- `backend/src/modules/<domain>/<domain>.routes.js` holds one router per domain. Shared helpers live in `backend/src/utils/` and `backend/src/middleware/`; the schema is `backend/src/db/schema.sql`. `backend/src/jobs/work-order-generator.js` runs the daily automatic work-order generation (disabled when `NODE_ENV=test` or `DISABLE_WO_CRON=1`).
- `backend/src/modules/reports/reports.routes.js` serves read-only analytics under `/api/reports` (`summary`, `trend`, `assets`, `technicians`, `compliance`); it computes KPIs server-side, defaults to the last 30 days, and is restricted to `Yönetici`/`Teknisyen`.
- `backend/src/modules/notifications/` holds the notification settings (`notification.config.js`), channels (`notification.channels.js`, SMTP + generic webhook for SMS/WhatsApp), queue/scan/summary service (`notification.service.js`) and the `/api/notifications` router (all `Yönetici`-only). `src/jobs/notification-scheduler.js` runs every minute (queue) and daily (scan/summary) unless `NODE_ENV=test` or `DISABLE_NOTIFICATION_CRON=1`.
- `backend/src/modules/backups/` is the only user-facing backup mechanism (Settings > Yedek, `Yönetici`-only): `pg_dump` custom `.dump` + `tar.gz` uploads, retention, restore with a safety backup, and an in-process daily scheduler. `resolveBackupDir` falls back to `backend/backups` when the configured folder is not writable, and the scheduler compares `lastRunAt` in local time. The Docker image installs `postgresql16-client` and mounts a `backups` volume. `backend/scripts/db-backup.js`/`db-restore.js` remain CLI-only disaster-recovery tools documented in `DEPLOY.md`.
- Root launchers for non-technical users: `masaustu-baslat.bat` (starts the API and opens the local PWA window) and `canli-baslat.bat` (starts the API and publishes it over HTTPS via `backend/scripts/canli-tunel.js`, which tries Cloudflare Tunnel → Tunnelmole with retries; Localtunnel is opt-in via `TUNNEL_PROVIDER=localtunnel` because its free tier can show a "Tunnel website ahead" 511 page). A URL is only reported after `GET /api/health` returns `200` **and** a browser-like `GET /` returns the app HTML. Cloudflare Tunnel needs outbound TCP/UDP **7844**; when it is blocked the HTTPS-443 providers take over. Documented in `DEPLOY.md` §5.

When changing CRUD/persistence behavior, edit `cmms-sync.js` (and `api-client.js`), not only the inline handler in `fabrika-bakim.html`; otherwise the change is shadowed at runtime. Rendering/markup changes still belong in the HTML.

## Commands (run from `backend/`)

```bash
npm install
cp .env.example .env        # DATABASE_URL and JWT_SECRET are required
npm run db:migrate          # apply pending migrations (fresh DB: schema.sql baseline)
npm run db:status           # show applied/pending migrations
npm run db:backup           # Docker deployment: DB + uploads backup to backups/
npm run dev                 # node --watch src/server.js
npm start
npm test                    # creates/uses <db>_test, runs tests on port 3101
npm run test:setup          # create + migrate the test database only
node --test tests/12_realtime_sync.test.js   # single test file (needs TEST_DATABASE_URL or *_test DB)
node scripts/generate-icon.js                # recreate root PWA icons/favicon
node scripts/canli-tunel.js                  # tunnel helper behind canli-baslat.bat (Cloudflare → Tunnelmole → Localtunnel; TUNNEL_PROVIDER / TUNNEL_DEBUG / PORT)
```

No lint/typecheck/build script exists. Run backend commands from `backend/` so `UPLOAD_DIR` (default `./uploads`) resolves to `backend/uploads`; `.env` is loaded explicitly from `backend/.env`.

## Data and schema gotchas

- Only three roles exist: `Yönetici`, `Teknisyen`, `Depo Sorumlusu` (DB `CHECK` and `ALLOWED_ROLES`). README mentions of `Bakımcı`/`Operatör` are stale.
- `schema.sql` is the frozen baseline (`0001_initial`). All schema changes go into `src/db/migrations/NNNN_name.sql` and are applied by `npm run db:migrate` (transactional, checksum-tracked, advisory-locked). Never edit `schema.sql` or an applied migration; add a new migration instead. Legacy `scripts/migrate-p0.js`…`migrate-p4.js` are historical and must not be used for new installs.
- Never run `node scripts/setup-db.js` on data you care about: it drops/recreates `fabrika_bakim` and creates `fabrika_user` with a hardcoded password and `SUPERUSER`.
- DB columns are snake_case; API payloads are camelCase. Add/use a `toCamelX` mapper in `backend/src/utils/formatters.js` and do not leak snake_case.
- Tracking numbers (`A`, `B`, `C`, `D`, `K`, `P`, `W` + 5 digits) must come from `getNextTrackingNo(kind)` in `src/utils/counters.js`; never generate them client-side.
- PostgreSQL `DATE` (oid 1082) is parsed as a `YYYY-MM-DD` string in `src/db/pool.js` to avoid timezone shifts. Keep date-only values as strings.
- Multi-table writes (purchase → stock → needs, maintenance/fault material consumption, calibration asset links) use `pool.connect()` with `BEGIN`/`COMMIT`.

## API conventions

- Most routers begin with `router.use(requireAuth)`; public endpoints are `/api/health` plus `/api/auth` login, refresh, logout, first-admin, and user-list.
- DELETE is restricted: mostly `requireRole('Yönetici')`; needs-list and stock movements also allow `Depo Sorumlusu`. Tests assert `Teknisyen` receives `403`.
- Lists use `parsePagination`/`setPaginationHeaders`. No `limit` returns 10000 rows (the SPA loads full lists); most modules cap an explicit `limit` at 200 (`assets` allows 10000), and `all=true` bypasses the cap. Responses include `X-Total-Count`, `X-Limit`, `X-Offset`. The README's "default 50" is stale.
- Uploads go through `middleware/upload.js` (`upload.single(...)` includes MIME/extension checks, magic-byte validation, and a 100 MB limit). Store only the generated filename; `/uploads/*` requires auth except `logo-*` and `.ico` files.
- Any successful POST/PUT/PATCH/DELETE automatically bumps the in-memory sync version and notifies SSE clients via middleware in `server.js`; new write routes need no extra wiring. The version resets on restart, with polling fallback on clients.
- Adding a domain touches: schema table → router → mount in `server.js` → `api-client.js` method → `cmms-sync.js` `loadDB`/`reloadX` and `window.db` key → HTML rendering.
- Global frontend state is `window.db` (`users`, `assetGroups`, `assets`, `materials`, `maintenanceRecords`, `workOrders`, `faults`, `inspectionRecords`, `extMaintRecords`, `calibrationRecords`, `purchases`, `needsList`, `stockMovements`, `suppliers`, `projects`, `faultNotifications`, `printTemplate`).

## Work orders (P1)

- `work_orders` is the planning/execution ticket; finished work is still stored in `maintenance_records`. A work order links to its record through `maintenance_record_id` once completed.
- Status machine: `Planlandı → Atandı → Devam Ediyor → Tamamlandı`, plus `İptal` and reopen transitions, enforced by `TRANSITIONS` in `work-orders.routes.js`. Invalid transitions return `400`; non-managers may only act on their own work orders and cannot cancel/reopen.
- `assets.criticality` (A/B/C, default `B`) drives the default priority (A → Yüksek, B → Orta, C → Düşük). Overdue open work orders escalate to `Kritik` during automatic generation.
- A partial unique index (`uq_work_orders_open_asset_type`) allows only one open work order per asset + type; duplicate inserts surface as `409`.
- Completing goes through the normal maintenance form: `POST /api/maintenance` with `workOrderId` marks the work order `Tamamlandı` atomically, copies checklist results, and sets `completed_at`. Deleting that maintenance record reopens the work order.
- `work_order_events` is the audit trail (`create`, `assign`, `status`, `postpone`, `complete`, `reopen`).
- Automatic generation runs daily via `src/jobs/work-order-generator.js` (env: `WO_CRON_HOUR`, `WO_CRON_MINUTE`, `WO_GENERATE_HORIZON_DAYS`, or `DISABLE_WO_CRON=1`); managers can also trigger `POST /api/work-orders/generate`. `asset_groups.period_days = 0` disables planning for that group: the generator/notifications skip it, `computeNextDueDate`/`nextDueDate` return `null`, and new maintenance records get no auto due date (0 must survive saves; do not coerce with `|| 30`).

## Tests

- Tests use `node:test`, must run serially, and hit the isolated test PostgreSQL from `DATABASE_URL` (set by `scripts/run-tests.js`). If nothing is listening on port 3101, `tests/helpers.js` starts the server in-process; override with `API_BASE`/`TEST_PORT`.
- `helpers.getAdminToken()` finds or creates a user named `Test Yöneticisi` and signs a JWT directly with `JWT_SECRET`; it may rewrite that user's password.
- Tests run against an isolated `<db>_test` database (created/migrated automatically by `npm test`) on port 3101; `tests/helpers.js` refuses to run against a database whose name does not end in `_test` unless `ALLOW_DESTRUCTIVE_TESTS=1`. Some cleanup queries delete rows (for example `faults WHERE title LIKE '%test%'`) and reset counters; use unique names/timestamps and clean up in `after()`.
- There are 17 test files (`01`–`17`), 20 suites / 163 tests; README claims of 10 files/81 tests are outdated.
- `17_audit_security.test.js` covers the P4 security work: login success/failure/logout audit rows, password policy, automatic audit rows for suppliers/asset groups/settings, `/api/audit-logs/meta`, role checks, inclusive end-date filtering, free-text search and the retention helpers.
- PWA tests expect `icon-192.png`, `icon-512.png`, and `favicon.ico` at the repo root. These are gitignored; run `node scripts/generate-icon.js` if missing.
- `07_security_static.test.js` also asserts the P3 QR assets: `/qr-tools.js`, `/vendor/qrcode-generator.js`, `/vendor/jsQR.js`, their precache entries and the `capture="environment"` inputs in the HTML.

## Security and audit trail (P4)

- `backend/src/utils/audit.js` (`logAudit`) always writes through `pool`, outside any open transaction, so an audit failure never aborts the request's transaction. Pass `null` as the first argument when you have no client.
- Modules with bespoke audit calls (`assets`, `faults`, `maintenance`, `materials`, `purchases`, `projects`, `stock`, `uploads`, `users`, `work-orders`, `backups`, `notifications`, `fault-notifications`) log explicitly. Modules without their own calls (`asset-groups`, `suppliers`, `inspections`, `ext-maintenance`, `calibrations`, `needs-list`, `settings`) install `auditMutations(entityType)` from `middleware/audit-mutations.js`; do not add both for the same route or the operation is logged twice.
- Auth events are logged explicitly in `auth.routes.js`: `LOGIN`, `LOGIN_FAILED` (with `reason: unknown_user|bad_password`, never the password), `LOGOUT`, `SETUP`. The audit trail is read-only (`/api/audit-logs` is `Yönetici`-only, no delete route) and appears in **Ayarlar > Denetim İzi** with filters, pagination and CSV export.
- Password policy lives in `src/utils/password.js` (min 8 chars, at least one letter and one digit, rejects weak/user-name-containing passwords, 72-byte bcrypt limit). It is applied by `POST/PUT /api/users` and `/api/auth/first-admin`.
- `AUDIT_RETENTION_DAYS` (default 365, `0` disables) drives `src/jobs/audit-retention.js`, which purges older rows at startup and once a day; it is disabled under `NODE_ENV=test`.

## Frontend and PWA

- All user-facing text and API error messages are Turkish. Display dates as `DD.MM.YYYY`; send `YYYY-MM-DD` to the API. Bulk fault import also accepts Turkish/Excel date formats via `parseDateStr`.
- Escape interpolated values with `esc()` and validate external links with `safeUrl()`.
- Root frontend files are served by hardcoded routes in `server.js`. A new root asset needs a route there and an entry in `sw.js` `PRECACHE_ASSETS`. The P3 QR helpers live in `qr-tools.js` and are served by their own route; third-party browser libraries live under `vendor/`, served by `express.static` at `/vendor`. Add new frontend files to the `COPY` list in `backend/Dockerfile` as well.
- When changing precached frontend assets, bump `CACHE_NAME` in `sw.js` and the `?v=` suffix in `fabrika-bakim.html`.
- `sw.js` is network-first for static files and never caches `/api/*` or `/uploads/*`.

## Mobile field / offline queue (P3)

- `qr-tools.js` owns QR generation (`qrcode-generator`), scanning (`BarcodeDetector` → `jsQR` → photo/manual fallbacks), A4 label printing through `openPrintWindow`, and deep links `?asset=<assetCode|id>` / `?wo=<trackingNo>`. Unauthenticated deep links are stashed in `sessionStorage.cmms_pending_scan` and consumed after `cmms:app-ready`.
- Camera access requires HTTPS or localhost. On LAN HTTP the scanner shows the photo/manual fallbacks; do not promise live camera there.
- `api-client.js` owns the optimistic queue (`localStorage.cmms_offline_queue_v1`). Only JSON `POST/PUT /maintenance` and `POST/PUT /faults` are queueable; FormData/uploads are rejected with a network error and never queued. Queue entries keep the raw body object, not a stringified copy.
- `cmms-sync.js` mirrors queued responses into `window.db` with `pendingSync: true` and stores a DB snapshot in `localStorage.cmms_db_snapshot_v1` after each successful load/mutation. `boot()` falls back to that snapshot only on `err.isNetworkError`; the `online` handler restarts live sync, flushes the queue and reloads data.
- Images are downscaled to 1600 px / JPEG 0.82 before upload (`compressImageFile`); asset/maintenance/calibration/other certificate file inputs accept multiple files and use `capture="environment"` for camera-first mobile entry.
