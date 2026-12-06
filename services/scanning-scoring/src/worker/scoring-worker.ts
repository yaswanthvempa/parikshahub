import {
  type ChannelModel,
  type ConfirmChannel,
  type Message,
} from "amqplib";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { PermanentScoringError } from "../errors";
import type { SheetScoreRequestedEvent } from "../events";
import { scannedSheets } from "../schema";
import { parseScoreEvent, processScoringEvent } from "../services/scoring.service";
import {
  createScoringChannel,
  publishConfirmed,
  RETRY_DELAYS_MS,
  SCORE_DLQ,
  SCORE_QUEUE,
} from "../messaging/rabbit";

type DeliveryChannel = {
  ack(message: Message): void;
  publish(
    queue: string,
    content: Buffer,
    headers: Record<string, unknown>,
  ): Promise<void>;
};

export type WorkerDependencies = {
  process: (event: SheetScoreRequestedEvent) => Promise<unknown>;
  recordRetry: (
    event: SheetScoreRequestedEvent,
    attempt: number,
    nextAttemptAt: Date,
  ) => Promise<void>;
  markFailed: (event: SheetScoreRequestedEvent) => Promise<void>;
};

const defaultDependencies: WorkerDependencies = {
  process: processScoringEvent,
  recordRetry: async (event, attempt, nextAttemptAt) => {
    await db
      .update(scannedSheets)
      .set({
        uploadStatus: "uploaded",
        processingAttempts: attempt,
        nextAttemptAt,
      })
      .where(eq(scannedSheets.id, event.payload.sheetId));
  },
  markFailed: async (event) => {
    await db
      .update(scannedSheets)
      .set({
        uploadStatus: "failed",
        nextAttemptAt: null,
      })
      .where(eq(scannedSheets.id, event.payload.sheetId));
  },
};

function getAttempt(message: Message): number {
  const value = message.properties.headers?.["x-scoring-attempt"];
  const attempt = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
}

function getTraceId(message: Message, event?: SheetScoreRequestedEvent): string {
  if (event) {
    return event.traceId;
  }
  const header = message.properties.headers?.traceId;
  return typeof header === "string" ? header : "unknown";
}

export async function handleScoringDelivery(
  channel: DeliveryChannel,
  message: Message,
  dependencies: WorkerDependencies = defaultDependencies,
): Promise<void> {
  let event: SheetScoreRequestedEvent | undefined;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content.toString("utf8")) as unknown;
    } catch {
      throw new PermanentScoringError("Scoring event is not valid JSON.");
    }
    event = parseScoreEvent(parsed);
    await dependencies.process(event);
    channel.ack(message);
    console.info("Scoring event processed", {
      eventId: event.eventId,
      traceId: event.traceId,
      sheetId: event.payload.sheetId,
    });
  } catch (error) {
    const permanent = error instanceof PermanentScoringError;
    if (!event && !permanent) {
      console.error("Scoring delivery failed before event validation:", error);
    }

    const attempt = getAttempt(message);
    const retryDelay = RETRY_DELAYS_MS[attempt];
    const deadLetter = permanent || retryDelay === undefined;
    const traceId = getTraceId(message, event);

    if (event && deadLetter) {
      await dependencies.markFailed(event);
    } else if (event && retryDelay !== undefined) {
      await dependencies.recordRetry(
        event,
        attempt + 1,
        new Date(Date.now() + retryDelay),
      );
    }

    const headers: Record<string, unknown> = {
      ...(message.properties.headers ?? {}),
      traceId,
      "x-scoring-error":
        error instanceof Error ? error.message.slice(0, 500) : "Unknown scoring error",
    };

    if (deadLetter) {
      await channel.publish(SCORE_DLQ, message.content, headers);
      channel.ack(message);
      console.error("Scoring event moved to dead-letter queue", {
        eventId: event?.eventId ?? "invalid",
        traceId,
      });
      return;
    }

    headers["x-scoring-attempt"] = attempt + 1;
    await channel.publish(
      `${SCORE_QUEUE}.retry.${retryDelay}ms`,
      message.content,
      headers,
    );
    channel.ack(message);
    console.warn("Scoring event scheduled for retry", {
      eventId: event?.eventId ?? "invalid",
      traceId,
      attempt: attempt + 1,
      retryDelay,
    });
  }
}

let stopping = false;
let activeConnection: ChannelModel | undefined;
let activeChannel: ConfirmChannel | undefined;

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function runScoringWorker(): Promise<void> {
  stopping = false;
  while (!stopping) {
    try {
      const broker = await createScoringChannel();
      activeConnection = broker.connection;
      activeChannel = broker.channel;
      if (stopping) {
        await activeChannel.close();
        await activeConnection.close();
        break;
      }
      await activeChannel.prefetch(1);
      const deliveryChannel: DeliveryChannel = {
        ack: (message) => activeChannel?.ack(message),
        publish: (queue, content, headers) =>
          publishConfirmed(activeChannel!, queue, content, headers),
      };

      activeConnection.on("error", (error) => {
        console.error("Scoring worker RabbitMQ connection error:", error);
      });
      await activeChannel.consume(
        SCORE_QUEUE,
        (message) => {
          if (!message) {
            return;
          }
          void handleScoringDelivery(deliveryChannel, message).catch((error: unknown) => {
            console.error("Could not safely route scoring delivery:", error);
            activeChannel?.nack(message, false, true);
          });
        },
        { noAck: false },
      );

      await new Promise<void>((resolve) => {
        activeConnection?.once("close", resolve);
      });
    } catch (error) {
      console.error("Scoring worker will reconnect to RabbitMQ:", error);
      await wait(1_000);
    } finally {
      await activeChannel?.close().catch((error: unknown) => {
        console.error("Could not close scoring worker channel:", error);
      });
      await activeConnection?.close().catch((error: unknown) => {
        console.error("Could not close scoring worker connection:", error);
      });
      activeChannel = undefined;
      activeConnection = undefined;
    }
  }
}

export async function stopScoringWorker(): Promise<void> {
  stopping = true;
  await activeChannel?.close().catch((error: unknown) => {
    console.error("Could not close scoring worker channel:", error);
  });
  await activeConnection?.close().catch((error: unknown) => {
    console.error("Could not close scoring worker connection:", error);
  });
}
