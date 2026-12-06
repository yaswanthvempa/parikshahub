import assert from "node:assert/strict";
import test from "node:test";
import type { Message } from "amqplib";
import { randomUUID } from "node:crypto";
import { PermanentResultEventError } from "../src/errors";
import type { ScoreCompletedEvent } from "../src/events";
import {
  handleScoreCompletedDelivery,
  type ResultWorkerDependencies,
} from "../src/worker/score-completed.worker";

function makeEvent(): ScoreCompletedEvent {
  return {
    eventId: randomUUID(),
    eventType: "sheet.score-completed",
    schemaVersion: 1,
    traceId: randomUUID(),
    aggregateId: randomUUID(),
    occurredAt: new Date().toISOString(),
    payload: {
      sheetId: "",
      candidateId: randomUUID(),
      examId: randomUUID(),
      shiftId: randomUUID(),
      answerKeyVersion: 1,
      correctCount: 150,
      wrongCount: 0,
      blankCount: 0,
      droppedCount: 0,
      rawMarks: 150,
    },
  };
}

function makeDelivery(event: ScoreCompletedEvent, headers: Record<string, unknown> = {}) {
  event.payload.sheetId = event.aggregateId;
  const message = {
    content: Buffer.from(JSON.stringify(event)),
    properties: { headers },
  } as Message;
  const published: Array<{ queue: string; headers: Record<string, unknown> }> = [];
  let acknowledged = false;
  return {
    message,
    published,
    wasAcknowledged: () => acknowledged,
    channel: {
      ack: () => {
        acknowledged = true;
      },
      publish: async (
        queue: string,
        _content: Buffer,
        publishHeaders: Record<string, unknown>,
      ) => {
        published.push({ queue, headers: publishHeaders });
      },
    },
  };
}

test("retries a transient failure and preserves trace context", async () => {
  const event = makeEvent();
  const delivery = makeDelivery(event, { "x-result-attempt": 0 });
  const dependencies: ResultWorkerDependencies = {
    process: async () => {
      throw new Error("temporary database outage");
    },
  };

  await handleScoreCompletedDelivery(delivery.channel, delivery.message, dependencies);
  assert.equal(delivery.wasAcknowledged(), true);
  assert.equal(delivery.published[0]?.queue, "sheet.score-completed.retry.1000ms");
  assert.equal(delivery.published[0]?.headers.traceId, event.traceId);
  assert.equal(delivery.published[0]?.headers["x-result-attempt"], 1);
});

test("routes permanent failures to the dead-letter queue", async () => {
  const event = makeEvent();
  const delivery = makeDelivery(event);
  const dependencies: ResultWorkerDependencies = {
    process: async () => {
      throw new PermanentResultEventError("invalid score event");
    },
  };

  await handleScoreCompletedDelivery(delivery.channel, delivery.message, dependencies);
  assert.equal(delivery.wasAcknowledged(), true);
  assert.equal(delivery.published[0]?.queue, "sheet.score-completed.dlq");
  assert.equal(delivery.published[0]?.headers.traceId, event.traceId);
});

test("dead-letters a transient failure after the retry schedule is exhausted", async () => {
  const event = makeEvent();
  const delivery = makeDelivery(event, { "x-result-attempt": 4 });
  const dependencies: ResultWorkerDependencies = {
    process: async () => {
      throw new Error("database remains unavailable");
    },
  };

  await handleScoreCompletedDelivery(delivery.channel, delivery.message, dependencies);
  assert.equal(delivery.wasAcknowledged(), true);
  assert.equal(delivery.published[0]?.queue, "sheet.score-completed.dlq");
  assert.equal(delivery.published[0]?.headers.traceId, event.traceId);
});
