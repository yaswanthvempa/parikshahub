import { asc, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { outboxEvents } from "../schema";
import {
  createScoringChannel,
  publishConfirmed,
  SCORE_COMPLETED_QUEUE,
  SCORE_QUEUE,
} from "./rabbit";

let stopping = false;

const delay = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function publishPendingEventsOnce(
  channel: Awaited<ReturnType<typeof createScoringChannel>>["channel"],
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
        row.eventType === "sheet.score-requested"
          ? SCORE_QUEUE
          : row.eventType === "sheet.score-completed"
            ? SCORE_COMPLETED_QUEUE
            : undefined;
      if (!targetQueue) {
        throw new Error(`Unsupported outbox event type: ${row.eventType}`);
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

export async function runOutboxPublisher(): Promise<void> {
  stopping = false;
  while (!stopping) {
    let connection: Awaited<ReturnType<typeof createScoringChannel>>["connection"] | undefined;
    let channel: Awaited<ReturnType<typeof createScoringChannel>>["channel"] | undefined;
    try {
      const broker = await createScoringChannel();
      connection = broker.connection;
      channel = broker.channel;

      while (!stopping) {
        const published = await publishPendingEventsOnce(channel);
        if (published === 0) {
          await delay(500);
        }
      }
    } catch (error) {
      console.error("Outbox publisher will retry:", error);
      await delay(1_000);
    } finally {
      if (channel) {
        await channel.close().catch((error: unknown) => {
          console.error("Could not close outbox RabbitMQ channel:", error);
        });
      }
      if (connection) {
        await connection.close().catch((error: unknown) => {
          console.error("Could not close outbox RabbitMQ connection:", error);
        });
      }
    }
  }
}

export function stopOutboxPublisher(): void {
  stopping = true;
}
