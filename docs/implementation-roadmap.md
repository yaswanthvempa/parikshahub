# Implementation Roadmap

The goal is a passing minimum, not a feature-complete examination platform. Keep each
step working and tested before adding the next.

## Phase A: repository and minimum infrastructure

Create:
- Docker Compose for PostgreSQL, Redis, RabbitMQ and MinIO.
- Separate database names and Drizzle migrations.
- React/Vite shell.
- Express/TypeScript service skeletons.
- RabbitMQ connection helper and shared event envelope.
- Seed script and demo users.
- One scenario runner entry point.

Proof: fresh clone starts all services and demo data with one command.

## Phase B: application and payment invariant

Implement:
- candidate/application APIs;
- fee waiver flag;
- ₹500 payment record;
- payment and status reconciliation;
- payment gateway simulator with timeout/duplicate/late switches;
- scenario 1 test and runner command.

Proof: one application remains paid exactly once after a timeout and duplicate callback.

## Phase C: allocation and admit cards

Implement:
- data for districts, centres, shifts and capacities;
- deterministic allocation transaction;
- seat-capacity invariant;
- allocation API and run status;
- bulk card jobs;
- priority card queue;
- worker checkpoint and PDF/MinIO state;
- kill/restart scenario 4 test;
- scenario 2 test with a representative 9-lakh-sized run.

Proof: repeated allocation produces a byte-equivalent ID mapping and no capacity overflow.

## Phase D: upload and scoring

Implement:
- resumable multipart-style batch API;
- MinIO object metadata and SHA-256;
- upload deduplication;
- basic sheet record and state machine;
- answer-key entities;
- scoring worker;
- scenario 7 test;
- scenario 10 test.

Proof: resume same batch, duplicate batch returns existing result, worker rescores against
new key and normalisation.

## Phase E: revision/read API and UI

Implement:
- revision number and reason;
- candidate mark explanation;
- controller “publish revision” action;
- candidate read API;
- QR card/status check;
- Redis cache for result/card status;
- minimal React pages.

Proof: scenario 10 changes data and exposes it through the API/UI.

## Phase F: tests and operability

Add:
- invariant tests for 1, 2, 3, 4, 5, 6 and 10 where relevant;
- randomised sequence test for one invariant;
- scenario runner commands for scenarios 1, 2, 4, 7 and 10;
- a scaled-down load script;
- log IDs and health endpoints;
- one-command test suite.

Complete one minimal public deployment of the same demo platform as the final minimum
deliverable. It should use a small hosted container setup or an equivalent simple public
deployment; do not introduce Kubernetes or Strong-level traffic handling.

At this point, stop. Do not add scenarios 3, 5, 9, 11 or higher without the minimum proving
stable.

## Minimum verification matrix

| Scenario | Automated test | Runner command | Minimum evidence |
|---|---|---|---|
| 1 | duplicate callback, late callback, status reconciliation | `scenario 1 --seed N` | exactly one paid fee |
| 2 | overflow, accessibility, determinism | `scenario 2 --seed N` | same mapping and zero overflow |
| 4 | worker kill and restart | `scenario 4 --seed N` | no gaps/duplicates |
| 7 | interrupt and duplicate hub upload | `scenario 7 --seed N` | one logical sheet object/batch |
| 10 | key 3-answer/drop 1 and rerun | `scenario 10 --seed N` | revised marks and explanation |

Exact CLI names are implementation choices. The README must document the final commands.

## Deferred strong/outstanding priorities

If a minimum passes early, add in this order:
1. centre cancellation/invalid cards (3/5/8)
2. objection refunds (9)
3. scoring crash/resilient result read model (11/12)
4. notification delivery and drop detection (13)
5. corrected revision and department delivery (14)
6. attendance/out-of-order and corrupt sheets (15/16)
7. event compatibility/rebuild merit (17/18)

## Realistic 48-hour implementation order

This is a priority plan, not a promise of equal time in every slot:

| Window | Output |
|---|---|
| 2-4 hours | Compose, databases, skeleton services, migrations |
| 4-8 hours | payment simulator, payment API, scenario 1 |
| 8-14 hours | seed data, deterministic allocation, scenario 2 |
| 14-20 hours | card worker, MinIO, priority queue, scenario 4 |
| 20-26 hours | resumable upload and sheet deduplication, scenario 7 |
| 26-32 hours | key versions, scoring, normalisation, revision, scenario 10 |
| 32-38 hours | read APIs, UI, trace and health details |
| 38-44 hours | runner, test suite, load test |
| 44-48 hours | README, fixes, rehearsal and one minimal public deployment if minimum checks pass |

Do not spend time on visual polish, Kubernetes or real external providers in the minimum.
