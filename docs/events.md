# Events and Queues

## Broker and queue choice

Use RabbitMQ. It provides durable queues, acknowledgements, dead-letter queues and
competing consumers with less operational work than Kafka for this minimum. Redis is
currently unused. RabbitMQ is the asynchronous control plane, not the source of truth.

The event catalogue below records the target architecture. The implemented event flow is
`sheet.score-requested` → `sheet.score-completed` → `result.published`; other listed flows
are planned unless explicitly described as implemented.

## Queue list

| Queue | Producer | Consumer | Priority |
|---|---|---|---|
| `admit-card.bulk` (planned) | allocation service | AdmitCardWorker | normal |
| `admit-card.priority` (planned) | allocation service | AdmitCardWorker | high |
| `sheet.ingest` (planned) | scanning service | Scanning worker/API ingest process | normal |
| `sheet.score` | scanning service | ScoringWorker | normal |
| `sheet.score-completed` | ScoringWorker outbox publisher | Result normalization worker | normal |
| `result.published` | result service outbox publisher | NotificationWorker | normal |
| `<queue>.retry.N` | RabbitMQ client | same consumer | delayed |
| `<queue>.dlq` | RabbitMQ | operators/API inspect endpoint | none |

No queue is purely “fire and forget”: the database state is also inspectable.

## Envelope

```json
{
  "eventId": "uuid",
  "eventType": "payment.succeeded",
  "schemaVersion": 1,
  "traceId": "uuid",
  "aggregateId": "uuid",
  "occurredAt": "2026-12-05T10:00:00Z",
  "payload": {}
}
```

## Minimum event catalogue

| Event | v | Producer | Consumer | Idempotency key |
|---|---:|---|---|---|
| `application.submitted` | 1 | application service | allocation service | application ID |
| `fee.payment-confirmed` | 1 | application service | allocation service | application ID + gateway reference |
| `allocation.requested` | 1 | controller | allocation service | run ID |
| `allocation.completed` | 1 | allocation service | admit-card/result consumers | run ID |
| `admit-card.run-requested` | 1 | allocation service/controller | AdmitCardWorker | run ID |
| `admit-card.generated` | 1 | AdmitCardWorker | result/projection service | candidate ID + run ID + version |
| `admit-card.invalidated` | 1 | allocation service | result/QR projection | candidate ID + card version |
| `sheet.batch.uploaded` | 1 | hub/scanning API | scanning ingest process | batch external ref |
| `sheet.image.received` | 1 | hub/scanning API | sheet ingest process | batch ID + scan index + SHA-256 |
| `sheet.score-requested` | 1 | scanning service/controller | ScoringWorker | sheet ID + key version |
| `sheet.score-completed` | 1 | ScoringWorker | Result & Normalization worker | sheet ID + key version |
| `answer-key.revision-published` | 1 | controller/scanning service | ScoringWorker/result service | revision ID |
| `normalisation.completed` | 1 | planned | planned result publisher | key revision ID + normalisation version |
| `result.revision-ready` | 1 | planned | planned | revision ID |
| `result.published` | 1 | Result & Normalization service | NotificationWorker | revision ID |
| `notification.requested` | 1 | planned | planned notification simulator | candidate ID + revision ID + channel |

No event may rely on a consumer reading another service's database.

Result publication is an explicit API operation. The state transition and
`result.published` outbox row commit together.

## Transactional publishing

For implemented event-producing state changes, the database transaction adds an outbox row.
A publisher process moves outbox rows to RabbitMQ. If a crash happens after state commit but
before publish, the outbox publisher retries. If publish happens twice, consumers deduplicate
by `eventId`. Application-fee and allocation-admit do not yet publish events.

### Implemented scanning event

The Scanning & Scoring API inserts `sheet.score-requested` into `outbox_events` in the same
transaction that creates a scanned-sheet row. A confirm-publishing process sends it to the
durable `sheet.score` queue. The ScoringWorker writes the event ID to `inbox_events` and
persists the result in one scanning database transaction before acknowledging the message.

```json
{
  "eventId": "uuid",
  "eventType": "sheet.score-requested",
  "schemaVersion": 1,
  "traceId": "uuid",
  "aggregateId": "sheet-uuid",
  "occurredAt": "2026-12-06T10:00:00Z",
  "payload": {
    "sheetId": "sheet-uuid",
    "candidateId": "candidate-uuid",
    "allocationId": "allocation-uuid",
    "examId": "exam-uuid",
    "shiftId": "shift-uuid",
    "answerKeyVersion": 1
  }
}
```

Retry queues are named `sheet.score.retry.1000ms`, `sheet.score.retry.5000ms`,
`sheet.score.retry.15000ms` and `sheet.score.retry.60000ms`; RabbitMQ returns expired
messages to `sheet.score`. Invalid or exhausted messages go to `sheet.score.dlq`.
`traceId` is copied into retry/DLQ headers and stored with scoring rows.

### Completed-score event consumed by Result & Normalization

The ScoringWorker writes a `sheet.score-completed` event to the scanning service's
transactional outbox in the same PostgreSQL transaction as the raw score. The outbox
publisher sends it to the durable `sheet.score-completed` queue. The result worker validates
the event, inserts its `eventId` into `result_db.inbox_events`, and stores a separate raw
score projection in one result database transaction before acknowledging the delivery.

```json
{
  "eventId": "uuid",
  "eventType": "sheet.score-completed",
  "schemaVersion": 1,
  "traceId": "uuid",
  "aggregateId": "sheet-uuid",
  "occurredAt": "2026-12-06T10:00:00Z",
  "payload": {
    "sheetId": "sheet-uuid",
    "candidateId": "candidate-uuid",
    "examId": "exam-uuid",
    "shiftId": "shift-uuid",
    "answerKeyVersion": 1,
    "correctCount": 100,
    "wrongCount": 10,
    "blankCount": 39,
    "droppedCount": 1,
    "rawMarks": 98.5
  }
}
```

The event represents raw scoring only. The result worker does not normalize or publish
results as part of event handling. Events are matched against an explicit revision manifest;
only a score for the manifest's exact final key version counts toward publication. Retry
queues are `sheet.score-completed.retry.1000ms`, `.5000ms`, `.15000ms` and `.60000ms`;
invalid or exhausted messages go to `sheet.score-completed.dlq`. The event's trace ID is
stored in the raw-score projection and preserved in retry/DLQ headers.
The result-published event contains the revision ID, exam ID and revision number; recipient
phone numbers remain in the result database and are not put on the broker. The notification
worker deduplicates with the same result database inbox, creates one SMS record per candidate
and revision, then attempts WhatsApp only when SMS permanently fails, exhausts retries or
times out without a delivery receipt. Retry queues use the same 1s, 5s, 15s and 60s delays;
poisoned or exhausted publication events go to `result.published.dlq`.

The notification worker applies a per-process SMS interval of 10ms (100 sends/second) and
the simulator silently drops approximately 2% of SMS sends. Provider acceptance is recorded
as `sent`; a later receipt poll changes it to `delivered` or `failed`. A worker restart
resumes queued/retrying records and pending receipt deadlines from PostgreSQL.
`notification.requested` is not emitted; notification jobs are created idempotently when
`result.published` is consumed.

Consumers:
1. Begin transaction.
2. Insert `eventId` into the inbox table; conflict means already handled.
3. Apply state and outbox records.
4. Commit.
5. RabbitMQ ack.

## Retries

- Transient errors: retry after 1, 5, 15 and 60 seconds.
- Maximum 5 delivery attempts.
- Payload errors: validate before side effects and move to DLQ.
- External vendor or object-storage outage: consumer remains alive and uses delayed retry,
  not an infinite immediate loop.
- A poisoned message remains in its DLQ for operator inspection and replay.

## Worker crash

RabbitMQ ack is sent after the DB commit. If a process dies first:
- RabbitMQ redelivers.
- The inbox/outbox deduplicates or completes.
- A card or mark has a unique logical key.
- A run's database status and counters determine remaining work.

## Duplicate/late/out-of-order events

- Duplicates use `eventId` plus aggregate/idempotency key.
- Late events carry `occurredAt`; state machines reject a transition that is older than a
  terminal state.
- Answer-key events include the key version and revision number.
- The first terminal version wins for a payment.
- Allocation reruns use stable run IDs and input fingerprints.

## Interrupted uploads

The hub sends upload initiation and parts with `(batchId, objectId, partNumber, checksum)`.
The API:
- returns existing progress for a repeated initiation;
- accepts only the next or already-seen part;
- stores MinIO multipart state and database progress;
- completes the batch only if every expected sheet is present and checksum-valid;
- uses `(batchId, scanIndex, sha256)` uniqueness.

## Version compatibility

Consumers validate:
- required envelope fields;
- known `eventType`;
- `schemaVersion`.

The minimum stores unknown optional fields in a JSON metadata field rather than failing on
additive newer fields. Removed fields are reported to the DLQ with a clear error. Event
schema changes should be additive for old/new services to run together.
