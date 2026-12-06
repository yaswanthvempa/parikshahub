# Local load-check report

## Harness

`scripts/load-check.mjs` measures latency and throughput for HTTP GET requests to a loopback
`/health` endpoint. Defaults: 100 requests, concurrency 10, 5-second request timeout.
Maximums: 5,000 requests and concurrency 25. The default escalation threshold is any failed
request or p95 above 1,000ms.

Example:

```powershell
npm.cmd run load:check -- --url=http://localhost:3002/health --requests=100 --concurrency=10
```

The harness rejects non-loopback targets and any path other than `/health`. This is a
bounded local readiness check, not a throughput or capacity benchmark.

## Measurements

Recorded locally on 2026-12-06 at 13:59 +05:30 against the Compose Result & Normalization
API (`http://localhost:3002/health`):

| Requests | Concurrency | Failures | p50 | p95 | Maximum | Throughput |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 10 | 0 | 19.1ms | 254.9ms | 321.5ms | 189.2 requests/second |

Command:

```powershell
npm.cmd run load:check -- --url=http://localhost:3002/health --requests=100 --concurrency=10
```

This single local sample met the configured 1,000ms p95 / zero-failure threshold. It is not
a throughput or capacity benchmark; do not infer platform capacity from it or from test
durations.

## Escalation guidance

Investigate any failed health response or p95 over 1,000ms in this modest local check. This
is a troubleshooting threshold, not a service-level objective or production capacity claim.
