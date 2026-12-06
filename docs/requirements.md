# Minimum-Level Requirements

## Source of truth

This document derives the minimum submission requirements from the take-home assessment.
It intentionally limits the build to scenarios 1, 2, 4, 7 and 10. The other scenarios are
recorded as deferred extensions, not minimum work.

## Scope decision

**Build now:**
- One exam application and fee flow.
- Deterministic allocation for a scale-down dataset.
- Background admit-card generation and resumable, deduplicated card runs.
- Resumable sheet-batch upload and scoring.
- Answer-key changes, re-scoring and re-normalisation.
- Basic candidate, controller and operator interfaces.
- Docker Compose startup, a scenario runner, focused tests and a small load check.
- A minimal public deployment URL is required in the final submission. It must run the
  same demo platform, but does not require Kubernetes or a Strong-level feature set.

**Do not build for minimum:** real WhatsApp/SMS delivery or external payment integration,
real QR signing service, 40 department integrations, or all 18 scenarios. Local notification
simulators may be used for repeatable testing.

## Functional requirements

### 1. Applications and fees
- A candidate can submit application data and select 3 district preferences.
- An eligible candidate can receive the full fee waiver.
- A non-waived candidate pays exactly ₹500.
- The payment service accepts gateway callbacks and status queries.
- Result publication can enqueue deduplicated local SMS/WhatsApp notification simulations.
- The callback can arrive twice or late and must not create duplicate charges or a duplicate
  paid state.

### 2. Deterministic allocation
- Allocate by district preference, then application time.
- The total allocated to a centre and shift cannot exceed its seats.
- Accessibility requirements must be represented and must be met in the minimum dataset.
- Allocation for the same immutable input must produce the same candidate-to-seat result.
- A rerun must not create duplicate seats or allocations.

### 3. Admit cards
- A run can generate one PDF per candidate containing photo, centre, shift and QR value.
- Generation runs asynchronously.
- The run is resumable after worker restart or kill.
- A card is generated exactly once for the same logical run/candidate, even when work is
  retried.
- Urgent reissue work may use a separate priority queue.
- Candidate status can show pending, ready or failed.

### 4. Upload and ingest
- A hub can upload a sheet batch in chunks or resumable parts.
- An interrupted upload can resume.
- Re-uploading the same batch or sheet can be detected and ignored safely.
- Images are stored in MinIO, not in PostgreSQL.
- Scoring input is created only from a complete and valid batch.

### 5. Scoring and answer keys
- Questions are scored as +1 correct, -0.25 wrong and 0 blank.
- A dropped question gives every candidate +1.
- A question with multiple correct answers accepts any of them.
- Answer keys and normalisation rules are stored as versioned data.
- A revised key run re-scores affected sheets.
- Final marks are traceable to sheet image, key version and normalisation version.

### 6. Revision and publication
- An updated result is represented as a numbered revision with a reason.
- A minimum scenario must demonstrate 3 changed answers and 1 dropped question.
- Normalisation is recomputed using the normalisation formula:
  `(raw - shift mean) / shift standard deviation * overall standard deviation + overall mean`,
  rounded to 2 decimal places.
- Merit is ordered by normalised marks, then fewer wrong answers, then earlier date of birth.
- A published revision can be queried and remains reproducible.

### 7. Traceability and interfaces
- Every request, job, event and scenario action carries a correlation/trace ID.
- Public APIs are documented at implementation time in `docs/openapi.yaml`.
- Events are documented in `docs/events.md`.
- Seed/demo roles include candidate, controller and operator.

## Mandatory scenarios

| Scenario | Minimum proof |
|---|---|
| 1 — duplicate/late payment callback | Same successful callback twice and callback/status disagreement; one charge, one paid state |
| 2 — 9-lakh-scale allocation | Scaled or representative run with all invariants, deterministic rerun and no overflow |
| 4 — admit-card worker killed | Kill a worker halfway, rerun, and prove no missing or duplicate card generation |
| 7 — interrupted/deduplicated upload | Resume partial batch; upload the same batch twice; same logical sheets remain once |
| 10 — revised key | Change 3 answers and drop 1 question; re-score and recompute; expose change reason |

## Non-functional requirements

- **Fresh clone:** Docker Compose starts the platform with one command.
- **Minimum scale:** Tests must demonstrate 9-lakh-sized allocation and admit-card workload
  concepts using a documented scale-down factor.
- **Resilience:** Workers can be scaled, stopped, killed and restarted independently.
- **Back-pressure:** RabbitMQ queues hold pending work rather than dropping or flooding it.
- **Restart safety:** State changes and emitted events use outbox/inbox patterns.
- **Idempotency:** Duplicates, retries and late events are safe.
- **Observability:** Structured logs include correlation ID and job/event IDs.
- **Security:** No public access to another candidate's personal data or private file.
- **Cache:** Redis may cache read-model responses but cannot be the source of truth.
- **Object storage:** PDFs and answer-sheet images are stored in MinIO with database metadata.
- **Repeatability:** Scenario runner accepts a seed and resets demo data before a run.
- **Testability:** Internal time is injectable for publication and late-failure deadlines.
- **Public deployment:** The submitted platform must have a publicly reachable URL with
  demo data and a login for each role. Deployment must remain minimal and may use a
  small hosted container or equivalent; the local Docker Compose version remains the
  source of repeatable setup.

## 10 system invariants

1. No applicant is charged the exam fee more than once; an upheld objection is refunded exactly once.
2. No centre and shift is ever allocated more candidates than it has seats.
3. Each candidate holds exactly one seat; rerunning allocation on the same data gives exactly the same result.
4. No answer sheet is lost or scored twice, no matter how many times it is uploaded.
5. Every mark traces to its sheet image, answer-key version and normalisation version.
6. A result is published only after every sheet is scored against the final key; nobody sees results before the announced minute.
7. A published result never changes silently; corrections are numbered revisions with visible reasons.
8. Replaced or withdrawn admit cards/selections are invalid everywhere, including QR checks.
9. Every candidate is notified of their result through at least one channel; no duplicate on the same channel.
10. Nobody can see another candidate's personal details, photo or answer sheet.

Minimum implementation of invariant 9 is a local notification record for at least one
channel/simulator. Real SMS/WhatsApp behaviour is deferred.

## Assumptions

- “9 lakh” means 900,000.
- Allocation test data can be generated in a seed set and scale through randomised batches.
- Exactly one logical exam, three shifts and 450 centres are represented; the UI does not need
  to visualise every row.
- A “counted fee” means one paid application state; a gateway event may mention a different
  amount, but this must be reconciled.
- Admitted means the application is paid/waived and the allocation run has a seat.
- The minimum QR check verifies card issuance/version against the database and is not a cryptographic
  public verification standard.
- Unreadable sheets block only when they are required for a final all-sheets-scored invariant;
  scenario 10 can mark unreviewed sheets as not final rather than score by guesswork.

## Unresolved questions

1. Which team owns the 100/second and 2% drop notification implementation in later phases?
2. What exact rules decide whether a manually reviewed unreadable sheet replaces machine
   scoring, and should its reviewer be separately recorded?
3. If the gateway reports success and the status query reports failure, which source wins?
   The minimum decision is to remain pending until an authoritative confirmation is reconciled.
4. Is “earlier date of birth” older or younger? The facts say earlier; the minimum uses the
   chronologically earlier date.
5. Should exact PDF bytes be identical across worker retries? The minimum requires same logical
   card and stable card version, not byte-for-byte reproducibility.
