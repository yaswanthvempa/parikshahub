import express, {
  type ErrorRequestHandler,
  type RequestHandler,
} from "express";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { attachAuthMiddleware } from "./auth";
import { db } from "./db";
import { revisionRouter } from "./routes/revision.routes";
import { resultRouter } from "./routes/result.routes";
import { notificationRouter } from "./routes/notification.routes";
import {
  inboxEvents,
  notificationRecords,
  rawScoringResults,
  resultOutboxEvents,
  resultRevisions,
} from "./schema";

const traceMiddleware: RequestHandler = (request, response, next) => {
  const requestedTraceId = request.get("x-trace-id");
  const traceId =
    requestedTraceId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      requestedTraceId,
    )
      ? requestedTraceId
      : randomUUID();
  response.locals.traceId = traceId;
  response.setHeader("X-Trace-ID", traceId);
  next();
};

const errorMiddleware: ErrorRequestHandler = (
  error,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  console.error("Unhandled result API error:", error);
  response.status(500).json({ error: "An unexpected result-service error occurred." });
};

export const app = express();
const webOrigins = new Set(
  (process.env.WEB_ORIGINS ??
    "http://localhost:5173,http://127.0.0.1:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

app.use(traceMiddleware);
app.use((request, response, next) => {
  const origin = request.get("origin");
  if (origin && webOrigins.has(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  if (request.method === "OPTIONS") {
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    response.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-Trace-ID, Authorization, X-Service-Secret",
    );
    response.sendStatus(204);
    return;
  }
  next();
});
app.use(express.json({ limit: "5mb" }));
app.use(attachAuthMiddleware);
app.get("/health", async (_request, response) => {
  try {
    await db.execute(sql`SELECT 1`);
    response.status(200).json({ status: "ok", service: "result-notification" });
  } catch (error) {
    console.error("Result service health check failed:", error);
    response.status(503).json({ status: "unavailable" });
  }
});
app.get("/api/monitoring", async (_request, response) => {
  try {
    const [pendingRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(resultOutboxEvents)
      .where(sql`${resultOutboxEvents.publishedAt} IS NULL`);
    const [publishedRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(resultOutboxEvents)
      .where(sql`${resultOutboxEvents.publishedAt} IS NOT NULL`);
    const [inboxRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(inboxEvents);
    const [rawRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(rawScoringResults);
    const [revRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(resultRevisions);
    const [deliveredRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(notificationRecords)
      .where(sql`${notificationRecords.status} = 'delivered'`);
    const [failedRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(notificationRecords)
      .where(sql`${notificationRecords.status} = 'failed'`);

    response.status(200).json({
      service: "result-notification",
      outboxPending: pendingRow?.count ?? 0,
      outboxPublished: publishedRow?.count ?? 0,
      inboxProcessed: inboxRow?.count ?? 0,
      rawScoresCount: rawRow?.count ?? 0,
      revisionsCount: revRow?.count ?? 0,
      notificationsDelivered: deliveredRow?.count ?? 0,
      notificationsFailed: failedRow?.count ?? 0,
    });
  } catch (error) {
    console.error("Result monitoring failed:", error);
    response.status(500).json({ error: "Unable to read monitoring stats." });
  }
});
app.use("/api/result-revisions", revisionRouter);
app.use("/api/results", resultRouter);
app.use("/api/notifications", notificationRouter);
app.use(errorMiddleware);
