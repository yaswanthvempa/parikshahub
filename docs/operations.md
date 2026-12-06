# Local operations

## Compose services and health

The Compose stack contains PostgreSQL, Redis, RabbitMQ, Silo, the Scanning & Scoring API and
worker, the Result & Normalization API and score worker, and the notification worker.
Application-fee, allocation-admit, the frontend and an AdmitCardWorker are not Compose
services. Do not describe the Compose stack as a complete candidate-to-result workflow.

Check container state with `docker compose ps`. HTTP health endpoints:

| Service | URL | Readiness check |
|---|---|---|
| Application-fee | `http://localhost:3004/health` | Process responds; currently does not probe PostgreSQL |
| Allocation-admit | `http://localhost:3000/health` | Process responds; currently does not probe PostgreSQL |
| Scanning-scoring | `http://localhost:3001/health` | PostgreSQL query succeeds |
| Result-notification | `http://localhost:3002/health` | PostgreSQL query succeeds |

The notification worker shares `result_db` and RabbitMQ with the result API. Confirm it is
running with `docker compose ps notifications-worker`; inspect logs with
`docker compose logs --tail=100 notifications-worker`.

## Database migrations

Run migrations from each service directory using `npm run db:migrate` after setting that
service's database URL. Compose migration jobs run before the related API/worker. Migrations
are additive. Do not use database resets, `docker compose down -v`, or delete volumes as a
troubleshooting step. The PostgreSQL init script only creates logical databases on initial
volume creation; a pre-existing volume is not reset.

## Workers, queues and retry

- `scoring-worker` consumes `sheet.score` and writes scoring outcomes/outbox events to
  `scanning_db`.
- `result-worker` consumes `sheet.score-completed` and projects results into `result_db`.
- `notifications-worker` consumes `result.published`; each consumer has its own durable
  queue, retry queues and dead-letter queue. Retry delays are 1, 5, 15 and 60 seconds.
- Result notification jobs and receipts are persisted, so the notification worker resumes
  pending work after restart.
- The SMS and WhatsApp providers are simulators. Do not configure real recipient data in a
  shared or public environment.

Stop and restart a worker with `docker compose stop <service>` and
`docker compose start <service>`. Do not acknowledge/replay by deleting queue contents; use
the existing idempotent event processing and inspect database/worker logs first.

## Local frontend

Run `npm run dev --prefix apps/web`. Configure service origins in `apps/web/.env` using
`apps/web/.env.example`. The console issues requests directly to APIs and shows their HTTP
responses. APIs allow browser requests only from the two loopback Vite origins by default;
override `WEB_ORIGINS` with a comma-separated exact-origin allowlist where needed. CORS is
not authentication. Keep the UI and unauthenticated APIs on loopback.

## Validation commands

The root `npm test` and `npm run typecheck` commands execute sequentially to avoid competing
for limited local resources. Integration tests need the local infrastructure and applied
migrations; `npm run build:web` verifies the React production bundle.

`npm run load:check -- --url=http://localhost:3002/health` sends bounded GET requests only to
loopback health endpoints. It never writes application data and cannot target arbitrary
machines.

## Troubleshooting

- If health requests fail, check `docker compose ps` and the API/worker logs before changing
  data.
- If an API cannot connect to PostgreSQL, verify the correct service-specific URL and that
  its logical database and migration exist.
- If a scan upload fails, verify Silo readiness, `MINIO_ENDPOINT`, bucket configuration and
  the allocation API URL.
- If results remain unpublished, inspect the revision manifest, exact answer-key versions
  and scoring completion status; publication intentionally refuses incomplete manifests.
- If notifications remain queued, inspect notification-worker logs, RabbitMQ health and the
  persisted notification status/attempt endpoints.
