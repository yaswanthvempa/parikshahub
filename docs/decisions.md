# Design Decisions

## ADR-1: Four small services

**Decision:** Use one application/fee service, one allocation/admit service, one
scanning/scoring service and one result/notification service.

**Why:** This gives at least three independent deployable services and clear database
ownership. It is still understandable for one fresher.

**Rejected:** One Express monolith and dozens of separate microservices.

## ADR-2: PostgreSQL per service

**Decision:** Each service owns a separate PostgreSQL database. Docker Compose starts one
PostgreSQL server containing separate logical databases.

**Why:** Database ownership is clear without the cost of separate servers for local development.
Production separation can be added later.

**Trade-off:** A separate server is safer at scale; Compose is sufficient for the assessment.

## ADR-3: RabbitMQ

**Decision:** Use RabbitMQ as the broker.

**Why:** Durable queues, ack/retry/DLQ, and competing consumers directly match the
minimum. Kafka would add complexity without a minimum need.

**Trade-off:** RabbitMQ ordering is per queue; code must handle duplicates and reordering.

## ADR-4: Outbox and inbox

**Decision:** Use PostgreSQL outbox for service publications and inbox for consumed events.

**Why:** Prevents a common crash inconsistency where database state and events disagree.

**Simple rule:** Commit state and outbox in one transaction; consumers deduplicate in one
inbox transaction.

## ADR-5: Two mandatory worker kinds

**Decision:** Run long work in restartable, separately deployable workers. ScoringWorker and
the result/notification workers are implemented as Compose services.

**Why:** Scoring, result projection and notification retries need durable, independently
restartable processing.

**Not implemented:** AdmitCardWorker, PDF generation, and priority card queues remain a
planned extension; there is no evidence of worker-kill recovery for admit cards.

## ADR-6: Priority queue for card reissues

**Decision:** Normal card generation uses `admit-card.bulk`; urgent reissue uses
`admit-card.priority`.

**Why:** Priority separation demonstrates urgent work not waiting behind bulk work.

**Trade-off:** RabbitMQ priority queues need bounded max priority and may require worker
configuration. For minimum, separate queues is enough.

## ADR-7: Stable input and deterministic allocation

**Decision:** Allocation sort uses district preference rank, application time and candidate ID.
It stores the run input fingerprint and rerun seed.

**Why:** It gives a reproducible result and a stable tie breaker.

**Rule:** Each run operates on immutable projections. A rerun uses the same data and must
return the same mapping.

## ADR-8: Card and sheet deduplication

**Decision:** Logical uniqueness is defined in PostgreSQL:
- `(runId, candidateId, cardVersion)` for cards;
- `(batchId, scanIndex, sha256)` for sheet objects;
- `(sheetId, keyVersionId, normalisationVersionId)` for scoring.

**Why:** Retries and reuploads become safe because object bytes are not used as the only
identity.

## ADR-9: Answer key and normalisation are data

**Decision:** Store key versions and normalisation parameters in PostgreSQL with a new
version on any change.

**Why:** Reproducibility and explanations require code-independent historical values.

**Trade-off:** Scoring worker logic still needs a new deployment if scoring rules themselves
change; no such rule change is needed in the minimum.

## ADR-10: Append-only publication revisions

**Decision:** Every publication creates a new revision number. Published result rows are never
silently edited.

**Why:** Candidate explanations and old revisions remain reproducible.

**Minimum:** Scenario 10 demonstrates a revision. Correction-to-republished data is deferred
to a strong/outstanding extension.

## ADR-11: Redis is disposable

**Decision:** Redis is included in Compose as available infrastructure but is currently unused.

**Why:** Cache loss must not lose applications, money, seats or marks.

**Rule:** PostgreSQL remains the source of truth. No current service relies on Redis for
correctness or availability.

## ADR-12: Simulators

**Decision:** The payment callback API and sheet upload retry path are local simulations;
no external gateway or OCR/scanner provider is contacted.

**Why:** The assessment forbids real external providers and requires repeatable failures.

**Deferred:** Real SMS, WhatsApp, payment gateway and department endpoints are not implemented.

## ADR-13: Trace IDs

**Decision:** Scanning/result HTTP APIs and worker events carry or generate `traceId`; other
HTTP services do not yet apply this convention consistently.

**Why:** The minimum needs enough traceability to debug cross-service failures.

**Minimum format:** A UUID supplied in `X-Trace-ID`, or generated at API entry where tracing
middleware is implemented.

## Known conflicts resolved

- **Fast throughput vs. strict correctness:** correctness wins. A card/scoring run may be
  slower, but state and deduplication remain strict.
- **Simple UI vs. complete platform:** a plain React UI is enough. Architecture and invariants
  matter more.
- **Small team vs. separate services:** four services are independent but share one Compose
  runtime and one PostgreSQL server locally.
- **Immediacy vs. reliability:** the announced publication minute is checked by injected time;
  cache freshness is secondary to database state.
- **Human unreadable sheets vs. final publication:** minimum marks unreadable sheets as
  blocking; the 3,000-sheet manual review scenario is deferred.
