import type { ChannelModel, ConfirmChannel, Message } from "amqplib";
import { PermanentAllocationEventError } from "../errors";
import {
  APPLICATION_SUBMITTED_DLQ,
  APPLICATION_SUBMITTED_QUEUE,
  createAllocationChannel,
  FEE_PAYMENT_CONFIRMED_DLQ,
  FEE_PAYMENT_CONFIRMED_QUEUE,
  publishConfirmed,
  RETRY_DELAYS_MS,
} from "../messaging/rabbit";
import {
  processApplicationSubmittedEvent,
  processFeePaymentConfirmedEvent,
} from "../services/projection.service";

type DeliveryChannel = {
  ack(message: Message): void;
  publish(
    queue: string,
    content: Buffer,
    headers: Record<string, unknown>,
  ): Promise<void>;
};

export type ProjectionWorkerDependencies = {
  processSubmitted: (value: unknown) => Promise<unknown>;
  processPaid: (value: unknown) => Promise<unknown>;
};

const defaultDependencies: ProjectionWorkerDependencies = {
  processSubmitted: processApplicationSubmittedEvent,
  processPaid: processFeePaymentConfirmedEvent,
};

function getAttempt(message: Message): number {
  const value = message.properties.headers?.["x-allocation-attempt"];
  const attempt = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isInteger(attempt) && attempt >= 0 ? attempt : 0;
}

function getTraceId(message: Message, parsed?: unknown): string {
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "traceId" in parsed &&
    typeof (parsed as { traceId: unknown }).traceId === "string"
  ) {
    return (parsed as { traceId: string }).traceId;
  }
  const header = message.properties.headers?.traceId;
  return typeof header === "string" ? header : "unknown";
}

export async function handleProjectionDelivery(
  queue: string,
  dlq: string,
  channel: DeliveryChannel,
  message: Message,
  dependencies: ProjectionWorkerDependencies = defaultDependencies,
): Promise<void> {
  let parsed: unknown;
  try {
    try {
      parsed = JSON.parse(message.content.toString("utf8")) as unknown;
    } catch {
      throw new PermanentAllocationEventError("Projection event is not valid JSON.");
    }

    if (queue === APPLICATION_SUBMITTED_QUEUE) {
      await dependencies.processSubmitted(parsed);
    } else {
      await dependencies.processPaid(parsed);
    }

    channel.ack(message);
    console.info("Allocation projection event processed", {
      queue,
      traceId: getTraceId(message, parsed),
    });
  } catch (error) {
    const permanent = error instanceof PermanentAllocationEventError;
    const attempt = getAttempt(message);
    const delay = RETRY_DELAYS_MS[attempt];
    const deadLetter = permanent || delay === undefined;
    const traceId = getTraceId(message, parsed);
    const headers: Record<string, unknown> = {
      ...(message.properties.headers ?? {}),
      traceId,
      "x-allocation-error":
        error instanceof Error
          ? error.message.slice(0, 500)
          : "Unknown allocation projection error",
    };

    if (deadLetter) {
      await channel.publish(dlq, message.content, headers);
      channel.ack(message);
      console.error("Allocation projection event moved to DLQ", {
        queue,
        dlq,
        traceId,
      });
      return;
    }

    headers["x-allocation-attempt"] = attempt + 1;
    await channel.publish(`${queue}.retry.${delay}ms`, message.content, headers);
    channel.ack(message);
    console.warn("Allocation projection event scheduled for retry", {
      queue,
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

export async function runProjectionWorker(): Promise<void> {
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

      await activeChannel.prefetch(5);
      const deliveryChannel: DeliveryChannel = {
        ack: (message) => activeChannel?.ack(message),
        publish: (queue, content, headers) =>
          publishConfirmed(activeChannel!, queue, content, headers),
      };

      activeConnection.on("error", (error) => {
        console.error("Allocation projection worker RabbitMQ error:", error);
      });

      await activeChannel.consume(
        APPLICATION_SUBMITTED_QUEUE,
        (message) => {
          if (!message) return;
          void handleProjectionDelivery(
            APPLICATION_SUBMITTED_QUEUE,
            APPLICATION_SUBMITTED_DLQ,
            deliveryChannel,
            message,
          ).catch((error: unknown) => {
            console.error("Could not route application.submitted:", error);
            activeChannel?.nack(message, false, true);
          });
        },
        { noAck: false },
      );

      await activeChannel.consume(
        FEE_PAYMENT_CONFIRMED_QUEUE,
        (message) => {
          if (!message) return;
          void handleProjectionDelivery(
            FEE_PAYMENT_CONFIRMED_QUEUE,
            FEE_PAYMENT_CONFIRMED_DLQ,
            deliveryChannel,
            message,
          ).catch((error: unknown) => {
            console.error("Could not route fee.payment-confirmed:", error);
            activeChannel?.nack(message, false, true);
          });
        },
        { noAck: false },
      );

      await new Promise<void>((resolve) => {
        activeConnection?.once("close", resolve);
      });
    } catch (error) {
      console.error("Allocation projection worker will reconnect:", error);
      await wait(1_000);
    } finally {
      await activeChannel?.close().catch(() => undefined);
      await activeConnection?.close().catch(() => undefined);
      activeChannel = undefined;
      activeConnection = undefined;
    }
  }
}

export async function stopProjectionWorker(): Promise<void> {
  stopping = true;
  await activeChannel?.close().catch(() => undefined);
  await activeConnection?.close().catch(() => undefined);
}
