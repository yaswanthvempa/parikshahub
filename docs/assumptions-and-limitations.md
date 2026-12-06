# Assumptions and limitations

## Current assumptions

- This is a local assessment demo, not a production system.
- Service-owned PostgreSQL databases are the source of truth; IDs copied across service
  boundaries are projections, not cross-database foreign keys.
- Application applicant IDs are integers. Allocation/scanning/result candidate IDs are UUIDs.
  There is not yet a projection mapping these identity domains.
- Result revision creation receives an operator-provided candidate/sheet manifest, date of
  birth and mobile number. It does not query another service database.
- A payment callback endpoint simulates gateway success and does not validate signatures or
  call a payment provider.
- Scoring uses structured answers associated with the uploaded image. Image recognition/OCR
  is not implemented.
- Notification delivery and receipts use local simulators; no external SMS/WhatsApp provider
  is contacted.
- The zero-shift-standard-deviation normalization rule is to use the overall mean.
- Health endpoints are operational checks, not authentication or authorization controls.

## Not yet complete

- No application/payment event or outbox currently provisions eligible candidate projections
  in `allocation_db`; the services cannot yet be used as one automated end-to-end workflow.
- Application-fee and allocation-admit services are not included in Compose.
- There is no AdmitCardWorker, asynchronous PDF rendering, priority card queue or durable card
  job recovery workflow.
- `apps/web` is a local API console, not the requested role-based 16-screen portal. There is
  no login or server-enforced candidate/controller/operator access control.
- `npm run scenario -- <1|2|4|7|10>` runs related component integration suites, but is not a
  full end-to-end scenario runner. Tests do not prove the full 9-lakh scale, worker-kill
  scenario, or full key-revision rescore workflow.
- No production deployment URL, external identity provider, gateway integration, OCR service
  or production notification provider is configured.
- The notification worker rate limiter is process-local and appropriate only for the current
  single-worker local simulator.
- Candidate/result/notification lookup APIs do not perform authentication. Do not expose the
  demo stack to untrusted networks or use live personal information.

## Data safety

Database migration work is additive. Integration tests use unique fixtures and remove only
their own test rows. Existing database volumes and unrelated rows must be preserved.
