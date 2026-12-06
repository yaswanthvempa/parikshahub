import {
  type ChannelModel,
  type ConfirmChannel,
  type Message,
} from "amqplib";
import { PermanentResultEventError } from "../errors";
import {
  parseResultPublishedEvent,
  type ResultPublishedEvent,
} from "../events";
import {
  createResultChannel,
  publishConfirmed,
  RESULT_PUBLISHED_DLQ,
  RESULT_PUBLISHED_QUEUE,
  RETRY_DELAYS_MS,
} from "../messaging/rabbit";
import { publishPendingResultEventsOnce } from "../messaging/result-outbox-publisher";
import {
  processDueNotificationReceipts,
  processOneNotification,
  processResultPublishedEvent,
} from "../services/notification.service";

type DeliveryChannel = {
  ack(message: Message): void;
  publish(
    queue: string,
    content: Buffer,
    headers: Record<string, unknown>,
  ): Promise<void>;
};

export type NotificationWorkerDependencies = {
  process: (event: ResultPublishedEvent) => Promise<unknown>;
};

const defaultDependencies: NotificationWorkerDependencies = {
  process: processResultPublishedEvent,
};

function getAttempt(message: Message): number {
  const value = message.properties.headers?.["x-notification-event-attempt"];
  const attempt = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
}

function getTraceId(message: Message, event?: ResultPublishedEvent): string {
  if (event) {
    return event.traceId;
  }
  const header = message.properties.headers?.traceId;
  return typeof header === "string" ? header : "unknown";
}

export async function handleResultPublishedDelivery(
  channel: DeliveryChannel,
  message: Message,
  dependencies: NotificationWorkerDependencies = defaultDependencies,
): Promise<void> {
  let event: ResultPublishedEvent | undefined;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content.toString("utf8")) as unknown;
    } catch {
      throw new PermanentResultEventError("Result-published event is not valid JSON.");
    }
    event = parseResultPublishedEvent(parsed);
    await dependencies.process(event);
    channel.ack(message);
    console.info("Result notification event processed", {
      eventId: event.eventId,
      traceId: event.traceId,
      revisionId: event.payload.revisionId,
    });
  } catch (error) {
    const attempt = getAttempt(message);
    const delay = RETRY_DELAYS_MS[attempt];
    const deadLetter =
      error instanceof PermanentResultEventError || delay === undefined;
    const headers: Record<string, unknown> = {
      ...(message.properties.headers ?? {}),
      traceId: getTraceId(message, event),
      "x-notification-error":
        error instanceof Error ? error.message.slice(0, 500) : "Unknown notification error",
    };

    if (deadLetter) {
      await channel.publish(RESULT_PUBLISHED_DLQ, message.content, headers);
      channel.ack(message);
      console.error("Result notification event moved to dead-letter queue", {
        eventId: event?.eventId ?? "invalid",
        traceId: headers.traceId,
      });
      return;
    }

    headers["x-notification-event-attempt"] = attempt + 1;
    await channel.publish(
      `${RESULT_PUBLISHED_QUEUE}.retry.${delay}ms`,
      message.content,
      headers,
    );
    channel.ack(message);
    console.warn("Result notification event scheduled for retry", {
      eventId: event?.eventId ?? "invalid",
      traceId: headers.traceId,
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

async function runNotificationJobs(
  channel: ConfirmChannel,
  isActive: () => boolean,
): Promise<void> {
  while (!stopping && isActive()) {
    try {
      const published = await publishPendingResultEventsOnce(channel);
      const receipts = await processDueNotificationReceipts();
      const dispatched = await processOneNotification();
      if (published === 0 && receipts === 0 && !dispatched) {
        await wait(250);
      }
    } catch (error) {
      console.error("Notification worker job loop failed:", error);
      await wait(1_000);
    }
  }
}

export async function runNotificationWorker(): Promise<void> {
  stopping = false;
  while (!stopping) {
    try {
      const broker = await createResultChannel();
      activeConnection = broker.connection;
      activeChannel = broker.channel;
      await activeChannel.prefetch(1);
      const deliveryChannel: DeliveryChannel = {
        ack: (message) => activeChannel?.ack(message),
        publish: (queue, content, headers) =>
          publishConfirmed(activeChannel!, queue, content, headers),
      };

      activeConnection.on("error", (error) => {
        console.error("Notification worker RabbitMQ connection error:", error);
      });
      await activeChannel.consume(
        RESULT_PUBLISHED_QUEUE,
        (message) => {
          if (message) {
            void handleResultPublishedDelivery(deliveryChannel, message).catch(
              (error: unknown) => {
                console.error("Could not safely route result notification event:", error);
                activeChannel?.nack(message, false, true);
              },
            );
          }
        },
        { noAck: false },
      );

      let connectionActive = true;
      void runNotificationJobs(activeChannel, () => connectionActive);
      await new Promise<void>((resolve) => {
        activeConnection?.once("close", resolve);
      });
      connectionActive = false;
    } catch (error) {
      console.error("Notification worker will reconnect to RabbitMQ:", error);
      await wait(1_000);
    } finally {
      await activeChannel?.close().catch((error: unknown) => {
        console.error("Could not close notification worker channel:", error);
      });
      await activeConnection?.close().catch((error: unknown) => {
        console.error("Could not close notification worker connection:", error);
      });
      activeChannel = undefined;
      activeConnection = undefined;
    }
  }
}

export async function stopNotificationWorker(): Promise<void> {
  stopping = true;
  await activeChannel?.close().catch((error: unknown) => {
    console.error("Could not close notification worker channel:", error);
  });
  await activeConnection?.close().catch((error: unknown) => {
    console.error("Could not close notification worker connection:", error);
  });
}
