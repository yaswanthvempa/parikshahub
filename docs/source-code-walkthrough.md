# ParikshaHub Source-Code Walkthrough

This guide describes the checked-in implementation, not an idealized production
architecture. The primary evidence is the service source, Drizzle schemas and SQL
migrations, Docker Compose file, and tests. Existing README claims that conflict with
those files are called out near the end.

## 1. Project map

| Area | Responsibility | Main source |
|---|---|---|
| React portal | Candidate and admin screens; calls service APIs directly from the browser | [`apps/web/src/pages`](../apps/web/src/pages), [`api.ts`](../apps/web/src/lib/api.ts#L1) |
| Application & fee | Registration, candidate login, payment simulation/callbacks, payment history, objections/refunds, applicant photos | [`services/application-fee/src/app.ts`](../services/application-fee/src/app.ts#L1) |
| Allocation & admit | Exam catalog, eligibility projections, preference-based allocation, admit-card lifecycle and QR verification | [`services/allocation-admit/src/app.ts`](../services/allocation-admit/src/app.ts#L1) |
| Scanning & scoring | Answer keys, sheet upload/batches, structured-answer scoring, S3-compatible object storage | [`services/scanning-scoring/src/app.ts`](../services/scanning-scoring/src/app.ts#L1) |
| Results & notifications | Score projection, normalization, immutable result revisions/publication, SMS/WhatsApp simulators | [`services/result-notification/src/app.ts`](../services/result-notification/src/app.ts#L1) |
| Worker entrypoints | Separate processes for allocation projection, admit-card generation, scoring, result projection, notifications | [`workers`](../workers), service `src/worker*.ts` files |
| Infrastructure | Four PostgreSQL databases, Redis, RabbitMQ, Silo S3-compatible storage, migrations, APIs and workers | [`docker-compose.yml`](../docker-compose.yml#L3) |

The four API services use Express and Drizzle ORM against PostgreSQL. The UI is not a
server-side proxy: the browser calls ports 3000, 3001, 3002 and 3004. Vite normally
serves the UI separately on port 5173.

### Package commands

The root manifest provides `npm test`, `npm run test:e2e`, `npm run typecheck`,
`npm run build:web`, `npm run scenario`, and `npm run load:check`
([root `package.json`](../package.json#L10)). The root `npm test` script invokes the
four service package test scripts sequentially through
[`scripts/test-services.mjs`](../scripts/test-services.mjs#L1). It does **not** run
the root `tests/` suite; run `npm run test:e2e` separately for that suite.

| Package | Important scripts |
|---|---|
| `apps/web` | `dev`, `build` (`tsc -b && vite build`), `lint`, `preview` |
| `application-fee` | `start`, `test`, `db:generate`, `db:migrate`, `db:studio`, `typecheck` |
| `allocation-admit` | `start`, `worker`, `admit-worker`, `test`, migration and typecheck scripts |
| `scanning-scoring` | `start`, `worker`, `test` (a dedicated integration runner), migration and typecheck scripts |
| `result-notification` | `start`, `worker`, `notifications:worker`, `test`, `test:e2e:notifications`, migration and typecheck scripts |

The service manifests are [`apps/web/package.json`](../apps/web/package.json),
[`application-fee/package.json`](../services/application-fee/package.json),
[`allocation-admit/package.json`](../services/allocation-admit/package.json),
[`scanning-scoring/package.json`](../services/scanning-scoring/package.json), and
[`result-notification/package.json`](../services/result-notification/package.json).
The UI package has no test script in the checked-in manifest.

## 2. Registration and payment, in detail

### Registration: browser to database

The candidate registration form first requests the public allocation reference data
to populate three district selectors. On submit it validates required fields and
three distinct preferences client-side, then sends a JSON `POST /api/applicants`.
The request includes `fullName`, `email`, `mobile`, `dateOfBirth`, `password`,
`accessibilityNeeds`, and `{ districtId, rank }` preferences
([`CandidateRegisterPage.tsx`](../apps/web/src/pages/candidate/CandidateRegisterPage.tsx#L39),
[`api.ts`](../apps/web/src/lib/api.ts#L33)).

The browser helper resolves the service base URL from Vite environment variables:

| Service | Vite setting | Default |
|---|---|---|
| Application | `VITE_APPLICATION_API_URL` | `http://localhost:3004` |
| Allocation | `VITE_ALLOCATION_API_URL` | `http://localhost:3000` |
| Scanning | `VITE_SCANNING_API_URL` | `http://localhost:3001` |
| Results | `VITE_RESULT_API_URL` | `http://localhost:3002` |

Those defaults are declared in [`api.ts`](../apps/web/src/lib/api.ts#L3); the safe
template is [`apps/web/.env.example`](../apps/web/.env.example). `apiRequest` adds a
Bearer token when one is present and sets `Content-Type: application/json` only for
JSON bodies. For `FormData`, it leaves the multipart content type and boundary to the
browser ([`api.ts`](../apps/web/src/lib/api.ts#L33)).

The API mounts the route at `/api/applicants` and attaches trace and auth middleware
([`application-fee/src/app.ts`](../services/application-fee/src/app.ts#L35)). The
registration handler is in
[`applicant.routes.ts`](../services/application-fee/src/routes/applicant.routes.ts#L352).
It parses/normalizes the request before writing:

* Name is trimmed and cannot be empty.
* Email uses a simple non-whitespace `local@domain.suffix` regular expression, is
  trimmed, lowercased, and stored as supplied after normalization.
* Mobile accepts ten digits or `+91` followed by ten digits. Separators (spaces,
  parentheses, hyphens) are removed; the ten-digit number must begin with 6–9, and
  storage is normalized to `+91##########`. This is a format check, not an SMS
  ownership check
  ([normalizer](../services/application-fee/src/routes/applicant.routes.ts#L38)).
* DOB must parse as a real `YYYY-MM-DD` calendar date, cannot be future-dated or
  before 1920-01-01, and the applicant must be at least 14. The UI always sends a
  DOB; the backend retains a legacy/default value if the field is omitted
  ([validator](../services/application-fee/src/routes/applicant.routes.ts#L57)).
* Accessibility is limited to `none`, `ground_floor`, `scribe`, or `both`.
* Preferences must contain exactly three distinct UUID district IDs, with ranks
  exactly 1, 2, and 3. This validates shape; the allocation consumer later verifies
  that the IDs exist in its own districts table
  ([preference parser](../services/application-fee/src/routes/applicant.routes.ts#L92)).
* Password is optional at API level, but if supplied must have at least six
  characters. The React form requires it. It is stored as a random-salt scrypt hash,
  not plaintext
  ([request parser](../services/application-fee/src/routes/applicant.routes.ts#L135),
  [password hashing](../services/application-fee/src/auth.ts#L33)).

The registration handler checks existing email and mobile first for a friendly
conflict response, then repeats the protection at the database layer with unique
constraints. This avoids relying on the race-prone pre-check alone. A duplicate
returns HTTP 409. The insert and subsequent application-number update are in one
database transaction. PostgreSQL generates the serial applicant ID and default
random UUIDs for `candidate_id` and `application_id`; the application number is
derived from the generated serial ID in the form `PH2026-` plus six zero-padded
digits. The API response omits `password_hash`, returns the candidate/application
identifiers, and returns a candidate access token
([handler and transaction](../services/application-fee/src/routes/applicant.routes.ts#L352),
[`applicants` schema](../services/application-fee/src/schema.ts#L22)).

When preferences are present, that same transaction inserts an
`application.submitted` outbox row. The UI's registration form supplies preferences,
so its normal path produces this event. It then stores the returned token/session
and shows the IDs to the candidate
([event builder](../services/application-fee/src/routes/applicant.routes.ts#L271),
[UI submit](../apps/web/src/pages/candidate/CandidateRegisterPage.tsx#L72)).

#### Registration records and constraints

`application_db` is the authoritative owner of applicant identity and payment
information. Its complete schema is
[`application-fee/src/schema.ts`](../services/application-fee/src/schema.ts#L22);
the important applicant fields are:

| Column | PostgreSQL type | Meaning / constraint |
|---|---|---|
| `id` | serial / integer | Primary key, generated by PostgreSQL |
| `candidate_id` | UUID | Random UUID, required and unique |
| `application_id` | UUID | Random UUID, required and unique; event aggregate/application identity |
| `application_number` | text | Unique human-readable number, generated from `id` |
| `full_name` | text | Required |
| `email` | text | Required and unique; normalized lowercase by route |
| `mobile` | text | Required and unique; normalized Indian mobile |
| `date_of_birth` | date | Required |
| `accessibility_needs` | text | Required, default `none` |
| `district_preferences` | JSONB | Three ranked district UUIDs; no cross-database foreign key |
| `photo_object_key`, `photo_sha256` | text | Optional S3-compatible object reference and checksum |
| `password_hash` | text | Optional scrypt string |
| `created_at` | timestamptz | Required, defaults to now |

Registration constraints and related schema changes were introduced across
`application-fee/drizzle/0000_superb_hex.sql` (initial applicants table),
`0002_tranquil_plazm.sql` (candidate/application UUIDs, DOB, accommodation,
preferences, password and messaging tables),
`0003_normal_white_queen.sql` (unique mobile), and
`0004_clammy_the_watchers.sql` (application number, photo fields, related finance
tables and constraints). The journal is
[`application-fee/drizzle/meta/_journal.json`](../services/application-fee/drizzle/meta/_journal.json).

### Login and authorization

`POST /api/auth/login` accepts candidate email/password or staff username/password.
Candidate accounts are read from `applicants`; staff accounts are assembled in
memory from environment variables, with demo fallbacks in source. Password checks
use scrypt; successful login issues an HMAC-SHA256 signed JWT with a 12-hour
default lifetime. There is no staff-account database table in these schemas
([`auth.routes.ts`](../services/application-fee/src/routes/auth.routes.ts#L53),
[`auth.ts`](../services/application-fee/src/auth.ts#L33)).

Roles are `candidate`, `admin`, `controller`, `operator`, and `service`. Middleware
accepts Bearer JWTs and also recognizes the shared internal service-secret header.
Candidate routes compare the token's applicant/candidate identity with the requested
record; staff checks accept the staff/service roles. When `AUTH_REQUIRED` is not
`true`, route guards allow requests with no token. Compose defaults this switch to
false, so this is a local-demo configuration, not a production security boundary
([application auth guards](../services/application-fee/src/auth.ts#L157),
[Compose setting](../docker-compose.yml#L97)).

All four APIs allow the configured `WEB_ORIGINS` set; the default includes
`http://localhost:5173` and `http://127.0.0.1:5173`. Their preflight responses
allow `Authorization` and `X-Service-Secret` (plus JSON/trace headers). This is
necessary because the browser calls the APIs directly from Vite
([application CORS](../services/application-fee/src/app.ts#L28),
[result CORS](../services/result-notification/src/app.ts#L50)).

### Payment creation and confirmation

The React payment page:

1. Loads `GET /api/payments/:applicantId`.
2. Creates a record with `POST /api/payments`, sending applicant ID and waiver choice.
3. For a normal payment, calls `POST /api/payments/callback` with a gateway reference.
4. Reloads the payment to show status/reference/time. The page also offers a replay
   of the same callback to demonstrate idempotency
   ([`CandidatePaymentPage.tsx`](../apps/web/src/pages/candidate/CandidatePaymentPage.tsx#L63)).

The route is mounted at `/api/payments`
([`application-fee/src/app.ts`](../services/application-fee/src/app.ts#L63)).
`POST /api/payments` verifies the applicant ID and waiver flag, confirms that the
applicant exists, then creates the one allowed payment record and a
`payment_transactions` audit row in the same DB transaction. The amount is ₹500
with status `pending`, or ₹0 with status `paid` and a `WAIVER-<applicantId>`
reference for a full waiver. Full waiver also creates `fee.payment-confirmed` in
that transaction. A second payment record for the same applicant is rejected
([payment creation](../services/application-fee/src/routes/payment.routes.ts#L714)).

The local candidate UI invokes `/callback` directly. `/simulate-gateway` is a
separate development endpoint used to exercise success, timeout, failure, and
duplicate-callback scenarios; it is not an external bank/gateway integration
([simulator](../services/application-fee/src/routes/payment.routes.ts#L597)).

The callback runs `processPaymentCallback` inside a transaction and locks the
applicant's payment row `FOR UPDATE`:

* No payment: 404.
* Already paid with the same successful reference: returns an idempotent result
  without adding a second transaction or event.
* Already paid with another reference, or a terminal incompatible state: 409.
* Failed outcome: marks payment failed and writes `callback_failed`, but does not
  create an eligibility event.
* Paid outcome: changes status/reference/paid time, writes a `callback_paid`
  transaction, and inserts `fee.payment-confirmed` in the same transaction.
* A failed payment can be retried by `POST /api/payments/:applicantId/retry`, which
  reopens the existing row and records `retry_initiated`.

The event therefore cannot be committed without its corresponding payment state,
and vice versa. A payment row is unique by applicant, so retries reuse it rather
than creating more payment rows
([callback transaction](../services/application-fee/src/routes/payment.routes.ts#L129),
[callback route](../services/application-fee/src/routes/payment.routes.ts#L826),
[retry route](../services/application-fee/src/routes/payment.routes.ts#L895),
[`payments` and transaction schema](../services/application-fee/src/schema.ts#L45)).

The app's `payments` table has a primary key and a unique `applicant_id` foreign
key to `applicants`; it stores amount, `pending|paid|failed`, gateway reference,
waiver flag, paid time and creation time. `payment_transactions` is an append-only
history with applicant/payment FKs, typed event name, status, amount, gateway
reference, notes, trace ID and timestamp. Its `(applicant_id, created_at)` index
supports history reads. The gateway reference is not independently declared unique:
idempotency is implemented by locking and checking the payment row and matching
the reference.

**Important scope distinction:** this code simulates payment. It has no external
gateway SDK or signed webhook verification; the callback is a local API endpoint.
It should not be described as a real payment-provider integration.

## 3. RabbitMQ topology and event flows

### Connection and queue mechanics

The services use `amqplib`. Each `create*Channel` helper calls `amqp.connect`,
creates a confirm channel, and declares durable queues. Publishers call
`sendToQueue` with persistent JSON messages and wait for publisher confirmation.
There are no `assertExchange` calls or named exchanges in the inspected source:
`sendToQueue(queueName, ...)` routes through RabbitMQ's implicit default direct
exchange (`""`), with the queue name as routing key. Consequently, the “exchange”
for every event below is the default exchange, not a project-defined exchange
([application Rabbit helper](../services/application-fee/src/messaging/rabbit.ts#L3),
[allocation Rabbit helper](../services/allocation-admit/src/messaging/rabbit.ts#L3),
[scanning Rabbit helper](../services/scanning-scoring/src/messaging/rabbit.ts#L3),
[result Rabbit helper](../services/result-notification/src/messaging/rabbit.ts#L3)).

An outbox publisher selects unpublished records in occurrence order, locks rows
with `FOR UPDATE SKIP LOCKED`, serializes the stored JSON event, publishes with
`eventId` and `traceId` headers, waits for broker confirmation, then sets
`published_at`. Pollers sleep briefly when idle and reconnect after errors. Event
creation is inside the business DB transaction; publishing is a separate,
at-least-once delivery boundary. If the broker confirms a message but the DB
transaction fails before `published_at` commits, it may be published again.
Consumers therefore deduplicate by `event_id` in their own `inbox_events` table.

Queues are durable; published messages are marked persistent. Consumers subscribe
with manual acknowledgments (`noAck: false`). On successful processing they ACK.
For retryable processing failures they publish to a durable delay queue and wait
for its publisher confirmation before ACKing the original. Delay queues use
message TTL and dead-letter back to the main queue through the default exchange.
Permanent validation/business errors, or exhausted retries, are manually
republished to a durable DLQ and then the original delivery is ACKed. If safe
republishing itself fails, the outer handler NACKs with requeue. Workers reconnect
after a connection closes or errors; unacknowledged messages are eligible for
broker redelivery.

The common retry schedule is 1, 5, 15, and 60 seconds: four retries after the
initial attempt, then DLQ. `prefetch` is 5 for allocation projection and 1 for the
admit-card, scoring, result and notification consumers. Retry behavior and queue
names are in each service's Rabbit and worker files, not a centralized broker
configuration.

### Event matrix

| Event | Producer / publishing function | Exchange, routing key and queue | Consumer / database effect | ACK, retry, DLQ and idempotency |
|---|---|---|---|---|
| `application.submitted` | Application-fee: registration/profile/preferences/photo handlers build it; `runApplicationOutboxPublisher` publishes it. [`applicant.routes.ts`](../services/application-fee/src/routes/applicant.routes.ts#L271), [`outbox-publisher.ts`](../services/application-fee/src/messaging/outbox-publisher.ts#L16) | Default exchange `""`; routing key and queue `application.submitted` | Allocation projection worker calls `processApplicationSubmittedEvent`; inserts/updates `candidate_projections` and `inbox_events`. [`projection.worker.ts`](../services/allocation-admit/src/worker/projection.worker.ts#L126), [`projection.service.ts`](../services/allocation-admit/src/services/projection.service.ts#L35) | ACK after service transaction. Retry queues `application.submitted.retry.{1000,5000,15000,60000}ms`; DLQ `application.submitted.dlq`. Inbox primary key is `event_id`. |
| `fee.payment-confirmed` | Application-fee: paid callback or zero-fee waiver; `runApplicationOutboxPublisher`. [`payment.routes.ts`](../services/application-fee/src/routes/payment.routes.ts#L95), [`outbox-publisher.ts`](../services/application-fee/src/messaging/outbox-publisher.ts#L16) | Default exchange; key/queue `fee.payment-confirmed` | Allocation projection worker calls `processFeePaymentConfirmedEvent`; sets projection payment confirmation and status (`eligible` only when there are three preferences; otherwise `pending_preferences`), with inbox row. [`projection.service.ts`](../services/allocation-admit/src/services/projection.service.ts#L110) | Same four retry delays; DLQ `fee.payment-confirmed.dlq`; deduplicated by allocation inbox event ID. |
| `admit-card.generate-requested` | Allocation/admit: issue or bulk run inserts it in allocation outbox; publisher chooses priority or bulk queue based on payload. [`admit-card.service.ts`](../services/allocation-admit/src/services/admit-card.service.ts#L100), [`outbox-publisher.ts`](../services/allocation-admit/src/messaging/outbox-publisher.ts#L16) | Default exchange; queue is `admit-card.priority` when priority is true, otherwise `admit-card.bulk` | AdmitCardWorker calls `processAdmitCardGenerateEvent`; writes inbox, renders PDF, stores it in S3-compatible storage, marks the card ready and updates run counts. [`admit-card.worker.ts`](../services/allocation-admit/src/worker/admit-card.worker.ts#L57), [`admit-card.service.ts`](../services/allocation-admit/src/services/admit-card.service.ts#L583) | Both queues have four TTL retry queues and their own `.dlq`; consumer inbox suppresses duplicate event IDs. Rendering/upload work is repeatable using the same card/object key. |
| `admit-card.invalidated` | Allocation service emits it when allocation/card lifecycle invalidates a card; allocation outbox publisher routes it to `admit-card.invalidated`. [`allocation.service.ts`](../services/allocation-admit/src/services/allocation.service.ts#L671), [`outbox-publisher.ts`](../services/allocation-admit/src/messaging/outbox-publisher.ts#L16) | Default exchange; key/queue `admit-card.invalidated` | **No consumer is wired in the checked-in source.** The queue is declared, but neither worker subscribes to it. | It has no declared DLQ or retry queue. Do not claim that a downstream invalidation consumer currently processes this event. Current card validity is enforced from allocation/card state when queried/verified. |
| `sheet.score-requested` | Scanning API: single upload, batch completion and answer-key rescore create it; scanning outbox publisher routes it. [`sheet-upload.service.ts`](../services/scanning-scoring/src/services/sheet-upload.service.ts#L58), [`answer-key.service.ts`](../services/scanning-scoring/src/services/answer-key.service.ts#L196), [`outbox-publisher.ts`](../services/scanning-scoring/src/messaging/outbox-publisher.ts#L16) | Default exchange; key/queue `sheet.score` | ScoringWorker calls `processScoringEvent`; reads sheet/key, inserts `scoring_results`, marks sheet processed, and inserts a `sheet.score-completed` outbox event. [`scoring-worker.ts`](../services/scanning-scoring/src/worker/scoring-worker.ts#L76), [`scoring.service.ts`](../services/scanning-scoring/src/services/scoring.service.ts#L124) | Four TTL retries; DLQ `sheet.score.dlq`; worker updates attempt/status metadata. Inbox event primary key plus unique `(sheet_id, answer_key_version)` score constraint deduplicate. |
| `sheet.score-completed` | ScoringWorker writes event in the same transaction as score persistence; scanning outbox publisher sends it. [`scoring.service.ts`](../services/scanning-scoring/src/services/scoring.service.ts#L220), [`outbox-publisher.ts`](../services/scanning-scoring/src/messaging/outbox-publisher.ts#L16) | Default exchange; key/queue `sheet.score-completed` | Result worker calls `processScoreCompletedEvent`; inserts result DB inbox and `raw_scoring_results`, then links matching collecting revision candidates. [`score-completed.worker.ts`](../services/result-notification/src/worker/score-completed.worker.ts#L51), [`revision.service.ts`](../services/result-notification/src/services/revision.service.ts#L198) | Four TTL retries; DLQ `sheet.score-completed.dlq`; duplicate event IDs hit result inbox; unique sheet/key result constraint also prevents conflicting duplicate scores. |
| `result.published` | Result API: `publishResultRevision` writes the event atomically with publication; notification worker's job loop publishes the result outbox. [`revision.service.ts`](../services/result-notification/src/services/revision.service.ts#L336), [`result-outbox-publisher.ts`](../services/result-notification/src/messaging/result-outbox-publisher.ts#L10) | Default exchange; key/queue `result.published` | Notification worker calls `processResultPublishedEvent`; inserts result inbox and queues one SMS-simulator notification per candidate/revision. [`notifications.worker.ts`](../services/result-notification/src/worker/notifications.worker.ts#L56), [`notification.service.ts`](../services/result-notification/src/services/notification.service.ts#L44) | Four TTL retries; DLQ `result.published.dlq`; inbox event ID and unique `(candidate, revision, channel)` stop duplicate queueing. SMS attempts/retry/fallback then run from database state, not further Rabbit events. |

The event schemas and validators live in
[`application-fee/src/events.ts`](../services/application-fee/src/events.ts#L1),
[`allocation-admit/src/events.ts`](../services/allocation-admit/src/events.ts#L1),
[`scanning-scoring/src/events.ts`](../services/scanning-scoring/src/events.ts#L1), and
[`result-notification/src/events.ts`](../services/result-notification/src/events.ts#L1).
Envelope fields include event UUID, exact event type, schema version 1, trace UUID,
aggregate UUID, occurrence timestamp and a typed payload. Consumer parsers validate
the envelope and domain fields before business logic.

### One real outbox trace: `fee.payment-confirmed`

1. `POST /api/payments/callback` validates applicant ID and non-empty gateway
   reference, then calls `processPaymentCallback`.
2. The handler locks the existing payment row. If it is already paid with the same
   reference, it returns without writing another event.
3. For a new paid callback, one `application_db` transaction updates payment
   status/reference/time, inserts a `payment_transactions` row and inserts the
   complete `fee.payment-confirmed` JSON in `outbox_events`.
4. The application service's background publisher selects unpublished outbox rows
   with `SKIP LOCKED`, sends persistent JSON to `fee.payment-confirmed`, and marks
   `published_at` only after a Rabbit publisher confirm.
5. Allocation's projection worker consumes with manual ACK and validates the
   event. Its transaction inserts the `inbox_events` key, merges the projection
   state and sets `payment_confirmed=true`; three preferences means status
   `eligible`, otherwise `pending_preferences`.
6. Only after that DB work succeeds does the worker ACK. A duplicate delivery
   conflicts on the inbox event ID and does not repeat the state change.
7. A retryable failure is sent to the next TTL queue; invalid or exhausted
   messages reach the DLQ. If the worker restarts, RabbitMQ retains the durable
   queue/message and redelivers any message left unacknowledged.

Relevant source: payment callback transaction
[`payment.routes.ts`](../services/application-fee/src/routes/payment.routes.ts#L129),
application outbox poller
[`outbox-publisher.ts`](../services/application-fee/src/messaging/outbox-publisher.ts#L16),
queue declaration and publisher confirmation
[`rabbit.ts`](../services/application-fee/src/messaging/rabbit.ts#L70),
allocation delivery
[`projection.worker.ts`](../services/allocation-admit/src/worker/projection.worker.ts#L55),
allocation projection transaction
[`projection.service.ts`](../services/allocation-admit/src/services/projection.service.ts#L110).

## 4. Outbox and inbox implementation

Each service that publishes events owns its own `outbox_events` table. The common
columns are:

| Column | Purpose |
|---|---|
| `event_id` UUID primary key | Stable event identity |
| `event_type` text | Routing/business event name |
| `trace_id` UUID | Request/flow correlation |
| `aggregate_id` UUID | Business aggregate associated with the event |
| `event` JSONB | Serialized event envelope and payload |
| `occurred_at` timestamptz | Event creation/order time |
| `published_at` nullable timestamptz | Null means still pending |

An index on `occurred_at` where `published_at IS NULL` helps the pending scan.
Every receiving service's `inbox_events` records event ID, event type, trace ID,
and processed time; `event_id` is the primary key. See the four `schema.ts` files
linked in the database section.

Business rows and their outbox row are committed together: applicant + application
event; payment state + payment event; scanned sheet + score-request event; score
result + score-completed event; admit-card record/run + generation event; result
publication + result-published event. External RabbitMQ publication is performed
later by polling publishers. Publishers use confirmation, not a distributed DB /
Rabbit transaction. The crash window after Rabbit confirm and before committing
`published_at` can cause duplicate delivery, which is why the inbox pattern is
important. `SKIP LOCKED` avoids two publisher instances selecting the same
currently locked row, but does not remove that at-least-once crash window.

There is a schema-level `application_db.inbox_events` table, but the inspected
application service has no incoming-event consumer that writes it. Likewise,
`admit-card.invalidated` is currently produced without an active consumer. These
are useful implementation facts to state in an assessment.

## 5. Candidate journey (A–N)

The login step occurs before the authenticated candidate/admin screens. It is
included in the registration/payment discussion above; the table below follows the
requested registration-to-notification sequence. Async projections can briefly
show “not synced” or “pending” until their worker handles the event.

| Workflow | Frontend → HTTP method and endpoint | Route handler → service function; database effect | Event / producer → consumer / worker | User-visible result |
|---|---|---|---|---|
| A. Registration | [`CandidateRegisterPage`](../apps/web/src/pages/candidate/CandidateRegisterPage.tsx#L72) → `POST /api/applicants` | [`applicant.routes.ts`](../services/application-fee/src/routes/applicant.routes.ts#L352): `parseApplicantRequest`, inline transaction, `formatApplicationNumber`, `buildSubmittedEvent`; inserts `applicants`, conditionally `outbox_events`. | `application.submitted` from application-fee outbox → allocation projection worker (`processApplicationSubmittedEvent`), creating/updating `candidate_projections`. | Registration success with applicant ID, candidate UUID, application UUID and candidate session. |
| B. Payment | [`CandidatePaymentPage`](../apps/web/src/pages/candidate/CandidatePaymentPage.tsx#L63) → `POST /api/payments`; then `POST /api/payments/callback` | [`payment.routes.ts`](../services/application-fee/src/routes/payment.routes.ts#L714): payment creation; `processPaymentCallback` at callback route updates `payments` and inserts `payment_transactions` and `outbox_events`. | `fee.payment-confirmed` → allocation projection worker; waiver event is created on zero-fee payment creation. | Amount/reference/status and paid timestamp; UI can replay an identical callback. |
| C. Eligibility projection | [`CandidateApplicationPage`](../apps/web/src/pages/candidate/CandidateApplicationPage.tsx#L48) → `GET /api/applicants/:id` and `GET /api/allocations/candidates/:candidateId/projection` | Application route reads applicant/payment; allocation route calls `getCandidateProjection`; projection data is in `candidate_projections`, owned by allocation DB. | Consumes `application.submitted` and `fee.payment-confirmed`; `projection.worker.ts` calls projection service functions. | Side-by-side authoritative payment/applicant state and asynchronous projection status/payment flag. |
| D. District preferences | [`CandidatePreferencesPage`](../apps/web/src/pages/candidate/CandidatePreferencesPage.tsx#L65) → `PUT /api/applicants/:applicantId/preferences` | [`applicant.routes.ts`](../services/application-fee/src/routes/applicant.routes.ts#L636) validates/stores preferences and creates outbox event transactionally. Tables: `applicants`, `outbox_events`; projection updates `candidate_projections`. | Emits another `application.submitted` event; allocation projection consumer validates district IDs. | Three ranked preferences saved; projection eventually reflects them. |
| E. Seat allocation | Admin [`AllocationsPage`](../apps/web/src/pages/admin/AllocationsPage.tsx#L69) → `POST /api/allocations/run`; candidate [`CandidateAllocationPage`](../apps/web/src/pages/candidate/CandidateAllocationPage.tsx#L38) → `GET /api/allocations/:candidateId` | [`allocation.routes.ts`](../services/allocation-admit/src/routes/allocation.routes.ts#L189) calls `runAllocation`; reads `candidate_projections`, `centre_capacity`, `centres`, `shifts`; writes `allocation_runs`, `seat_allocations`. | Allocation run itself is synchronous, not Rabbit-driven. Eligibility input came through projection consumer earlier. | Candidate sees centre, district, shift, allocation ID and run ID. |
| F. Admit-card generation and QR verification | [`CandidateAdmitCardPage`](../apps/web/src/pages/candidate/CandidateAdmitCardPage.tsx#L76) → `POST /api/admit-cards/:candidateId`; GET for status/PDF. [`VerifyQrPage`](../apps/web/src/pages/candidate/VerifyQrPage.tsx#L29) → `GET /api/admit-cards/verify/:token`. | [`admit-card.routes.ts`](../services/allocation-admit/src/routes/admit-card.routes.ts#L155) calls `issueAdmitCard`; its QR route at [line 31](../services/allocation-admit/src/routes/admit-card.routes.ts#L31) calls `verifyAdmitCard` to check the current card/allocation. Writes `admit_cards` and `outbox_events`; bulk generation also records `admit_card_runs`. PDF stored in Silo. | `admit-card.generate-requested` → priority/bulk queues → AdmitCardWorker renders/stores PDF and updates `admit_cards`. | Pending/ready status, downloadable QR-embedded PDF and valid/invalid verification response. |
| G. Scanned answer-sheet upload | Admin [`ScanningPage`](../apps/web/src/pages/admin/ScanningPage.tsx#L87) → multipart `POST /api/scans/sheets` (`candidateId`, `allocationId`, `answers`, file `image`). | [`scan.routes.ts`](../services/scanning-scoring/src/routes/scan.routes.ts#L71) calls `uploadScannedSheet`; validates current allocation over HTTP, stores S3 object and rows in `scanned_sheets`, adds scoring outbox row. | `sheet.score-requested` → `sheet.score` → ScoringWorker. | Sheet appears in admin list with uploaded/processing/processed/failed status; duplicate content reuses existing sheet. |
| H. Answer-key version creation | Admin [`AnswerKeysPage`](../apps/web/src/pages/admin/AnswerKeysPage.tsx#L93) → `POST /api/answer-keys`; rescore uses `POST /api/answer-keys/:examId/:shiftId/:version/rescore`. | [`answer-key.routes.ts`](../services/scanning-scoring/src/routes/answer-key.routes.ts#L41) calls `validateAnswerKeyQuestions` and `createAnswerKey`; persists 150 `answer_keys` rows per version. Rescore calls `rescoreSheetsForAnswerKey`. | Key creation emits no event; rescore emits `sheet.score-requested` for sheets needing that version. | Immutable version and question/drop counts, with an explicit re-score action. |
| I. Scoring worker | No candidate request; admin [`ScoringPage`](../apps/web/src/pages/admin/ScoringPage.tsx) reads `GET /api/scans/results`. | [`scoring.service.ts`](../services/scanning-scoring/src/services/scoring.service.ts#L124) calls `calculateRawScore`; writes `inbox_events`, `scoring_results`, updates `scanned_sheets`, and writes completion outbox. | Consumes `sheet.score-requested`; publishes `sheet.score-completed` through scanning outbox. | Admin sees counts, raw marks and processed status. |
| J. Result normalization | No separate UI/API normalization endpoint; normalization runs as part of publication. | [`revision.service.ts`](../services/result-notification/src/services/revision.service.ts#L336) calls `normalizeAndRank`; reads `raw_scoring_results`, writes shift statistics and `normalized_results`. Formula is in [`normalization.ts`](../services/result-notification/src/normalization.ts#L40). | Raw score arrives through `sheet.score-completed` and result worker; normalization itself is synchronous within the publish transaction. | Once published, candidate sees normalized marks and rank alongside raw-score breakdown. |
| K. Result revision creation | Admin [`CreateRevisionPage`](../apps/web/src/pages/admin/CreateRevisionPage.tsx#L49) → `GET /api/result-revisions/manifest`; submit `POST /api/result-revisions`. | [`revision.routes.ts`](../services/result-notification/src/routes/revision.routes.ts#L137) calls `getScoredResultManifest`; the POST handler at [line 175](../services/result-notification/src/routes/revision.routes.ts#L175) calls `assertRevisionMatchesManifest` then `createResultRevision`. Writes `normalization_versions`, `result_revisions`, `result_revision_shifts`, `result_revision_candidates`. | No Rabbit event on creation; score-completed can link candidates if an eligible collecting revision exists. | Actual current candidate/shift/key/score manifest; complete revision becomes ready, otherwise creation fails closed. |
| L. Result publication | Admin revisions page → `POST /api/result-revisions/:revisionId/publish` | [`revision.routes.ts`](../services/result-notification/src/routes/revision.routes.ts#L225) calls `publishResultRevision`; validates every expected sheet/score/key, creates normalized rows and marks revision published. | Same transaction adds `result.published` to result outbox; notification worker's poller publishes to queue. | Revision becomes immutable/published; result lookup can return it. |
| M. Merit-list generation/query | [`MeritListPage`](../apps/web/src/pages/candidate/MeritListPage.tsx#L46) → `GET /api/results/exams/:examId/revisions/:revisionNumber/merit-list` | [`result.routes.ts`](../services/result-notification/src/routes/result.routes.ts#L128) calls `getPublishedMeritList`; joins published normalized/raw/revision records and orders by merit rank. | No new message; Redis caches list for five minutes when available. | Published ranked list with normalized/raw marks, key/normalization version and reason. |
| N. SMS and WhatsApp notification | Candidate [`CandidateResultsPage`](../apps/web/src/pages/candidate/CandidateResultsPage.tsx#L69) → `GET /api/notifications/candidates/:candidateId`; admin [`NotificationsPage`](../apps/web/src/pages/admin/NotificationsPage.tsx#L24) lists attempts. | [`notification.service.ts`](../services/result-notification/src/services/notification.service.ts#L44) creates `notification_records`; `processOneNotification` records `notification_attempts`, retries and schedules fallback. | `result.published` → notifications worker; simulator sends SMS first, later WhatsApp fallback on exhausted or silent failure. | UI shows channel, status, attempts and failure reason; no actual telecom provider is called. |

`POST /api/auth/login` is a prerequisite for authenticated screens (candidate or
staff), not a separate stage in the requested A–N candidate journey. It is hosted
by the application-fee service and described in §2.

Key source references: allocation orchestration
[`allocation.routes.ts`](../services/allocation-admit/src/routes/allocation.routes.ts#L189)
and [`allocation.service.ts`](../services/allocation-admit/src/services/allocation.service.ts#L196);
admit-card routes and service
[`admit-card.routes.ts`](../services/allocation-admit/src/routes/admit-card.routes.ts#L155),
[`admit-card.service.ts`](../services/allocation-admit/src/services/admit-card.service.ts#L127);
scanning routes and upload service
[`scan.routes.ts`](../services/scanning-scoring/src/routes/scan.routes.ts#L71),
[`sheet-upload.service.ts`](../services/scanning-scoring/src/services/sheet-upload.service.ts#L127);
answer keys and scoring
[`answer-key.routes.ts`](../services/scanning-scoring/src/routes/answer-key.routes.ts#L41),
[`answer-key.service.ts`](../services/scanning-scoring/src/services/answer-key.service.ts#L78),
[`scoring.service.ts`](../services/scanning-scoring/src/services/scoring.service.ts#L124);
manifest, revision and normalization
[`manifest.service.ts`](../services/result-notification/src/services/manifest.service.ts#L434),
[`revision.service.ts`](../services/result-notification/src/services/revision.service.ts#L66),
[`normalization.ts`](../services/result-notification/src/normalization.ts#L40);
notification processing
[`notification.service.ts`](../services/result-notification/src/services/notification.service.ts#L44).

### Scanning is structured-answer scoring, not OCR

The sheet image is validated and persisted in object storage, but the scoring
algorithm reads the `answers` JSON stored with the upload. The checked-in scoring
service does not perform optical mark recognition or image-to-answer extraction.
The photo is an artifact/record; the supplied structured answers drive marks. Make
this distinction explicit in a technical assessment.

### Result normalization and ranking

`normalizeAndRank` computes the population mean and population standard deviation
for all raw marks and for each shift. For a non-zero shift and overall standard
deviation it maps each shift score with:

`((raw - shiftMean) / shiftStdDev) * overallStdDev + overallMean`

When either applicable standard deviation is zero, it uses the overall mean.
Normalized marks are rounded to two decimals. Ranking sorts by normalized marks
descending, then fewer wrong answers, then earlier DOB, then candidate UUID for a
deterministic final tie-break
([normalization function](../services/result-notification/src/normalization.ts#L40)).

The manifest route is at `GET /api/result-revisions/manifest`; it does not trust a
browser-generated list. The service fetches allocation reference/candidates,
current allocation per candidate, application records, answer-key summaries,
scanned sheets and local persisted raw scores. It picks the latest key version per
shift, requires a count of 150, verifies actual mobile/DOB, current allocation,
processed sheet and matching exam/shift/key score, and reports missing records.
The creation route re-fetches and compares the submitted manifest before inserting
a revision. Publication independently checks each expected candidate and sheet
against the persisted raw score, final key version and shift count, so a client
cannot publish an incomplete result
([manifest assembly](../services/result-notification/src/services/manifest.service.ts#L278),
[cross-service reads](../services/result-notification/src/services/manifest.service.ts#L434),
[revision creation gate](../services/result-notification/src/routes/revision.routes.ts#L175),
[publication gate](../services/result-notification/src/services/revision.service.ts#L336)).

## 6. Database ownership, tables and migrations

### Database boundaries

Compose runs one PostgreSQL server but creates four logical databases:
`application_db`, `allocation_db`, `scanning_db`, and `result_db`. Each service has
its own `DATABASE_URL` variable and Drizzle schema/migration directory. The schema
does not declare cross-service foreign keys: candidate, application, exam, shift,
allocation and sheet identifiers are copied as UUIDs or scalar IDs across
boundaries. RabbitMQ events maintain asynchronous projections; the result manifest
uses the owner APIs to verify/join data rather than issuing SQL into other
services' databases.

This is a small local demo's bounded service ownership, not a strict production
microservice deployment: all databases share a PostgreSQL container and credentials
in Compose, and services discover peers by HTTP/Docker hostnames.

### Application-fee schema

Full Drizzle definition:
[`application-fee/src/schema.ts`](../services/application-fee/src/schema.ts#L22).

| Table | Columns (PostgreSQL types) | Keys, constraints and indexes |
|---|---|---|
| `applicants` | `id` serial; `candidate_id`, `application_id` UUID; `application_number`, `full_name`, `email`, `mobile`, `accessibility_needs`, `photo_object_key`, `photo_sha256`, `password_hash` text; `date_of_birth` date; `district_preferences` JSONB; `created_at` timestamptz | PK `id`; unique candidate UUID, application UUID, application number, email, mobile. |
| `payments` | `id`, `applicant_id`, `amount_in_rupees` integer; `status` text; `gateway_payment_reference` text; `has_full_fee_waiver` boolean; `paid_at`, `created_at` timestamptz | PK `id`; applicant FK; unique applicant ID (one payment record/applicant); status check. |
| `payment_transactions` | `id` UUID; applicant/payment IDs integer; `event_type`, `status`, `gateway_reference`, `notes` text; amount integer; trace UUID; created timestamptz | PK; applicant and payment FKs; index `(applicant_id, created_at)`. Event types include create, waiver, callback paid/failed, retry and refund. |
| `objections` | UUID `id`; applicant/payment IDs integer; objection type, reason, status, notes text; resolved/created timestamps | PK; applicant/payment FKs; status check. |
| `refunds` | UUID `id`, objection ID; payment/applicant IDs integer; amount integer; reference/status text; created timestamptz | PK; objection/payment/applicant FKs; unique refund reference, objection, and payment; positive amount check. |
| `outbox_events` | event UUID, trace UUID, aggregate UUID; type text; event JSONB; occurred/published timestamptz | Event UUID PK; partial pending-time index. |
| `inbox_events` | event UUID, trace UUID; type text; processed timestamptz | Event UUID PK; defined in schema, no active incoming consumer was found. |

Migration history: `0000_superb_hex` applicants; `0001_gigantic_trauma`
payments; `0002_tranquil_plazm` event tables and candidate/application identity
fields; `0003_normal_white_queen` mobile uniqueness; `0004_clammy_the_watchers`
objections, payment transactions, refunds, photos and application number.

### Allocation-admit schema

Full definition:
[`allocation-admit/src/schema.ts`](../services/allocation-admit/src/schema.ts#L24).

| Table | Columns (PostgreSQL types) | Keys, constraints and indexes |
|---|---|---|
| `exams` | UUID `id`; name/status text; exam date; created timestamptz | PK. |
| `shifts` | UUID `id`, `exam_id`; shift number integer; optional shift date; start/end time | PK; exam FK; unique `(exam_id, shift_number)`. |
| `districts` | UUID `id`; name text | PK; unique name. |
| `centres` | UUID `id`, district UUID; code/name/address text; ground-floor/scribe booleans | PK; district FK; unique code. |
| `centre_capacity` | UUID `id`, centre/shift UUIDs; seat and allocated counts integer | PK; centre/shift FKs; unique pair; nonnegative/capacity check. |
| `candidate_projections` | candidate UUID PK; application UUID; optional applicant ID/application number; full name/accessibility/status text; DOB date; payment boolean; preferences JSON; photo key text; application/updated/created timestamptz | Unique application UUID; intentionally no FK into application DB. |
| `allocation_runs` | UUID `id`, exam UUID; status text; candidate counts integer; created/completed timestamptz | PK; exam FK; status/count checks. |
| `seat_allocations` | UUID `id`, run/candidate/centre/shift UUIDs; current boolean; allocated/replaced timestamps | PK; candidate/centre/shift FKs; unique run+candidate; partial unique index for one current allocation per candidate. `allocation_run_id` is not declared as an FK in this schema. |
| `admit_card_runs` | UUID `id`, exam UUID; run type/status text; total/generated/failed counts; created/completed timestamptz | PK; exam FK; type/status checks. |
| `admit_cards` | UUID `id`, optional run UUID, candidate/allocation/exam/centre/shift UUIDs; snapshot names, address, codes, date/times; version/status; PDF key/hash; failure reason; verification token; issue/generation/replacement/withdrawal fields | PK; run/candidate/allocation/exam/centre/shift FKs; unique verification token and candidate+version; partial unique active candidate card; generation status check. |
| `outbox_events`, `inbox_events` | Same event-envelope columns described above | Outbox pending index; inbox event UUID PK. |

Migration history: `0000_flashy_banshee` core exams, centres, shifts, capacities,
projections and seat allocations; `0001_romantic_starhawk` allocation runs;
`0002_ordinary_midnight` admit cards; `0003_calm_karma` admit-card runs, inbox/
outbox and generation/status fields; `0004_projection_photo_and_shift_date`
projection photo/application fields, shift date and update timestamp.

### Scanning-scoring schema

Full definition:
[`scanning-scoring/src/schema.ts`](../services/scanning-scoring/src/schema.ts#L21).

| Table | Columns (PostgreSQL types) | Keys, constraints and indexes |
|---|---|---|
| `answer_keys` | UUID `id`; exam/shift UUIDs; version/question integers; accepted answers JSONB; dropped boolean; created timestamptz | PK; unique exam+shift+version+question; shift/version/question index; version/question bounds and JSON-array checks. No cross-service exam/shift FK. |
| `sheet_batches` | UUID `id`; unique external ref text; exam/shift UUIDs; expected count integer; status text; trace UUID; created/completed timestamptz | PK; positive count and status check. |
| `scanned_sheets` | UUID `id`; optional batch UUID/index; candidate/allocation/exam/shift UUIDs; answer-key version; unique object key; image checksum; answers JSONB; upload status; attempt count; next-attempt/uploaded/processed timestamps; trace UUID | PK; batch FK; unique candidate+allocation; partial unique batch+scan index; status/attempt checks; status+upload-time index. Other UUIDs are service-boundary references, not FKs. |
| `scoring_results` | UUID `id`; scanned-sheet UUID; candidate UUID; key version; correct/wrong/blank/dropped integer counts; numeric(8,2) raw marks; trace UUID; created timestamptz | PK; sheet FK; unique sheet+key version; candidate/time index; exactly 150 total answer outcomes and positive key version checks. |
| `outbox_events`, `inbox_events` | Same common event columns | Outbox pending-time index; inbox event UUID PK. |

Migration history: `0000_sad_cobalt_man` answer keys, sheets, scoring and messaging
tables; `0001_sheet_batches_and_scan_index` resumable batches and optional scanned
sheet batch/index fields plus their partial uniqueness constraint.

### Result-notification schema

Full definition:
[`result-notification/src/schema.ts`](../services/result-notification/src/schema.ts#L18).

| Table | Columns (PostgreSQL types) | Keys, constraints and indexes |
|---|---|---|
| `normalization_versions` | UUID `id`; exam UUID; version integer; formula/stddev/zero-stddev rule text; created timestamptz | PK; unique exam+version; positive version and supported formula/rule checks. |
| `result_revisions` | UUID `id`; exam UUID; revision number; normalization UUID; reason/status text; optional schedule; overall mean/stddev numeric(12,6); created/published timestamptz | PK; normalization FK; unique exam+revision; status/reason/number checks; exam/status/revision index. |
| `result_revision_shifts` | UUID `id`, revision UUID, shift UUID; key version/count integers; raw mean/stddev numeric(12,6) | PK; revision FK; unique revision+shift; positive version/count; shift index. |
| `raw_scoring_results` | UUID `id`, unique source event UUID; sheet/candidate/exam/shift UUIDs; key version and answer counts integers; numeric(8,2) raw marks; trace UUID; scored/received timestamps | PK; unique sheet+key version; exactly 150 counts, mark range and key-version checks; exam+shift+key index. |
| `result_revision_candidates` | UUID `id`; revision/shift UUIDs; candidate/sheet UUIDs; optional mobile text; DOB date; optional raw-result UUID | PK; FKs to revision, revision shift and raw result; unique revision+candidate and revision+sheet; partial index on unscored candidates. |
| `normalized_results` | UUID `id`; revision/candidate/raw-result/normalization UUIDs; numeric(8,2) normalized marks; rank integer; created timestamptz | PK; FKs to each referenced result entity; unique revision+candidate, revision+rank, revision+raw score; positive rank and rank index. |
| `inbox_events`, `outbox_events` | Common event columns | Inbox event UUID PK; outbox partial pending-time index. |
| `notification_records` | UUID `id`; candidate/revision UUIDs; channel/phone/status text; attempt count; next-attempt/receipt timestamps; optional delivery boolean/failure reason; trace UUID; created/updated timestamptz | PK; revision FK; unique candidate+revision+channel; nonnegative attempts; due-work index. |
| `notification_attempts` | UUID `id`, notification UUID; attempt number; provider/outcome text; optional delivery boolean/error; attempted/receipt timestamps | PK; notification FK; unique notification+attempt; positive attempt number and notification index. |

Migration history: `0000_groovy_hitman` normalization, revision, raw/normalized
result, candidate/shift manifests and inbox tables; `0001_pale_queen_noir`
notification records/attempts, result outbox and the candidate mobile snapshot.

### ER diagram

Solid arrows are database foreign keys inside a service database. Cross-service
identifiers (for example applicant to candidate projection) are deliberately not
SQL foreign keys.

```mermaid
erDiagram
  applicants ||--o| payments : "one payment row"
  applicants ||--o{ payment_transactions : records
  payments ||--o{ payment_transactions : records
  applicants ||--o{ objections : files
  payments ||--o{ objections : concerns
  objections ||--o| refunds : may_resolve_as
  payments ||--o| refunds : may_refund

  exams ||--o{ shifts : schedules
  exams ||--o{ allocation_runs : runs
  districts ||--o{ centres : contains
  centres ||--o{ centre_capacity : capacity
  shifts ||--o{ centre_capacity : capacity
  candidate_projections ||--o{ seat_allocations : receives
  centres ||--o{ seat_allocations : assigned_at
  shifts ||--o{ seat_allocations : assigned_for
  exams ||--o{ admit_card_runs : issues
  candidate_projections ||--o{ admit_cards : owns
  seat_allocations ||--o{ admit_cards : supports
  admit_card_runs ||--o{ admit_cards : groups

  sheet_batches ||--o{ scanned_sheets : groups
  scanned_sheets ||--o{ scoring_results : scores

  normalization_versions ||--o{ result_revisions : configures
  result_revisions ||--o{ result_revision_shifts : includes
  result_revisions ||--o{ result_revision_candidates : includes
  result_revision_shifts ||--o{ result_revision_candidates : manifests
  raw_scoring_results ||--o{ result_revision_candidates : links
  result_revisions ||--o{ normalized_results : publishes
  result_revision_candidates ||--o| normalized_results : ranks
  raw_scoring_results ||--o{ normalized_results : normalizes
  normalization_versions ||--o{ normalized_results : applies
  result_revisions ||--o{ notification_records : notifies
  notification_records ||--o{ notification_attempts : attempts
```

The ER diagram is necessarily grouped by service. The real inter-service links are
event/API values such as `candidate_id`, `application_id`, `exam_id`, `shift_id`,
`allocation_id`, and `sheet_id`, rather than cross-database foreign keys.

## 7. Redis, S3-compatible storage and API boundaries

### Redis result cache

[`cache/redis.ts`](../services/result-notification/src/cache/redis.ts#L1) implements
a small RESP client over Node TCP sockets rather than using a Redis package. It
supports `GET`, `SET ... EX`, and `DEL`; each socket has a short 350 ms timeout.
Result query code caches latest candidate results for 60 seconds, a specific
revision lookup for 300 seconds, and a merit list for 300 seconds
([`result-query.service.ts`](../services/result-notification/src/services/result-query.service.ts#L64)).
Publishing a revision deletes `result:latest:<candidateId>` keys for its candidates
([`revision.service.ts`](../services/result-notification/src/services/revision.service.ts#L336)).
Redis errors/misses fall back to PostgreSQL; cache availability is not a correctness
requirement. `REDIS_URL`, `REDIS_HOST`, and `REDIS_PORT` configure it.

### Silo / MinIO-compatible object storage

Compose runs `pgsty/silo:latest` with the S3-compatible API on port 9000 and console
on 9001. Service storage adapters use AWS SDK S3 commands with path-style addressing,
configured endpoint/credentials/bucket, and create the bucket when missing. The
application service stores candidate photos; allocation stores admit-card PDFs;
scanning stores uploaded sheet images. Keys/checksums are persisted in the owning
service database. The upload route stores image data separately from its metadata,
and uses deterministic content-based keys/checksums where implemented
([application S3 adapter](../services/application-fee/src/storage/s3.ts#L1),
[admit-card S3 adapter](../services/allocation-admit/src/storage/s3.ts#L1),
[scanning S3 adapter](../services/scanning-scoring/src/storage/s3.ts#L1)).

### HTTP service calls

The scanning service validates a candidate's supplied allocation by calling the
allocation API; it does not join allocation DB tables directly
([`allocation-client.ts`](../services/scanning-scoring/src/services/allocation-client.ts#L6)).
The result manifest similarly calls allocation, application and scanning APIs and
joins their responses with its own persisted raw scores
([`manifest.service.ts`](../services/result-notification/src/services/manifest.service.ts#L434)).
The Silo object store is accessed through S3, not through database joins.

## 8. Docker Compose and local networking

Compose declares 17 containers: four infrastructure containers, four migration
jobs, four APIs, and five workers. All attach to the `parikshahub` bridge network.
Only PostgreSQL, Redis, RabbitMQ and Silo have Compose health checks; API/worker
containers rely on their dependency conditions and application logs. Named data
volumes are `postgres_data`, `redis_data`, `rabbitmq_data`, and `minio_data`.

| Compose service | Image/build and ports | Environment variable names (values omitted) | Volumes / health / dependencies / startup |
|---|---|---|---|
| `postgres` | `postgres:16`; host configurable port → 5432; internal hostname `postgres` | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `postgres_data`; health via `pg_isready`; mounts read-only `scripts/init-postgres.sh`; starts PostgreSQL. |
| `redis` | `redis:7-alpine`; host configurable port → 6379; hostname `redis` | No credentials passed in Compose | `redis_data`; health via `redis-cli ping`; starts Redis with append-only persistence. |
| `rabbitmq` | `rabbitmq:3-management`; 5672 and management 15672; hostname `rabbitmq` | `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS` | `rabbitmq_data`; health via `rabbitmq-diagnostics ping`; starts broker/management UI. |
| `minio` | `pgsty/silo:latest`; 9000 and 9001; hostname `minio` | S3-compatible root access/secret variable names | `minio_data`; health via S3-compatible live endpoint; command starts server with console. |
| `application-migrate` | Builds application-fee Dockerfile; no host port | `APPLICATION_DATABASE_URL` | No volume/health check; waits for PostgreSQL healthy; `npm run db:migrate`; restart disabled. |
| `application-fee` | Builds application-fee Dockerfile; host configurable port → 3004; hostname `application-fee` | `APPLICATION_DATABASE_URL`, `RABBITMQ_URL`, `MINIO_ENDPOINT`, `MINIO_PORT`, `MINIO_BUCKET`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `AUTH_REQUIRED` | Waits for its migration job, PostgreSQL, RabbitMQ and Silo; runs Dockerfile default `npm run start`. |
| `allocation-migrate` | Builds allocation-admit Dockerfile; no host port | `ALLOCATION_DATABASE_URL` | Waits for PostgreSQL; `npm run db:migrate`; restart disabled. |
| `allocation-admit` | Builds allocation-admit Dockerfile; host configurable port → 3000; hostname `allocation-admit` | `ALLOCATION_DATABASE_URL`, `RABBITMQ_URL`, MinIO/S3 variables, `AUTH_REQUIRED` | Waits for migration, PostgreSQL, RabbitMQ and Silo; default `npm run start`. |
| `allocation-worker` | Same allocation-admit Dockerfile; no host port | `ALLOCATION_DATABASE_URL`, `RABBITMQ_URL` | Waits for migration, PostgreSQL and RabbitMQ; runs `npm run worker` (projection consumer). |
| `admit-card-worker` | Same allocation-admit Dockerfile; no host port | `ALLOCATION_DATABASE_URL`, `RABBITMQ_URL`, MinIO/S3 variables | Waits for migration, PostgreSQL, RabbitMQ and Silo; runs `npm run admit-worker`. |
| `scanning-migrate` | Builds scanning-scoring Dockerfile; no host port | `SCANNING_DATABASE_URL` | Waits for PostgreSQL; `npm run db:migrate`; restart disabled. |
| `scanning-scoring` | Builds scanning-scoring Dockerfile; host configurable port → 3001; hostname `scanning-scoring` | `SCANNING_DATABASE_URL`, `RABBITMQ_URL`, MinIO/S3 variables, `ALLOCATION_SERVICE_URL` | Waits for migration, PostgreSQL, RabbitMQ and Silo; `host.docker.internal` extra host; default `npm run start`. |
| `scoring-worker` | Same scanning-scoring Dockerfile; no host port | `SCANNING_DATABASE_URL`, `RABBITMQ_URL` | Waits for migration, PostgreSQL and RabbitMQ; runs `npm run worker`. |
| `result-migrate` | Builds result-notification Dockerfile; no host port | `RESULT_DATABASE_URL` | Waits for PostgreSQL; `npm run db:migrate`; restart disabled. |
| `result-notification` | Builds result-notification Dockerfile; host configurable port → 3002; hostname `result-notification` | `RESULT_DATABASE_URL`, `REDIS_URL`, `APPLICATION_SERVICE_URL`, `ALLOCATION_SERVICE_URL`, `SCANNING_SERVICE_URL` | Waits for migration, PostgreSQL, Redis and the three upstream APIs to start; default `npm run start`. |
| `result-worker` | Same result-notification Dockerfile; no host port | `RESULT_DATABASE_URL`, `RABBITMQ_URL` | Waits for migration, PostgreSQL and RabbitMQ; runs `npm run worker` (score-completed consumer). |
| `notifications-worker` | Same result-notification Dockerfile; no host port | `RESULT_DATABASE_URL`, `RABBITMQ_URL` | Waits for migration, PostgreSQL and RabbitMQ; runs `npm run notifications:worker`. |

Exact definitions and `depends_on` conditions are in
[`docker-compose.yml`](../docker-compose.yml#L4). Each service Dockerfile uses
Node 22 Alpine, installs its package lock with `npm ci`, copies source/migrations,
and exposes only its API's internal port; worker containers override the command
([application Dockerfile](../services/application-fee/Dockerfile),
[allocation Dockerfile](../services/allocation-admit/Dockerfile),
[scanning Dockerfile](../services/scanning-scoring/Dockerfile),
[result Dockerfile](../services/result-notification/Dockerfile)).

### `localhost` versus Compose hostnames

* In the Windows browser, `http://localhost:3001` means port 3001 on Windows/the
  Docker host. Compose publishes the container port there; Vite's browser-side
  defaults use `localhost`.
* From one Compose container to another, use the Compose service hostname and
  container port: `postgres:5432`, `rabbitmq:5672`, `redis:6379`,
  `minio:9000`, `allocation-admit:3000`, etc. `localhost` inside a container means
  that same container, not the Windows host and not another service.
* Vite is not a Compose service in this file. Run it on Windows (normally port
  5173) so the browser can access the host-published API ports.
* `scripts/init-postgres.sh` creates the allocation, scanning and result databases
  if absent; PostgreSQL creates `application_db` from `POSTGRES_DB`. Docker init
  scripts run when a fresh data directory is initialized; named database volumes
  are persistent and must not be deleted to apply normal migrations.

The safe root environment template is [`.env.example`](../.env.example). It
contains variable names and local placeholders; do not copy actual secret values
into documentation. The Compose defaults and example placeholders are for local
development only.

### Local startup shape

The repository's README documents this general workflow: configure a local `.env`,
start Compose services, then start Vite from `apps/web`. The actual Compose file
includes all four APIs and workers; contrary to the current README prose,
application-fee and allocation-admit are in Compose
([README](../README.md#L1), [Compose services](../docker-compose.yml#L83)).

Typical commands from PowerShell at the repository root:

```powershell
Copy-Item .env.example .env
docker compose up --build -d
docker compose ps
npm.cmd install --prefix apps/web
npm.cmd run dev --prefix apps/web
```

The backend API ports are application 3004, allocation 3000, scanning 3001, and
result 3002; the browser defaults are in
[`apps/web/.env.example`](../apps/web/.env.example). Apply migrations with the
Compose migration jobs or the service `db:migrate` scripts using the correct
service database URL. Health paths are `/health`. Do not use volume deletion or
database reset commands as a migration strategy.

## 9. Tests and integration evidence

Service test scripts use Node's test runner through `tsx`. The scanning test
runner sets host-local PostgreSQL/RabbitMQ/Silo endpoints and runs scanning,
scoring and worker integration tests serially
([`scanning-scoring/tests/run-integration.ts`](../services/scanning-scoring/tests/run-integration.ts#L1)).
The application integration suite uses a random email/mobile and tracks created
IDs for cleanup
([`payment.integration.test.ts`](../services/application-fee/tests/payment.integration.test.ts#L1)).
Allocation/admit-card fixtures use random UUIDs and test names; root tests use a
tracker and clean up records they create
([`allocation.integration.test.ts`](../services/allocation-admit/tests/allocation.integration.test.ts#L1),
[`admit-card.integration.test.ts`](../services/allocation-admit/tests/admit-card.integration.test.ts#L1),
[`tests/test-harness.ts`](../tests/test-harness.ts#L150)).

Coverage includes:

* Registration validation, unique email/mobile, payment callbacks, retries,
  refunds and candidate isolation.
* Deterministic preference fallback, capacity locking/concurrency, projection
  idempotency, accessibility and allocation history.
* Admit-card PDF generation, QR validation, replacement/withdrawal, retries and
  DLQ behavior.
* Multipart upload/idempotency, batch continuation, answer-key validation,
  scoring counts, rescore, worker retries and duplicate delivery.
* Manifest completeness/final-key matching, publication gates, normalization,
  revision immutability, cache invalidation and notification dedupe/fallback.
* Root `tests/e2e-workflows.test.ts` includes a candidate workflow and an
  admin/controller workflow; `tests/invariants.test.ts` and
  `tests/scenarios.test.ts` cover cross-service invariants/scenarios.

The root e2e harness starts all four Express apps on random loopback ports and
temporarily sets service URLs. It uses actual configured backing PostgreSQL and
Silo dependencies, with test-owned records tracked for cleanup. Use a disposable
local test environment; do not point integration tests at production data.
The separate notification E2E test exercises a real RabbitMQ path when the broker
is available.

## 10. Repository documentation mismatches and implementation boundaries

The current README's service list and Compose instructions are stale in several
places. It says application-fee/allocation-admit are not in Compose and that
there is no application-to-allocation event flow, no AdmitCardWorker, and no
persisted login. The checked-in Compose, publishers/workers and source code show
those pieces are present. Prefer the implementation references above over those
outdated README statements. Some other README statements remain accurate: the
portal is a local demo, scanning scoring consumes structured answers rather than
OCR, and SMS/WhatsApp are simulators.

Additional boundaries to explain candidly:

* No OCR/image recognition pipeline is implemented; answers are structured JSON.
* The gateway and notification providers are simulators, not third-party services.
* `AUTH_REQUIRED` defaults false in Compose, and source contains development
  fallback secrets/credentials. Set local environment secrets deliberately; do
  not expose this setup to the public internet.
* Result-manifest aggregation has bounded list endpoints (200-row candidate/
  applicant/sheet results and up to 100 answer-key summaries); it fails closed
  rather than claiming completeness beyond those bounds.
* `admit-card.invalidated` has a producer and queue declaration but no consuming
  worker in this source snapshot.
* The UI talks directly to APIs, so browser CORS, correct host port mappings and
  API origin settings are required for local operation.

## 11. Suggested short oral explanation

> “ParikshaHub is a React portal over four Express services. Each service owns its
> own PostgreSQL database and Drizzle migrations. Application and payment state
> are authoritative in application-fee; RabbitMQ outbox events update an
> allocation-owned candidate projection. Allocation is synchronous and
> deterministic; admit-card rendering is asynchronous. Scanning stores the sheet
> image in S3-compatible storage but scores the submitted 150-answer JSON using
> immutable answer-key versions. A scoring worker emits a completion event, and
> the result service persists raw scores, builds a final-key candidate manifest,
> normalizes across shifts and publishes immutable numbered revisions. Publishing
> triggers simulated SMS/WhatsApp notifications. Outbox/inbox tables provide
> atomic event recording and duplicate-tolerant at-least-once delivery; Redis is
> an optional cache, not the system of record.”
