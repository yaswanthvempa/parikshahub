# ParikshaHub local assessment demo

ParikshaHub is a collection of small Express/Drizzle services for application fees,
allocation/admit cards, scanning/scoring and result publication. This repository is a
local assessment demo, not a production-ready public platform.

## What is connected

- Application-fee service: applicant registration and one-time simulated payment callbacks.
- Allocation-admit service: deterministic preference allocation, current allocation lookup,
  admit-card issue/retrieve and QR token verification.
- Scanning-scoring service: MinIO/Silo-backed sheet upload, versioned answer keys and
  structured-answer scoring worker. OCR is not implemented.
- Result-notification service: score projection, normalization, numbered publication
  revisions and local SMS/WhatsApp notification simulators.
- `apps/web`: local API workflow console. It calls the service APIs; it is not an
  authentication layer and does not provide production role access control.

## Start the Compose services

1. Copy `.env.example` to `.env` and set local-only secrets.
2. Start the services included in Compose:

   ```powershell
   docker compose up --build -d
   docker compose ps
   ```

Compose starts PostgreSQL, Redis, RabbitMQ, Silo, Scanning & Scoring, Result & Normalization,
the score worker and the notification worker. Database migrations are additive migration jobs;
do not remove named volumes or reset databases.

Application-fee and allocation-admit are not currently included in Compose. After their
database schemas have been migrated, start them in separate terminals:

```powershell
$env:PORT = "3004"
npm.cmd start --prefix services/application-fee
```

```powershell
$env:PORT = "3000"
npm.cmd start --prefix services/allocation-admit
```

Start the web console:

```powershell
npm.cmd install --prefix apps/web
npm.cmd run dev --prefix apps/web
```

Service URLs are configurable in `apps/web/.env` using the keys in
[`apps/web/.env.example`](apps/web/.env.example). Defaults are application `3004`, allocation
`3000`, scanning `3001` and result `3002`.

## Verification

Integration tests expect local PostgreSQL, RabbitMQ and MinIO/Silo to be available and the
service migrations to have been applied. They create isolated test records and clean up their
fixtures. From the repository root:

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run build:web
npm.cmd run scenario -- 7
```

`npm test` runs the application-fee, allocation-admit, scanning-scoring and
result-notification suites sequentially. The scanning test defaults `MINIO_ENDPOINT` to
`localhost` for host-run tests.
The scenario command accepts `1`, `2`, `4`, `7` or `10` and runs the matching existing
component integration suites; it explicitly does not claim scale, worker-kill or fully
connected end-to-end coverage where that implementation is absent.

With Compose workers running, verify result publication through RabbitMQ and into the
notification worker with:

```powershell
npm.cmd run test:e2e:notifications --prefix services/result-notification
```

Latest verified results: service type-checks passed; the root integration suite passed 39/39
tests; the separate notification broker end-to-end test passed 1/1; and the frontend
production build succeeded. The frontend lint command could not load oxlint's native
binding under this Windows Application Control policy.

Run a bounded read-only health load check against a local service:

```powershell
npm.cmd run load:check -- --url=http://localhost:3002/health --requests=100 --concurrency=10
```

The script refuses non-loopback hosts and non-`/health` paths. Its default escalation
threshold is any failed request or p95 latency above 1000ms.

## API and operations

- API contract: [`docs/openapi.yaml`](docs/openapi.yaml)
- Architecture and service ownership: [`docs/architecture.md`](docs/architecture.md)
- Database boundaries: [`docs/database-design.md`](docs/database-design.md)
- Events and queues: [`docs/events.md`](docs/events.md)
- Local startup, migration and recovery guidance: [`docs/operations.md`](docs/operations.md)
- Current assumptions and gaps: [`docs/assumptions-and-limitations.md`](docs/assumptions-and-limitations.md)
- Load-check procedure and recorded measurements: [`docs/load-test-report.md`](docs/load-test-report.md)

## Important limitations

There is no end-to-end application-to-allocation projection/event flow, no AdmitCardWorker,
no persisted login/authentication, and no public deployment. Application-fee and
allocation-admit are not in Compose. Notifications are simulated, and their controller
manifest currently supplies candidate mobile snapshots. The local demo endpoints must not
be exposed to the public internet.
