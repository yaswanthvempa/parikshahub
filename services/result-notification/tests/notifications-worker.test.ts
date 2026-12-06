import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Message } from "amqplib";
import { PermanentResultEventError } from "../src/errors";
import type { ResultPublishedEvent } from "../src/events";
import {
  handleResultPublishedDelivery,
  type NotificationWorkerDependencies,
} from "../src/worker/notifications.worker";

function makeEvent(): ResultPublishedEvent {
  const revisionId = randomUUID();
  return {
    eventId: randomUUID(),
    eventType: "result.published",
    schemaVersion: 1,
    traceId: randomUUID(),
    aggregateId: revisionId,
    occurredAt: new Date().toISOString(),
    payload: {
      revisionId,
      examId: randomUUID(),
      revisionNumber: 1,
    },
  };
}

function makeDelivery(event: ResultPublishedEvent, headers: Record<string, unknown> = {}) {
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

test("retries a transient result-published event failure and preserves trace ID", async () => {
  const event = makeEvent();
  const delivery = makeDelivery(event, { "x-notification-event-attempt": 0 });
  const dependencies: NotificationWorkerDependencies = {
    process: async () => {
      throw new Error("temporary database failure");
    },
  };

  await handleResultPublishedDelivery(delivery.channel, delivery.message, dependencies);
  assert.equal(delivery.wasAcknowledged(), true);
  assert.equal(delivery.published[0]?.queue, "result.published.retry.1000ms");
  assert.equal(delivery.published[0]?.headers.traceId, event.traceId);
  assert.equal(delivery.published[0]?.headers["x-notification-event-attempt"], 1);
});

test("dead-letters permanent result-published event failures", async () => {
  const event = makeEvent();
  const delivery = makeDelivery(event);
  const dependencies: NotificationWorkerDependencies = {
    process: async () => {
      throw new PermanentResultEventError("revision is invalid");
    },
  };

  await handleResultPublishedDelivery(delivery.channel, delivery.message, dependencies);
  assert.equal(delivery.wasAcknowledged(), true);
  assert.equal(delivery.published[0]?.queue, "result.published.dlq");
  assert.equal(delivery.published[0]?.headers.traceId, event.traceId);
});
