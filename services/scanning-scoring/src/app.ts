import { randomUUID } from "node:crypto";
import express, {
  type ErrorRequestHandler,
  type RequestHandler,
} from "express";
import multer from "multer";
import { sql } from "drizzle-orm";
import { attachAuthMiddleware } from "./auth";
import { db } from "./db";
import { HttpError } from "./errors";
import { answerKeyRouter } from "./routes/answer-key.routes";
import { scanRouter } from "./routes/scan.routes";
import { inboxEvents, outboxEvents, scannedSheets } from "./schema";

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

const errorMiddleware: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof HttpError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  if (error instanceof multer.MulterError) {
    const statusCode = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    response.status(statusCode).json({ error: error.message });
    return;
  }

  console.error("Unhandled scanning API error:", error);
  response.status(500).json({ error: "An unexpected scanning error occurred." });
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
app.use(express.json({ limit: "1mb" }));
app.use(attachAuthMiddleware);
app.get("/health", async (_request, response) => {
  try {
    await db.execute(sql`SELECT 1`);
    response.status(200).json({ status: "ok", service: "scanning-scoring" });
  } catch (error) {
    console.error("Scanning service health check failed:", error);
    response.status(503).json({ status: "unavailable" });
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
    const [sheetsTotalRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(scannedSheets);
    const [sheetsProcessedRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(scannedSheets)
      .where(sql`${scannedSheets.uploadStatus} = 'processed'`);

    response.status(200).json({
      service: "scanning-scoring",
      outboxPending: pendingRow?.count ?? 0,
      outboxPublished: publishedRow?.count ?? 0,
      inboxProcessed: inboxRow?.count ?? 0,
      sheetsTotal: sheetsTotalRow?.count ?? 0,
      sheetsProcessed: sheetsProcessedRow?.count ?? 0,
    });
  } catch (error) {
    console.error("Scanning monitoring failed:", error);
    response.status(500).json({ error: "Unable to read monitoring stats." });
  }
});
app.use("/api/answer-keys", answerKeyRouter);
app.use("/api/scans", scanRouter);
app.use(errorMiddleware);
