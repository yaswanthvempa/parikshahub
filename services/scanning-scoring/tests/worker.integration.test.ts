import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Message } from "amqplib";
import { PermanentScoringError } from "../src/errors";
import type { SheetScoreRequestedEvent } from "../src/events";
import {
  RETRY_DELAYS_MS,
  SCORE_DLQ,
  SCORE_QUEUE,
} from "../src/messaging/rabbit";
import {
  handleScoringDelivery,
  type WorkerDependencies,
} from "../src/worker/scoring-worker";

function createEvent(): SheetScoreRequestedEvent {
  const sheetId = randomUUID();
  return {
    eventId: randomUUID(),
    eventType: "sheet.score-requested",
    schemaVersion: 1,
    traceId: randomUUID(),
    aggregateId: sheetId,
    occurredAt: new Date().toISOString(),
    payload: {
      sheetId,
      candidateId: randomUUID(),
      allocationId: randomUUID(),
      examId: randomUUID(),
      shiftId: randomUUID(),
      answerKeyVersion: 1,
    },
  };
}

function createMessage(
  content: Buffer,
  headers: Record<string, unknown> = {},
): Message {
  return {
    content,
    fields: {
      consumerTag: "test-consumer",
      deliveryTag: 1,
      redelivered: false,
      exchange: "",
      routingKey: SCORE_QUEUE,
    },
    properties: {
      contentType: undefined,
      contentEncoding: undefined,
      headers,
      deliveryMode: undefined,
      priority: undefined,
      correlationId: undefined,
      replyTo: undefined,
      expiration: undefined,
      messageId: undefined,
      timestamp: undefined,
      type: undefined,
      userId: undefined,
      appId: undefined,
      clusterId: undefined,
    },
  };
}

function createDependencies(
  process: WorkerDependencies["process"],
  recordRetry: WorkerDependencies["recordRetry"],
  markFailed: WorkerDependencies["markFailed"],
): WorkerDependencies {
  return { process, recordRetry, markFailed };
}

test("retries a transient failure, acknowledges it, and preserves trace ID", async () => {
  const event = createEvent();
  let recordedAttempt = 0;
  let recordedTrace = "";
  let acked = false;
  const published: Array<{ queue: string; headers: Record<string, unknown> }> = [];
  const dependencies = createDependencies(
    async () => {
      throw new Error("temporary database outage");
    },
    async (retryEvent, attempt) => {
      recordedAttempt = attempt;
      recordedTrace = retryEvent.traceId;
    },
    async () => {
      throw new Error("unexpected permanent failure");
    },
  );

  await handleScoringDelivery(
    {
      ack: () => {
        acked = true;
      },
      publish: async (queue, _content, headers) => {
        published.push({ queue, headers });
      },
    },
    createMessage(Buffer.from(JSON.stringify(event)), {
      "x-scoring-attempt": 0,
      traceId: event.traceId,
    }),
    dependencies,
  );

  assert.equal(acked, true);
  assert.equal(recordedAttempt, 1);
  assert.equal(recordedTrace, event.traceId);
  assert.equal(published[0].queue, `${SCORE_QUEUE}.retry.${RETRY_DELAYS_MS[0]}ms`);
  assert.equal(published[0].headers["x-scoring-attempt"], 1);
  assert.equal(published[0].headers.traceId, event.traceId);
});

test("moves a permanently invalid event to the dead-letter queue", async () => {
  const event = createEvent();
  let markedFailed = false;
  let acked = false;
  const published: string[] = [];
  const dependencies = createDependencies(
    async () => {
      throw new PermanentScoringError("answer key is invalid");
    },
    async () => {
      throw new Error("permanent failures are not retried");
    },
    async () => {
      markedFailed = true;
    },
  );

  await handleScoringDelivery(
    {
      ack: () => {
        acked = true;
      },
      publish: async (queue) => {
        published.push(queue);
      },
    },
    createMessage(Buffer.from(JSON.stringify(event))),
    dependencies,
  );

  assert.equal(markedFailed, true);
  assert.equal(acked, true);
  assert.deepEqual(published, [SCORE_DLQ]);
});

test("sends malformed JSON directly to the dead-letter queue", async () => {
  let acked = false;
  const published: string[] = [];
  await handleScoringDelivery(
    {
      ack: () => {
        acked = true;
      },
      publish: async (queue) => {
        published.push(queue);
      },
    },
    createMessage(Buffer.from("{not-json")),
    createDependencies(
      async () => undefined,
      async () => undefined,
      async () => undefined,
    ),
  );

  assert.equal(acked, true);
  assert.deepEqual(published, [SCORE_DLQ]);
});
