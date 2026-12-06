# Architecture

## Principle

ParikshaHub is organized as a few independently runnable backend services. Each service owns
its PostgreSQL database. The scanning and result workflows communicate through RabbitMQ;
the application/payment-to-allocation event flow is not connected yet. Redis is present in
Compose but is not currently used by the services. Silo provides the S3-compatible file
store.

## Services   

| Service | Responsibility | Owns |
|---|---|---|
| `application-fee-service` | Applicant registration and simulated payment creation/callback/status | Applicant and payment records |
| `allocation-admit-service` | Deterministic allocation and admit-card metadata/QR verification | Allocation, seat and card records |
| `scanning-scoring-service` | Scanned-sheet uploads, answer-key versions and raw scoring | `answer_keys`, `scanned_sheets`, `scoring_results`, `outbox_events`, `inbox_events` |
| `result-notification-service` | Consumes completed scores, normalizes marks, publishes numbered result revisions, serves candidate/merit lookups and queues simulated delivery | Raw-score projection, normalization versions, revisions, normalized results and notification delivery records |
| `web` | Local API workflow console for the implemented endpoints | No database |

All four APIs use Express and Drizzle. The web console is not role-based, and there is no
server-enforced authentication or authorization.

## Worker kinds

Workers currently implemented:

1. **ScoringWorker**
   - Consumes `sheet.score-requested` events.
   - Reads structured answers and the shift-specific key version from `scanning_db`.
   - Persists raw marks and acknowledges only after the database transaction commits.
   - Does not perform OCR or score normalization.
2. **Result normalization worker**
   - Consumes `sheet.score-completed` from RabbitMQ and projects raw scoring data into
     `result_db` idempotently.
   - Acknowledges after the result database transaction commits; transient failures use
     delayed retry queues and invalid/exhausted events go to a dead-letter queue.
3. **NotificationWorker**
   - Consumes `result.published`, deduplicates with the result database inbox, and records
     SMS/WhatsApp simulator attempts and receipt state.
   - Resumes queued notifications and due receipt checks from PostgreSQL after restart.

Notification delivery is simulated locally by a separate worker; no real SMS or WhatsApp
provider is contacted.

An asynchronous AdmitCardWorker and PDF rendering pipeline are planned but not implemented.

## Database ownership

- Every service gets a separate PostgreSQL database: `application_db`,
  `allocation_db`, `scanning_db`, `result_db`.
- A service cannot read another service's tables.
- RabbitMQ events carry only the fields needed for the consumer.
- Redis is currently unused; PostgreSQL is the source of truth.

## Object storage

Recommended buckets:
- `sheets/<shift-id>/<candidate-id>/<allocation-id>/<sha256>.ext`
- `admit-cards/<run-id>/<candidate-id>/vN.pdf`
- `photos/<candidate-id>/<sha256>.ext`

Database rows store bucket/object key and checksum. Object storage is never the sole source
of a candidate's personal status.

## Architecture diagram

```mermaid
flowchart LR
    UI["React + Vite\nLocal API console"] --> App["application-fee-service\nExpress + Drizzle"]
    UI --> Alloc["allocation-admit-service\nExpress + Drizzle"]
    UI --> Scan["scanning-scoring-service\nExpress + Drizzle"]
    UI --> Result["result-notification-service\nExpress + Drizzle"]

    Scan -->|sheet/scoring events| MQ
    Result -->|result.published outbox| MQ

    MQ --> Scoring["ScoringWorker"]
    MQ --> Result
    MQ --> Notify["NotificationWorker"]

    App --> AppDB[(application_db)]
    Alloc --> AllocDB[(allocation_db)]
    Scan --> ScanDB[(scanning_db)]
    Result --> ResultDB[(result_db)]

    Scan --> MinIO[(MinIO / Silo)]
    MQ --> DLQ["Retry / Dead-letter queues"]
```

## Communication rules

- HTTP is for synchronous commands and read APIs.
- RabbitMQ is for facts about completed state changes.
- A service publishes events through a transaction outbox.
- Consumers write events into an inbox before applying duplicate-sensitive work.
- Events carry `eventId`, `traceId`, `eventType`, `schemaVersion`, `occurredAt`,
  `aggregateId` and `payload`.
- Old/new event shapes add optional fields and avoid deleting fields in the minimum.

## Failure handling

### Duplicate events
The inbox stores `eventId` once. Applying the same event twice returns the existing result.

### Retry
Transient failures use RabbitMQ exponential back-off with a maximum attempt count. Permanent
corrupt-image or invalid payload work goes to a dead-letter queue.

### Worker crash
Jobs are acked only after the database state is committed and the next event is placed in the
outbox. Kill/restart resumes incomplete jobs. The run uses database state as a checkpoint,
not only in-memory counters.

### Interruption
Upload metadata remains in PostgreSQL/MinIO multipart state. A hub obtains/resumes a
matching upload by stable batch and object IDs. Duplicate objects are detected by checksum.

## Read models

The result service maintains a result read model. Redis is a cache of this model. PostgreSQL
is rebuildable history. The minimum design does not allow Redis to make an unpublished
result visible.

## Docker Compose

The current Compose project includes PostgreSQL, Redis, RabbitMQ, MinIO/Silo, the
Scanning & Scoring API and worker, plus the Result & Normalization API, its additive
migration job, its score-event worker and its notification worker. The application-fee,
allocation-admit, frontend, admit-card worker and simulators remain outside Compose.

The result API is available at port `3002`; start its standalone API with
`cd services/result-notification && npm run start`, its worker with
`npm run worker`, and apply its migration with `npm run db:migrate`. Run its checks with
`npm run typecheck` and `npm test`. In Compose, use
`docker compose up --build result-notification result-worker notifications-worker`.

Result publication is an explicit controller API operation, not an automatic side effect of
scoring. Its manifest records the required candidate/sheet IDs, DOB snapshots and final
answer-key version per shift. The service currently receives DOB through that manifest
because there is not yet a candidate-projection event; the manifest also snapshots the
notification mobile number. No other service database is queried. Notification provider
delivery is simulated, and authentication is not implemented; protect controller publication
and notification endpoints behind a trusted network until platform authentication is available.

More deployable processes are allowed only if they solve a minimum need.

## Mandatory scenario workflows

### Scenario 1: gateway timeout and duplicate/late callback

```mermaid
sequenceDiagram
    participant C as Candidate
    participant App as application-fee-service
    participant GW as Payment gateway simulator
    participant DB as application_db

    C->>App: Initiate payment
    App->>GW: Create payment
    GW-->>App: Timeout
    App-->>C: Payment pending
    GW->>App: Success callback (first)
    App->>DB: Reconcile and insert payment success
    GW->>App: Success callback (duplicate)
    App->>DB: Same gateway_ref; no second change
    GW->>App: Status query result
    App->>DB: Read terminal success
    App-->>C: Paid exactly once

    Note over App,DB: Automated test also injects the duplicate callback one hour later.
```

Test proof: exactly one successful `Payment` row, one application paid state and one
published fee-confirmed event.

### Scenario 2: deterministic allocation for 9 lakh applications

```mermaid
flowchart TD
    Seed["Seed 900k applications,\ncentres and capacities"] --> Freeze["Freeze input fingerprint\nand stable sort key"]
    Freeze --> Tx["Allocate in transactional batches"]
    Tx --> Sort["District preference rank,\napplication time, candidate ID"]
    Sort --> Reserve["Reserve centre/shift capacity"]
    Reserve --> Check{"Centre capacity\nnot exceeded?"}
    Check -->|No| Fail["Fail with invariant error"]
    Check -->|Yes| Save["Save one current allocation"]
    Save --> Rerun["Run again with identical input"]
    Rerun --> Compare["Compare candidate/centre/shift mapping"]
    Compare --> Pass["Pass if mapping is identical"]
```

Test proof: a seed and scale factor are documented, every seat count is at or below
capacity, every accessibility need is met, and rerun mapping is identical.

### Scenario 4: admit-card run survives worker kill

```mermaid
sequenceDiagram
    participant C as Controller
    participant A as allocation-admit-service
    participant Q as RabbitMQ
    participant W as AdmitCardWorker
    participant DB as allocation_db
    participant M as MinIO

    C->>A: Start admit-card run
    A->>DB: Create run and unresolved card rows
    A->>Q: Publish one bulk job per candidate
    W->>Q: Consume jobs
    W->>M: Render/write card
    W->>DB: Mark card generated with version
    Note over W: Kill worker after a controlled number of jobs
    W--xQ: No ack for in-flight jobs
    Q->>W: Redeliver jobs after restart
    W->>DB: Check existing generated card
    W->>M: Skip existing object or complete missing one
    W->>DB: Complete run checkpoints
    A->>C: Run status complete with no gaps
```

Test proof: worker kill at a seed-selected offset, restart, and compare generated candidate
set/card versions against expected set; no missing or duplicate logical cards.

### Scenario 7: deduplicated sheet upload (minimum simulator)

```mermaid
sequenceDiagram
    participant H as Scanning hub simulator
    participant S as scanning-scoring-service
    participant M as MinIO
    participant DB as scanning_db
    participant Q as sheet.score

    H->>S: Send candidate, allocation, image and structured answers
    S->>S: Validate current allocation over HTTP
    S->>M: Store image with checksum-derived object key
    S->>DB: Save sheet and outbox event in one transaction
    S->>Q: Publish sheet.score-requested from outbox
    H->>S: Repeat the same upload
    S->>DB: Find existing candidate/allocation sheet
    S-->>H: Return existing sheet without another score event
    Note over H,S: An interrupted object upload can be retried safely
```

Test proof: repeated identical uploads leave one sheet and one score-requested event. The
minimum simulator is a single-sheet multipart endpoint, not a resumable batch/part protocol.

### Scenario 10: revised key re-score and re-normalise

```mermaid
sequenceDiagram
    participant C as Controller
    participant S as scanning-scoring-service
    participant DB as scanning_db
    participant Q as RabbitMQ
    participant W as ScoringWorker
    participant R as result-notification-service

    C->>S: Publish key version\n3 answers changed, 1 dropped
    S->>DB: Store new answer-key version
    S->>DB: Store scoring/normalisation run
    S->>Q: Publish one re-score job per affected sheet
    loop Until all affected sheets complete
        W->>Q: Consume re-score job
        W->>DB: Score against new key/version
        W->>DB: Save raw marks once
        W->>Q: Publish score-completed
    end
    S->>DB: Recompute shift/overall statistics
    S->>DB: Create numbered revision and explanations
    S->>R: Publish revision-ready event
    R->>R: Build published result read model
    R-->>C: Revision available
```

Test proof: affected sheets use the new key, dropped question gives every candidate +1,
normalisation is recomputed with stored parameters and mark explanations name changed
questions and old/new key versions.
