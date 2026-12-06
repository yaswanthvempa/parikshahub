import { asc, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { outboxEvents } from "../schema";
import {
  APPLICATION_SUBMITTED_QUEUE,
  createApplicationChannel,
  FEE_PAYMENT_CONFIRMED_QUEUE,
  publishConfirmed,
} from "./rabbit";

let stopping = false;

const delay = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function publishPendingApplicationEventsOnce(
  channel: Awaited<ReturnType<typeof createApplicationChannel>>["channel"],
): Promise<number> {
  return db.transaction(async (transaction) => {
    const pendingEvents = await transaction
      .select()
      .from(outboxEvents)
      .where(isNull(outboxEvents.publishedAt))
      .orderBy(asc(outboxEvents.occurredAt))
      .limit(20)
      .for("update", { skipLocked: true });

    for (const row of pendingEvents) {
      const targetQueue =
        row.eventType === "application.submitted"
          ? APPLICATION_SUBMITTED_QUEUE
          : row.eventType === "fee.payment-confirmed"
            ? FEE_PAYMENT_CONFIRMED_QUEUE
            : undefined;
      if (!targetQueue) {
        throw new Error(`Unsupported application outbox event type: ${row.eventType}`);
      }

      await publishConfirmed(
        channel,
        targetQueue,
        Buffer.from(JSON.stringify(row.event)),
        { traceId: row.traceId, eventId: row.eventId },
      );
      await transaction
        .update(outboxEvents)
        .set({ publishedAt: new Date() })
        .where(eq(outboxEvents.eventId, row.eventId));
    }

    return pendingEvents.length;
  });
}

export async function runApplicationOutboxPublisher(): Promise<void> {
  stopping = false;
  while (!stopping) {
    let connection:
      | Awaited<ReturnType<typeof createApplicationChannel>>["connection"]
      | undefined;
    let channel:
      | Awaited<ReturnType<typeof createApplicationChannel>>["channel"]
      | undefined;
    try {
      const broker = await createApplicationChannel();
      connection = broker.connection;
      channel = broker.channel;

      while (!stopping) {
        const published = await publishPendingApplicationEventsOnce(channel);
        if (published === 0) {
          await delay(500);
        }
      }
    } catch (error) {
      console.error("Application outbox publisher will retry:", error);
      await delay(1_000);
    } finally {
      if (channel) {
        await channel.close().catch((error: unknown) => {
          console.error("Could not close application outbox RabbitMQ channel:", error);
        });
      }
      if (connection) {
        await connection.close().catch((error: unknown) => {
          console.error("Could not close application outbox RabbitMQ connection:", error);
        });
      }
    }
  }
}

export function stopApplicationOutboxPublisher(): void {
  stopping = true;
}
