# Scanning & Scoring Service

## Ownership and behavior

The service owns `scanning_db`; it does not query the application or allocation database.
It validates an applicant's current allocation through the allocation-admit HTTP API.
Images are stored in the configured S3-compatible MinIO/Silo bucket. The uploaded request
also includes structured answers; no OCR or image recognition is implemented.

Answer keys are versioned separately for each exam and shift and contain exactly 150
questions. Correct answers score `+1`, wrong answers `-0.25`, blank answers `0`, and dropped
questions `+1` for every candidate. Any accepted answer is treated as correct. Raw marks are
stored independently; normalization is not implemented.

The service records an upload and its `sheet.score-requested` outbox event in one database
transaction. The scoring worker deduplicates messages using its inbox and the unique
sheet/key-version scoring constraint, then acknowledges only after the result transaction
commits.

## API

All routes are under the service base URL (default port `3001`).

| Method and path | Purpose |
|---|---|
| `POST /api/scans/sheets` | Multipart upload with `candidateId`, `allocationId`, `answers` (JSON text), and `image` (JPEG, PNG or WebP). Returns `201` for a new sheet and `200` for an identical upload. |
| `GET /api/scans/sheets/{sheetId}/status` | Retrieve upload/processing status. |
| `GET /api/scans/results/{candidateId}` | Retrieve raw scoring results for a candidate. |
| `POST /api/answer-keys` | Create one immutable answer-key version with 150 question entries. |
| `GET /api/answer-keys/{examId}/{shiftId}/{version}` | Retrieve a specific complete key version. |

See [openapi.yaml](./openapi.yaml) for request and response shapes. Upload errors include
`400` for invalid input, `409` when the candidate/allocation already has a different sheet,
`413` when the image exceeds 10 MiB, and `503`/`502` when allocation validation is
unavailable or invalid. Duplicate answer-key versions return `409`.

This assessment/demo API does not include user authentication or authorization. Do not
expose it publicly with real applicant data.

## Run and test

From the project root, copy `.env.example` to `.env` and set local infrastructure credentials.
The Compose stack applies the additive scanning migration before starting the API and worker:

```powershell
docker compose up --build -d scanning-scoring scoring-worker
```

To run type-checks and integration tests on the host, start PostgreSQL, RabbitMQ and MinIO
first, then run:

```powershell
Set-Location services\scanning-scoring
npm ci
npm run db:migrate
npm run typecheck
npm test
```

The integration suite uses the configured database and live RabbitMQ/MinIO services. It
rewrites Compose-only hostnames to local mapped ports and uses a local allocation API stub.
Set `ALLOCATION_SERVICE_URL` appropriately when running the API outside the Compose network.
The separately restartable worker command is `npm run worker`; Compose runs it as
`scoring-worker`.

## Queues and event

The API publishes `sheet.score-requested` through the database outbox to the durable
`sheet.score` queue. Four delayed retry queues use 1, 5, 15 and 60 second delays. Permanent
or exhausted deliveries are sent to `sheet.score.dlq`. The envelope and payload are described
in [events.md](./events.md).

## Known limitations

- Uploads are single-sheet multipart requests, not resumable multi-part batch uploads.
- Answers are supplied as structured data; the uploaded image is not interpreted.
- Allocation validation is an HTTP call, and the repository's Compose stack does not include
  the allocation service. Configure its URL and run that service separately.
- No score normalization, re-scoring workflow, score-completed event, manual review, or
  production authentication is included.
