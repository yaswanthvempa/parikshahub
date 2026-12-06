import { asc, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { outboxEvents } from "../schema";
import {
  ADMIT_CARD_BULK_QUEUE,
  ADMIT_CARD_INVALIDATED_QUEUE,
  ADMIT_CARD_PRIORITY_QUEUE,
  createAllocationChannel,
  publishConfirmed,
} from "./rabbit";

let stopping = false;

const delay = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function publishPendingAllocationEventsOnce(
  channel: Awaited<ReturnType<typeof createAllocationChannel>>["channel"],
): Promise<number> {
  return db.transaction(async (transaction) => {
    const pendingEvents = await transaction
      .select()
      .from(outboxEvents)
      .where(isNull(outboxEvents.publishedAt))
      .orderBy(asc(outboxEvents.occurredAt))
      .limit(50)
      .for("update", { skipLocked: true });

    for (const row of pendingEvents) {
      let targetQueue: string | undefined;
      if (row.eventType === "admit-card.generate-requested") {
        const payload = (row.event as { payload?: { priority?: boolean } }).payload;
        targetQueue = payload?.priority
          ? ADMIT_CARD_PRIORITY_QUEUE
          : ADMIT_CARD_BULK_QUEUE;
      } else if (row.eventType === "admit-card.invalidated") {
        targetQueue = ADMIT_CARD_INVALIDATED_QUEUE;
      }

      if (!targetQueue) {
        throw new Error(`Unsupported allocation outbox event type: ${row.eventType}`);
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

export async function runAllocationOutboxPublisher(): Promise<void> {
  stopping = false;
  while (!stopping) {
    let connection:
      | Awaited<ReturnType<typeof createAllocationChannel>>["connection"]
      | undefined;
    let channel:
      | Awaited<ReturnType<typeof createAllocationChannel>>["channel"]
      | undefined;
    try {
      const broker = await createAllocationChannel();
      connection = broker.connection;
      channel = broker.channel;

      while (!stopping) {
        const published = await publishPendingAllocationEventsOnce(channel);
        if (published === 0) {
          await delay(300);
        }
      }
    } catch (error) {
      console.error("Allocation outbox publisher will retry:", error);
      await delay(1_000);
    } finally {
      if (channel) {
        await channel.close().catch((error: unknown) => {
          console.error("Could not close allocation outbox channel:", error);
        });
      }
      if (connection) {
        await connection.close().catch((error: unknown) => {
          console.error("Could not close allocation outbox connection:", error);
        });
      }
    }
  }
}

export function stopAllocationOutboxPublisher(): void {
  stopping = true;
}
