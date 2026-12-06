import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import express, { type RequestHandler } from "express";
import { attachAuthMiddleware } from "./auth";
import { db } from "./db";
import { admitCardRouter } from "./routes/admit-card.routes";
import { allocationRouter } from "./routes/allocation.routes";
import { inboxEvents, outboxEvents } from "./schema";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const traceMiddleware: RequestHandler = (request, response, next) => {
  const requestedTraceId = request.get("x-trace-id");
  const traceId =
    requestedTraceId && uuidPattern.test(requestedTraceId)
      ? requestedTraceId
      : randomUUID();
  response.locals.traceId = traceId;
  response.setHeader("X-Trace-ID", traceId);
  next();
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
app.use(express.json());
app.use(attachAuthMiddleware);
app.get("/health", async (_request, response) => {
  try {
    await db.execute(sql`SELECT 1`);
    response.status(200).json({ status: "ok", service: "allocation-admit" });
  } catch (error) {
    console.error("Allocation health check failed:", error);
    response.status(503).json({ status: "unavailable", service: "allocation-admit" });
  }
});

app.get("/api/monitoring", async (_request, response) => {
  try {
    const [pendingRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(outboxEvents)
      .where(sql`${outboxEvents.publishedAt} IS NULL`);
    const [publishedRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(outboxEvents)
      .where(sql`${outboxEvents.publishedAt} IS NOT NULL`);
    const [inboxRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(inboxEvents);

    response.status(200).json({
      service: "allocation-admit",
      outboxPending: pendingRow?.count ?? 0,
      outboxPublished: publishedRow?.count ?? 0,
      inboxProcessed: inboxRow?.count ?? 0,
    });
  } catch (error) {
    console.error("Allocation monitoring failed:", error);
    response.status(500).json({ error: "Unable to read monitoring stats." });
  }
});

app.use("/api/allocations", allocationRouter);
app.use("/api/admit-cards", admitCardRouter);
