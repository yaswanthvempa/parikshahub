# Database Design

## Ownership

No service reads another service's database. Data copied for a service's purpose is a
projection, not a read of source data.

| Database | Main entities |
|---|---|
| `application_db` | Candidate, Application, DistrictPreference, FeeWaiver, Payment, Outbox, Inbox |
| `allocation_db` | Exam, Shift, District, Centre, CentreCapacity, SeatAllocation, AdmitCard, AdmitCardRun, Outbox, Inbox |
| `scanning_db` | Batch, Sheet, SheetObject, AnswerKeyVersion, AnswerOption, RawMark, NormalisationVersion, Outbox, Inbox |
| `result_db` | RawScoringResult projection, NormalizationVersion, ResultRevision, ResultRevisionShift, ResultRevisionCandidate, NormalizedResult, notification records/attempts, outbox, inbox |

## `application_db`

```mermaid
erDiagram
    CANDIDATE ||--o{ APPLICATION : submits
    APPLICATION ||--o{ DISTRICT_PREFERENCE : ranks
    APPLICATION ||--o| FEE_WAIVER : may-have
    APPLICATION ||--o{ PAYMENT : reconciles

    CANDIDATE {
      uuid id PK
      string external_ref UK
      string name
      date date_of_birth
      string photo_object_key
      string accessibility_needs
    }
    APPLICATION {
      uuid id PK
      uuid candidate_id FK
      string status
      datetime submitted_at
      decimal fee_amount
    }
    DISTRICT_PREFERENCE {
      uuid id PK
      uuid application_id FK
      int rank
      uuid district_id
    }
    FEE_WAIVER {
      uuid id PK
      uuid application_id FK
      string reason
      boolean approved
    }
    PAYMENT {
      uuid id PK
      uuid application_id FK
      string gateway_ref UK
      string state
      decimal amount
      datetime paid_at
    }
```

Payment invariants:
- `APPLICATION` has at most one successful fee payment; waivers avoid a payment row.
- `PAYMENT.gateway_ref` is unique.
- A terminal success state is inserted/updated only once.
- Callback and status reconciliation update state under a database transaction.

## `allocation_db`

```mermaid
erDiagram
    EXAM ||--o{ SHIFT : has
    DISTRICT ||--o{ CENTRE : contains
    CENTRE ||--o{ CENTRE_CAPACITY : seats-in
    SHIFT ||--o{ CENTRE_CAPACITY : assigned-to
    SHIFT ||--o{ SEAT_ALLOCATION : includes
    CANDIDATE_PROJECTION ||--o{ SEAT_ALLOCATION : holds
    SEAT_ALLOCATION ||--o{ ADMIT_CARD : produces
    ADMIT_CARD_RUN ||--o{ ADMIT_CARD : contains

    EXAM {
      uuid id PK
      string name
      string status
    }
    SHIFT {
      uuid id PK
      uuid exam_id FK
      string shift_code UK
    }
    CENTRE {
      uuid id PK
      uuid district_id
      string code UK
      boolean ground_floor_available
      boolean scribe_available
    }
    CENTRE_CAPACITY {
      uuid id PK
      uuid centre_id FK
      uuid shift_id FK
      int seat_count
      int allocated_count
    }
    CANDIDATE_PROJECTION {
      uuid candidate_id PK
      string status
      string accessibility_needs
      datetime application_time
      json preferences
    }
    SEAT_ALLOCATION {
      uuid id PK
      uuid candidate_id FK
      uuid centre_id FK
      uuid shift_id FK
      string allocation_run_id
      boolean is_current
      datetime allocated_at
      datetime replaced_at
    }
    ADMIT_CARD_RUN {
      uuid id PK
      string type
      string status
      string input_fingerprint
    }
    ADMIT_CARD {
      uuid id PK
      uuid run_id FK
      uuid candidate_id FK
      int version
      string status
      string object_key
    }
```

Every allocation attempt creates a historical `SEAT_ALLOCATION` row. Replacing an allocation
marks the old row `is_current=false` and sets `replaced_at`; it is not deleted. This preserves
the complete allocation history. PostgreSQL enforces at most one current allocation with:

```sql
CREATE UNIQUE INDEX seat_allocation_one_current_per_candidate
  ON seat_allocation (candidate_id)
  WHERE is_current = true;
```

The database should also use a unique constraint on
`(allocation_run_id, candidate_id)` for the rerun identity. Thus one candidate can have rows
from several runs, but only one row may be current and only one row may belong to a given
candidate/run pair.

Invariant 2 is enforced atomically in the allocation transaction. For each candidate:

1. Load the target `CENTRE_CAPACITY` row.
2. Run `SELECT ... FROM centre_capacity WHERE id = $1 FOR UPDATE`.
3. Check `allocated_count < seat_count`.
4. Insert or update the candidate's allocation, mark old current rows false and insert the
   new current row.
5. Increment `allocated_count` by 1 in the same PostgreSQL transaction.
6. Commit both the allocation and capacity reserve together.

Holding the `CENTRE_CAPACITY` row lock serializes every allocation attempting to reserve that
centre/shift. Two concurrent allocations cannot both pass the remaining-seat check. A
repeated allocation run uses the same immutable run ID and candidate/run uniqueness to
produce no additional capacity increment or allocation row. If a transaction fails or rolls
back, the lock and capacity increment are both released or rolled back.

For 900,000 applicants, the minimum implementation uses deterministic batches and long-lived
PostgreSQL transactions only for one batch; it does not lock the whole allocation table.
After each batch, rows are committed. Starting concurrent allocation workers is expected to
be prevented by a run-level lock or, at minimum, two runs with the same run ID reuse the
committed result before reserving capacity.

The database also enforces one card version per run/candidate.

Determinism key: `(district preference rank, application_time, candidate_id)`; candidate ID
breaks a tie. This key must be stable and stored with the allocation run.

## `scanning_db`

The minimum Scanning & Scoring implementation owns:

| Table | Purpose and important constraints |
|---|---|
| `answer_keys` | One row per exam, shift, key version and question. `accepted_answers` is a JSON array, so a question may have multiple accepted choices. Question numbers are limited to 1-150. |
| `scanned_sheets` | Candidate/allocation projection, image object key and checksum, structured answers, selected shift-key version, status and trace ID. Candidate/allocation is unique. |
| `scoring_results` | Raw counts and raw marks for a sheet/key version. A foreign key references the local sheet, and `(scanned_sheet_id, answer_key_version)` is unique. |
| `outbox_events` | Transactional events waiting for confirmed RabbitMQ publication. |
| `inbox_events` | Consumed event IDs used to make worker processing idempotent. |

Candidate, allocation, exam and shift IDs are UUID projections, not cross-database foreign
keys. The upload API validates the current allocation through the allocation service's HTTP
API. Images live in S3-compatible storage; the database stores object keys and SHA-256
checksums. Structured answer data is stored with the sheet for this simulation.

Raw marks remain separate from normalized result data. After scoring, the scanning service
publishes `sheet.score-completed` through its transactional outbox.

## `result_db`

| Table | Purpose and important constraints |
|---|---|
| `raw_scoring_results` | Result-service projection of completed scoring events. Stores score counts, raw marks, sheet/candidate/exam/shift IDs, answer-key version and trace ID. `(sheet_id, answer_key_version)` and source `event_id` are unique. These IDs are projections, not cross-database foreign keys. |
| `normalization_versions` | Versioned formula contract per exam. The current version fixes population standard deviation and the zero-shift-standard-deviation rule to use the overall mean. |
| `result_revisions` | Append-only numbered publication attempt with reason, schedule, status and overall statistics. `(exam_id, revision_number)` is unique; published revisions cannot be published again or silently overwritten. |
| `result_revision_shifts` | Each revision's final answer-key version and expected candidate count for each shift; stores the calculated shift mean and standard deviation. |
| `result_revision_candidates` | Controller-provided candidate/sheet manifest, date-of-birth snapshot and notification phone snapshot. A candidate and sheet occur at most once in a revision. The raw-result link remains null until the matching final-key event arrives. Phone numbers are not returned by result or notification lookup APIs. |
| `normalized_results` | Per-candidate normalized marks and merit rank, with references to raw result, answer-key version via the revision shift, normalization version and revision. Unique constraints prevent duplicate candidate/rank results within a revision. |
| `notification_records` | One row per candidate, published revision and channel. A unique constraint prevents channel duplicates; delivery state and receipt deadlines survive worker restarts. |
| `notification_attempts` | Provider, attempt number, outcome, timestamps and failure detail for audit/retry state. |
| `outbox_events` | Transactional `result.published` events; confirmed publisher retries rows until marked sent. |
| `inbox_events` | Consumed score and published-result event IDs used to make RabbitMQ processing idempotent. |

Result-service ownership is isolated: it consumes score facts from RabbitMQ and never queries
`scanning_db`, `allocation_db`, or `application_db`. Since the minimum platform has no
candidate-projection event carrying date of birth, the result controller supplies the
expected candidate/sheet manifest, date-of-birth snapshots and notification phone numbers
when opening a revision. This manifest is the authoritative set of required sheets for the
publication gate; integrating a versioned candidate/contact projection feed is a remaining
limitation. Phone numbers are stored only as an internal result-service projection and are
excluded from public result and notification response shapes.

The worker stores raw results independently from normalized results. Publication runs in one
database transaction and is rejected unless every candidate in the manifest has a completed
score for the revision's exact shift and final answer-key version. A scheduled revision is
also rejected before its publication time. Once published, the revision and its result rows
are preserved; corrections require a new revision number and non-empty reason.

Publishing a revision adds `result.published` to the outbox in the same transaction. The
notification worker consumes the event through an inbox, creates a primary SMS record once,
persists attempts and delayed receipt deadlines, and queues WhatsApp fallback on SMS failure.
No SMS/WhatsApp vendor is contacted.

For each exam, the implementation computes population mean and standard deviation across
the submitted candidate set. For each shift it calculates the shift distribution, then
applies:

`((raw marks - shift mean) / shift standard deviation) * overall standard deviation + overall mean`

Marks are rounded to two decimal places. If a shift's standard deviation is zero, every
candidate in that shift receives the overall mean as normalized marks. Merit order is
normalized marks descending, wrong answers ascending, date of birth ascending, then candidate
UUID ascending for a deterministic final tie-break.
