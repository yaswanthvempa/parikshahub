import type { ChannelModel, ConfirmChannel, Message } from "amqplib";
import { PermanentAllocationEventError } from "../errors";
import {
  parseAdmitCardGenerateEvent,
  type AdmitCardGenerateRequestedEvent,
} from "../events";
import {
  ADMIT_CARD_BULK_DLQ,
  ADMIT_CARD_BULK_QUEUE,
  ADMIT_CARD_PRIORITY_DLQ,
  ADMIT_CARD_PRIORITY_QUEUE,
  createAllocationChannel,
  publishConfirmed,
  RETRY_DELAYS_MS,
} from "../messaging/rabbit";
import {
  markAdmitCardFailed,
  processAdmitCardGenerateEvent,
} from "../services/admit-card.service";

type DeliveryChannel = {
  ack(message: Message): void;
  publish(
    queue: string,
    content: Buffer,
    headers: Record<string, unknown>,
  ): Promise<void>;
};

export type AdmitCardWorkerDependencies = {
  process: (value: unknown) => Promise<unknown>;
  markFailed: (admitCardId: string, reason: string) => Promise<void>;
};

const defaultDependencies: AdmitCardWorkerDependencies = {
  process: processAdmitCardGenerateEvent,
  markFailed: markAdmitCardFailed,
};

function getAttempt(message: Message): number {
  const value = message.properties.headers?.["x-admit-card-attempt"];
  const attempt = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
}

function getTraceId(
  message: Message,
  event?: AdmitCardGenerateRequestedEvent,
): string {
  if (event) {
    return event.traceId;
  }
  const header = message.properties.headers?.traceId;
  return typeof header === "string" ? header : "unknown";
}

export async function handleAdmitCardDelivery(
  queue: string,
  dlq: string,
  channel: DeliveryChannel,
  message: Message,
  dependencies: AdmitCardWorkerDependencies = defaultDependencies,
): Promise<void> {
  let event: AdmitCardGenerateRequestedEvent | undefined;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content.toString("utf8")) as unknown;
    } catch {
      throw new PermanentAllocationEventError(
        "Admit card job payload is not valid JSON.",
      );
    }

    event = parseAdmitCardGenerateEvent(parsed);
    await dependencies.process(event);
    channel.ack(message);
    console.info("Admit card job processed", {
      queue,
      eventId: event.eventId,
      traceId: event.traceId,
      admitCardId: event.payload.admitCardId,
    });
  } catch (error) {
    const permanent = error instanceof PermanentAllocationEventError;
    const attempt = getAttempt(message);
    const delay = RETRY_DELAYS_MS[attempt];
    const deadLetter = permanent || delay === undefined;
    const traceId = getTraceId(message, event);
    const reason =
      error instanceof Error
        ? error.message.slice(0, 500)
        : "Unknown admit card error";

    if (event && deadLetter) {
      await dependencies.markFailed(event.payload.admitCardId, reason);
    }

    const headers: Record<string, unknown> = {
      ...(message.properties.headers ?? {}),
      traceId,
      "x-admit-card-error": reason,
    };

    if (deadLetter) {
      await channel.publish(dlq, message.content, headers);
      channel.ack(message);
      console.error("Admit card job moved to DLQ", {
        queue,
        dlq,
        eventId: event?.eventId ?? "invalid",
        traceId,
      });
      return;
    }

    headers["x-admit-card-attempt"] = attempt + 1;
    await channel.publish(`${queue}.retry.${delay}ms`, message.content, headers);
    channel.ack(message);
    console.warn("Admit card job scheduled for retry", {
      queue,
      eventId: event?.eventId ?? "invalid",
      traceId,
      attempt: attempt + 1,
      retryDelay: delay,
    });
  }
}

let stopping = false;
let activeConnection: ChannelModel | undefined;
let activeChannel: ConfirmChannel | undefined;

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function runAdmitCardWorker(): Promise<void> {
  stopping = false;
  while (!stopping) {
    try {
      const broker = await createAllocationChannel();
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
        console.error("AdmitCardWorker RabbitMQ connection error:", error);
      });

      await activeChannel.consume(
        ADMIT_CARD_PRIORITY_QUEUE,
        (message) => {
          if (!message) return;
          void handleAdmitCardDelivery(
            ADMIT_CARD_PRIORITY_QUEUE,
            ADMIT_CARD_PRIORITY_DLQ,
            deliveryChannel,
            message,
          ).catch((error: unknown) => {
            console.error("Could not route priority admit card job:", error);
            activeChannel?.nack(message, false, true);
          });
        },
        { noAck: false },
      );

      await activeChannel.consume(
        ADMIT_CARD_BULK_QUEUE,
        (message) => {
          if (!message) return;
          void handleAdmitCardDelivery(
            ADMIT_CARD_BULK_QUEUE,
            ADMIT_CARD_BULK_DLQ,
            deliveryChannel,
            message,
          ).catch((error: unknown) => {
            console.error("Could not route bulk admit card job:", error);
            activeChannel?.nack(message, false, true);
          });
        },
        { noAck: false },
      );

      await new Promise<void>((resolve) => {
        activeConnection?.once("close", resolve);
      });
    } catch (error) {
      console.error("AdmitCardWorker will reconnect to RabbitMQ:", error);
      await wait(1_000);
    } finally {
      await activeChannel?.close().catch(() => undefined);
      await activeConnection?.close().catch(() => undefined);
      activeChannel = undefined;
      activeConnection = undefined;
    }
  }
}

export async function stopAdmitCardWorker(): Promise<void> {
  stopping = true;
  await activeChannel?.close().catch(() => undefined);
  await activeConnection?.close().catch(() => undefined);
}
