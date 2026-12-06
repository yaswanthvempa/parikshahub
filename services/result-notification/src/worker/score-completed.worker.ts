import {
  type ChannelModel,
  type ConfirmChannel,
  type Message,
} from "amqplib";
import { PermanentResultEventError } from "../errors";
import {
  parseScoreCompletedEvent,
  type ScoreCompletedEvent,
} from "../events";
import {
  createResultChannel,
  publishConfirmed,
  RETRY_DELAYS_MS,
  SCORE_COMPLETED_DLQ,
  SCORE_COMPLETED_QUEUE,
} from "../messaging/rabbit";
import { processScoreCompletedEvent } from "../services/revision.service";

type DeliveryChannel = {
  ack(message: Message): void;
  publish(
    queue: string,
    content: Buffer,
    headers: Record<string, unknown>,
  ): Promise<void>;
};

export type ResultWorkerDependencies = {
  process: (event: ScoreCompletedEvent) => Promise<unknown>;
};

const defaultDependencies: ResultWorkerDependencies = {
  process: processScoreCompletedEvent,
};

function getAttempt(message: Message): number {
  const value = message.properties.headers?.["x-result-attempt"];
  const attempt = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
}

function getTraceId(message: Message, event?: ScoreCompletedEvent): string {
  if (event) {
    return event.traceId;
  }
  const header = message.properties.headers?.traceId;
  return typeof header === "string" ? header : "unknown";
}

export async function handleScoreCompletedDelivery(
  channel: DeliveryChannel,
  message: Message,
  dependencies: ResultWorkerDependencies = defaultDependencies,
): Promise<void> {
  let event: ScoreCompletedEvent | undefined;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content.toString("utf8")) as unknown;
    } catch {
      throw new PermanentResultEventError("Score-completed event is not valid JSON.");
    }

    event = parseScoreCompletedEvent(parsed);
    await dependencies.process(event);
    channel.ack(message);
    console.info("Result score event processed", {
      eventId: event.eventId,
      traceId: event.traceId,
      sheetId: event.payload.sheetId,
    });
  } catch (error) {
    const permanent = error instanceof PermanentResultEventError;
    const attempt = getAttempt(message);
    const delay = RETRY_DELAYS_MS[attempt];
    const deadLetter = permanent || delay === undefined;
    const traceId = getTraceId(message, event);
    const headers: Record<string, unknown> = {
      ...(message.properties.headers ?? {}),
      traceId,
      "x-result-error":
        error instanceof Error ? error.message.slice(0, 500) : "Unknown result error",
    };

    if (deadLetter) {
      await channel.publish(SCORE_COMPLETED_DLQ, message.content, headers);
      channel.ack(message);
      console.error("Result score event moved to dead-letter queue", {
        eventId: event?.eventId ?? "invalid",
        traceId,
      });
      return;
    }

    headers["x-result-attempt"] = attempt + 1;
    await channel.publish(
      `${SCORE_COMPLETED_QUEUE}.retry.${delay}ms`,
      message.content,
      headers,
    );
    channel.ack(message);
    console.warn("Result score event scheduled for retry", {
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

export async function runResultWorker(): Promise<void> {
  stopping = false;
  while (!stopping) {
    try {
      const broker = await createResultChannel();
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
        console.error("Result worker RabbitMQ connection error:", error);
      });

      await activeChannel.consume(
        SCORE_COMPLETED_QUEUE,
        (message) => {
          if (!message) {
            return;
          }
          void handleScoreCompletedDelivery(deliveryChannel, message).catch(
            (error: unknown) => {
              console.error("Could not safely route result score event:", error);
              activeChannel?.nack(message, false, true);
            },
          );
        },
        { noAck: false },
      );

      await new Promise<void>((resolve) => {
        activeConnection?.once("close", resolve);
      });
    } catch (error) {
      console.error("Result worker will reconnect to RabbitMQ:", error);
      await wait(1_000);
    } finally {
      await activeChannel?.close().catch((error: unknown) => {
        console.error("Could not close result worker channel:", error);
      });
      await activeConnection?.close().catch((error: unknown) => {
        console.error("Could not close result worker connection:", error);
      });
      activeChannel = undefined;
      activeConnection = undefined;
    }
  }
}

export async function stopResultWorker(): Promise<void> {
  stopping = true;
  await activeChannel?.close().catch((error: unknown) => {
    console.error("Could not close result worker channel:", error);
  });
  await activeConnection?.close().catch((error: unknown) => {
    console.error("Could not close result worker connection:", error);
  });
}
