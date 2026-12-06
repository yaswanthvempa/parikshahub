import { asc, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { resultOutboxEvents } from "../schema";
import {
  createResultChannel,
  publishConfirmed,
  RESULT_PUBLISHED_QUEUE,
} from "./rabbit";

export async function publishPendingResultEventsOnce(
  channel: Awaited<ReturnType<typeof createResultChannel>>["channel"],
): Promise<number> {
  return db.transaction(async (transaction) => {
    const pending = await transaction
      .select()
      .from(resultOutboxEvents)
      .where(isNull(resultOutboxEvents.publishedAt))
      .orderBy(asc(resultOutboxEvents.occurredAt))
      .limit(20)
      .for("update", { skipLocked: true });

    for (const row of pending) {
      if (row.eventType !== "result.published") {
        throw new Error(`Unsupported result outbox event type: ${row.eventType}`);
      }
      await publishConfirmed(
        channel,
        RESULT_PUBLISHED_QUEUE,
        Buffer.from(JSON.stringify(row.event)),
        { eventId: row.eventId, traceId: row.traceId },
      );
      await transaction
        .update(resultOutboxEvents)
        .set({ publishedAt: new Date() })
        .where(eq(resultOutboxEvents.eventId, row.eventId));
    }

    return pending.length;
  });
}
