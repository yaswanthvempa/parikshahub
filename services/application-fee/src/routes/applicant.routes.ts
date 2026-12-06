import { createHash, randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { Router } from "express";
import {
  hashPassword,
  requireApplicantAccess,
  requireStaff,
  signToken,
} from "../auth";
import { db } from "../db";
import type { ApplicationSubmittedEvent } from "../events";
import {
  applicants,
  outboxEvents,
  payments,
  type DistrictPreferenceInput,
} from "../schema";
import { getCandidatePhoto, putCandidatePhoto } from "../storage/s3";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowedAccessibility = new Set([
  "none",
  "ground_floor",
  "scribe",
  "both",
]);
const photoExtensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export function formatApplicationNumber(applicantId: number): string {
  return `PH2026-${String(applicantId).padStart(6, "0")}`;
}

export function normalizeIndianMobile(value: string): string | null {
  const cleaned = value.trim().replace(/[\s()-]/g, "");
  let digits: string;

  if (/^\d{10}$/.test(cleaned)) {
    digits = cleaned;
  } else if (/^\+91\d{10}$/.test(cleaned)) {
    digits = cleaned.slice(3);
  } else {
    return null;
  }

  if (!/^[6-9]\d{9}$/.test(digits)) {
    return null;
  }

  return `+91${digits}`;
}

export function validateDateOfBirth(value: unknown): {
  ok: true;
  dob: string;
} | {
  ok: false;
  message: string;
} {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { ok: false, message: "dateOfBirth must be in YYYY-MM-DD format." };
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    return { ok: false, message: "dateOfBirth is not a valid calendar date." };
  }
  const today = new Date().toISOString().slice(0, 10);
  if (value > today) {
    return { ok: false, message: "dateOfBirth cannot be in the future." };
  }
  if (value < "1920-01-01") {
    return { ok: false, message: "dateOfBirth must be on or after 1920-01-01." };
  }
  const minAgeCutoff = new Date();
  minAgeCutoff.setUTCFullYear(minAgeCutoff.getUTCFullYear() - 14);
  if (parsed > minAgeCutoff) {
    return {
      ok: false,
      message: "Applicant must be at least 14 years old.",
    };
  }
  return { ok: true, dob: value };
}

function parseDistrictPreferences(
  value: unknown,
): DistrictPreferenceInput[] | null {
  if (!Array.isArray(value) || value.length !== 3) {
    return null;
  }
  const parsed: DistrictPreferenceInput[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return null;
    }
    const row = item as Record<string, unknown>;
    if (
      typeof row.districtId !== "string" ||
      !uuidPattern.test(row.districtId) ||
      typeof row.rank !== "number" ||
      !Number.isInteger(row.rank) ||
      row.rank < 1 ||
      row.rank > 3
    ) {
      return null;
    }
    parsed.push({ districtId: row.districtId, rank: row.rank });
  }
  if (
    new Set(parsed.map((p) => p.rank)).size !== 3 ||
    new Set(parsed.map((p) => p.districtId)).size !== 3
  ) {
    return null;
  }
  return parsed.sort((a, b) => a.rank - b.rank);
}

type ParsedApplicantRequest = {
  fullName: string;
  email: string;
  mobile: string;
  dateOfBirth: string;
  accessibilityNeeds: string;
  districtPreferences: DistrictPreferenceInput[] | null;
  password?: string;
};

function parseApplicantRequest(
  value: unknown,
): { ok: true; data: ParsedApplicantRequest } | { ok: false; message: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, message: "Request body must be a JSON object." };
  }

  const body = value as Record<string, unknown>;

  if (
    typeof body.fullName !== "string" ||
    body.fullName.trim().length === 0 ||
    typeof body.email !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()) ||
    typeof body.mobile !== "string" ||
    body.mobile.trim().length === 0
  ) {
    return {
      ok: false,
      message: "fullName, a valid email, and mobile are required.",
    };
  }

  const normalizedMobile = normalizeIndianMobile(body.mobile);
  if (!normalizedMobile) {
    return {
      ok: false,
      message:
        "Enter a valid 10-digit Indian mobile number, optionally with +91.",
    };
  }

  let dateOfBirth = "2000-01-01";
  if (body.dateOfBirth !== undefined) {
    const dobCheck = validateDateOfBirth(body.dateOfBirth);
    if (!dobCheck.ok) {
      return { ok: false, message: dobCheck.message };
    }
    dateOfBirth = dobCheck.dob;
  }

  let accessibilityNeeds = "none";
  if (body.accessibilityNeeds !== undefined) {
    if (
      typeof body.accessibilityNeeds !== "string" ||
      !allowedAccessibility.has(body.accessibilityNeeds)
    ) {
      return {
        ok: false,
        message:
          "accessibilityNeeds must be one of none, ground_floor, scribe, or both.",
      };
    }
    accessibilityNeeds = body.accessibilityNeeds;
  }

  let districtPreferences: DistrictPreferenceInput[] | null = null;
  if (
    body.districtPreferences !== undefined &&
    body.districtPreferences !== null
  ) {
    const parsedPrefs = parseDistrictPreferences(body.districtPreferences);
    if (!parsedPrefs) {
      return {
        ok: false,
        message:
          "districtPreferences must contain 3 unique districts with ranks 1, 2, and 3.",
      };
    }
    districtPreferences = parsedPrefs;
  }

  let password: string | undefined;
  if (body.password !== undefined) {
    if (typeof body.password !== "string" || body.password.length < 6) {
      return {
        ok: false,
        message: "password must be at least 6 characters when provided.",
      };
    }
    password = body.password;
  }

  return {
    ok: true,
    data: {
      fullName: body.fullName.trim(),
      email: body.email.trim().toLowerCase(),
      mobile: normalizedMobile,
      dateOfBirth,
      accessibilityNeeds,
      districtPreferences,
      password,
    },
  };
}

function getUniqueViolationConstraint(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  if (
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    typeof error.constraint === "string"
  ) {
    return error.constraint;
  }

  return "cause" in error ? getUniqueViolationConstraint(error.cause) : undefined;
}

function sanitizeApplicant(applicant: typeof applicants.$inferSelect) {
  const { passwordHash: _omitted, ...safe } = applicant;
  return {
    ...safe,
    applicationNumber:
      safe.applicationNumber ?? formatApplicationNumber(safe.id),
  };
}

function parsePositiveApplicantId(value: string): number | null {
  const parsed = Number(value);
  if (
    !/^[1-9]\d*$/.test(value) ||
    !Number.isInteger(parsed) ||
    parsed <= 0 ||
    parsed > 2_147_483_647
  ) {
    return null;
  }
  return parsed;
}

function buildSubmittedEvent(
  applicant: typeof applicants.$inferSelect,
  preferences: DistrictPreferenceInput[],
  traceId: string,
): ApplicationSubmittedEvent {
  const occurredAt = new Date();
  return {
    eventId: randomUUID(),
    eventType: "application.submitted",
    schemaVersion: 1,
    traceId,
    aggregateId: applicant.applicationId,
    occurredAt: occurredAt.toISOString(),
    payload: {
      applicantId: applicant.id,
      candidateId: applicant.candidateId,
      applicationId: applicant.applicationId,
      applicationNumber:
        applicant.applicationNumber ?? formatApplicationNumber(applicant.id),
      fullName: applicant.fullName,
      dateOfBirth: applicant.dateOfBirth,
      accessibilityNeeds: applicant.accessibilityNeeds,
      districtPreferences: preferences,
      photoObjectKey: applicant.photoObjectKey ?? null,
      submittedAt: applicant.createdAt.toISOString(),
    },
  };
}

const applicantRoutes = Router();

applicantRoutes.get("/", async (req, res) => {
  if (!requireStaff(req, res)) {
    return;
  }

  try {
    const rows = await db
      .select({
        id: applicants.id,
        candidateId: applicants.candidateId,
        applicationId: applicants.applicationId,
        applicationNumber: applicants.applicationNumber,
        fullName: applicants.fullName,
        email: applicants.email,
        mobile: applicants.mobile,
        dateOfBirth: applicants.dateOfBirth,
        accessibilityNeeds: applicants.accessibilityNeeds,
        districtPreferences: applicants.districtPreferences,
        photoObjectKey: applicants.photoObjectKey,
        createdAt: applicants.createdAt,
        paymentStatus: payments.status,
        amountInRupees: payments.amountInRupees,
        hasFullFeeWaiver: payments.hasFullFeeWaiver,
        gatewayPaymentReference: payments.gatewayPaymentReference,
        paidAt: payments.paidAt,
      })
      .from(applicants)
      .leftJoin(payments, eq(payments.applicantId, applicants.id))
      .orderBy(desc(applicants.createdAt))
      .limit(200);

    return res.status(200).json({
      applicants: rows.map((row) => ({
        ...row,
        applicationNumber:
          row.applicationNumber ?? formatApplicationNumber(row.id),
        applicationStatus:
          row.paymentStatus === "paid"
            ? row.districtPreferences?.length === 3
              ? "eligible"
              : "paid_pending_preferences"
            : row.paymentStatus ?? "registered_pending_payment",
      })),
    });
  } catch (error) {
    console.error("Failed to list applicants:", error);
    return res.status(500).json({ message: "Unable to list applicants." });
  }
});

applicantRoutes.post("/", async (req, res) => {
  const parsed = parseApplicantRequest(req.body as unknown);
  if (!parsed.ok) {
    return res.status(400).json({ message: parsed.message });
  }

  const data = parsed.data;
  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();

  try {
    const [existingEmail] = await db
      .select({ id: applicants.id })
      .from(applicants)
      .where(eq(applicants.email, data.email))
      .limit(1);

    if (existingEmail) {
      return res.status(409).json({
        message: "An applicant with this email already exists.",
      });
    }

    const [existingMobile] = await db
      .select({ id: applicants.id })
      .from(applicants)
      .where(eq(applicants.mobile, data.mobile))
      .limit(1);

    if (existingMobile) {
      return res.status(409).json({
        message: "An applicant with this mobile number already exists.",
      });
    }

    const applicant = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(applicants)
        .values({
          fullName: data.fullName,
          email: data.email,
          mobile: data.mobile,
          dateOfBirth: data.dateOfBirth,
          accessibilityNeeds: data.accessibilityNeeds,
          districtPreferences: data.districtPreferences,
          passwordHash: data.password ? hashPassword(data.password) : null,
        })
        .returning();

      if (!inserted) {
        throw new Error("Applicant insert returned no row");
      }

      const applicationNumber = formatApplicationNumber(inserted.id);
      const [withNumber] = await tx
        .update(applicants)
        .set({ applicationNumber })
        .where(eq(applicants.id, inserted.id))
        .returning();

      const finalApplicant = withNumber ?? { ...inserted, applicationNumber };

      if (data.districtPreferences) {
        const event = buildSubmittedEvent(
          finalApplicant,
          data.districtPreferences,
          traceId,
        );
        await tx.insert(outboxEvents).values({
          eventId: event.eventId,
          eventType: event.eventType,
          traceId: event.traceId,
          aggregateId: event.aggregateId,
          event,
        });
      }

      return finalApplicant;
    });

    const accessToken = signToken({
      sub: applicant.candidateId,
      role: "candidate",
      applicantId: applicant.id,
      candidateId: applicant.candidateId,
      email: applicant.email,
    });

    return res.status(201).json({
      ...sanitizeApplicant(applicant),
      applicationStatus: data.districtPreferences
        ? "submitted_pending_payment"
        : "registered_pending_payment",
      accessToken,
    });
  } catch (error) {
    const uniqueConstraint = getUniqueViolationConstraint(error);
    if (uniqueConstraint === "applicants_email_unique") {
      return res.status(409).json({
        message: "An applicant with this email already exists.",
      });
    }
    if (uniqueConstraint === "applicants_mobile_unique") {
      return res.status(409).json({
        message: "An applicant with this mobile number already exists.",
      });
    }

    console.error("Failed to register applicant:", error);
    return res.status(500).json({ message: "Unable to register applicant." });
  }
});

applicantRoutes.get("/:applicantId", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res
      .status(400)
      .json({ message: "applicantId must be a positive integer." });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  try {
    const [row] = await db
      .select({
        id: applicants.id,
        candidateId: applicants.candidateId,
        applicationId: applicants.applicationId,
        applicationNumber: applicants.applicationNumber,
        fullName: applicants.fullName,
        email: applicants.email,
        mobile: applicants.mobile,
        dateOfBirth: applicants.dateOfBirth,
        accessibilityNeeds: applicants.accessibilityNeeds,
        districtPreferences: applicants.districtPreferences,
        photoObjectKey: applicants.photoObjectKey,
        createdAt: applicants.createdAt,
        paymentStatus: payments.status,
        amountInRupees: payments.amountInRupees,
        hasFullFeeWaiver: payments.hasFullFeeWaiver,
        gatewayPaymentReference: payments.gatewayPaymentReference,
        paidAt: payments.paidAt,
      })
      .from(applicants)
      .leftJoin(payments, eq(payments.applicantId, applicants.id))
      .where(eq(applicants.id, applicantId))
      .limit(1);

    if (!row) {
      return res.status(404).json({ message: "Applicant not found." });
    }

    const applicationStatus =
      row.paymentStatus === "paid"
        ? row.districtPreferences?.length === 3
          ? "eligible"
          : "paid_pending_preferences"
        : row.paymentStatus ?? "registered_pending_payment";

    return res.status(200).json({
      ...row,
      applicationNumber:
        row.applicationNumber ?? formatApplicationNumber(row.id),
      applicationStatus,
    });
  } catch (error) {
    console.error("Failed to load applicant:", error);
    return res.status(500).json({ message: "Unable to load applicant." });
  }
});

applicantRoutes.put("/:applicantId", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res
      .status(400)
      .json({ message: "applicantId must be a positive integer." });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  const body = req.body as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res
      .status(400)
      .json({ message: "Request body must be a JSON object." });
  }

  const updates: Partial<typeof applicants.$inferInsert> = {};

  if (body.fullName !== undefined) {
    if (typeof body.fullName !== "string" || body.fullName.trim().length === 0) {
      return res.status(400).json({ message: "fullName cannot be empty." });
    }
    updates.fullName = body.fullName.trim();
  }

  if (body.dateOfBirth !== undefined) {
    const dobCheck = validateDateOfBirth(body.dateOfBirth);
    if (!dobCheck.ok) {
      return res.status(400).json({ message: dobCheck.message });
    }
    updates.dateOfBirth = dobCheck.dob;
  }

  if (body.accessibilityNeeds !== undefined) {
    if (
      typeof body.accessibilityNeeds !== "string" ||
      !allowedAccessibility.has(body.accessibilityNeeds)
    ) {
      return res.status(400).json({
        message:
          "accessibilityNeeds must be one of none, ground_floor, scribe, or both.",
      });
    }
    updates.accessibilityNeeds = body.accessibilityNeeds;
  }

  if (body.districtPreferences !== undefined) {
    const prefs = parseDistrictPreferences(body.districtPreferences);
    if (!prefs) {
      return res.status(400).json({
        message:
          "districtPreferences must contain 3 unique districts with ranks 1, 2, and 3.",
      });
    }
    updates.districtPreferences = prefs;
  }

  if (Object.keys(updates).length === 0) {
    return res
      .status(400)
      .json({ message: "Provide at least one updatable profile field." });
  }

  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();

  try {
    const updated = await db.transaction(async (tx) => {
      const [applicant] = await tx
        .update(applicants)
        .set(updates)
        .where(eq(applicants.id, applicantId))
        .returning();

      if (!applicant) {
        return null;
      }

      if (applicant.districtPreferences?.length === 3) {
        const event = buildSubmittedEvent(
          applicant,
          applicant.districtPreferences,
          traceId,
        );
        await tx.insert(outboxEvents).values({
          eventId: event.eventId,
          eventType: event.eventType,
          traceId: event.traceId,
          aggregateId: event.aggregateId,
          event,
        });
      }

      return applicant;
    });

    if (!updated) {
      return res.status(404).json({ message: "Applicant not found." });
    }

    return res.status(200).json(sanitizeApplicant(updated));
  } catch (error) {
    console.error("Failed to update applicant profile:", error);
    return res
      .status(500)
      .json({ message: "Unable to update applicant profile." });
  }
});

applicantRoutes.put("/:applicantId/preferences", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res
      .status(400)
      .json({ message: "applicantId must be a positive integer." });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  const body = req.body as Record<string, unknown> | null;
  const preferences = parseDistrictPreferences(body?.districtPreferences);
  if (!preferences) {
    return res.status(400).json({
      message:
        "districtPreferences must contain 3 unique districts with ranks 1, 2, and 3.",
    });
  }

  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();

  try {
    const updated = await db.transaction(async (tx) => {
      const [applicant] = await tx
        .update(applicants)
        .set({ districtPreferences: preferences })
        .where(eq(applicants.id, applicantId))
        .returning();

      if (!applicant) {
        return null;
      }

      const event = buildSubmittedEvent(applicant, preferences, traceId);
      await tx.insert(outboxEvents).values({
        eventId: event.eventId,
        eventType: event.eventType,
        traceId: event.traceId,
        aggregateId: event.aggregateId,
        event,
      });

      return applicant;
    });

    if (!updated) {
      return res.status(404).json({ message: "Applicant not found." });
    }

    return res.status(200).json(sanitizeApplicant(updated));
  } catch (error) {
    console.error("Failed to update district preferences:", error);
    return res
      .status(500)
      .json({ message: "Unable to update district preferences." });
  }
});

applicantRoutes.post("/:applicantId/photo", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res
      .status(400)
      .json({ message: "applicantId must be a positive integer." });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  let buffer: Buffer | undefined;
  let contentType: string | undefined;

  if (Buffer.isBuffer(req.body)) {
    buffer = req.body;
    contentType = req.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  } else if (
    typeof req.body === "object" &&
    req.body !== null &&
    !Array.isArray(req.body)
  ) {
    const body = req.body as Record<string, unknown>;
    if (
      typeof body.imageBase64 === "string" &&
      typeof body.contentType === "string"
    ) {
      const cleaned = body.imageBase64.replace(/^data:[^;]+;base64,/, "");
      buffer = Buffer.from(cleaned, "base64");
      contentType = body.contentType.trim().toLowerCase();
    }
  }

  const ext = contentType ? photoExtensions[contentType] : undefined;
  if (!buffer || buffer.length === 0 || !ext || !contentType) {
    return res.status(400).json({
      message: "Provide a non-empty JPEG, PNG, or WebP candidate photo.",
    });
  }

  try {
    const [existing] = await db
      .select()
      .from(applicants)
      .where(eq(applicants.id, applicantId))
      .limit(1);

    if (!existing) {
      return res.status(404).json({ message: "Applicant not found." });
    }

    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const objectKey = `photos/${existing.candidateId}/${sha256}.${ext}`;

    await putCandidatePhoto({
      key: objectKey,
      body: buffer,
      contentType,
      sha256,
    });

    const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();
    const [updated] = await db.transaction(async (tx) => {
      const rows = await tx
        .update(applicants)
        .set({ photoObjectKey: objectKey, photoSha256: sha256 })
        .where(eq(applicants.id, applicantId))
        .returning();

      const row = rows[0];
      if (row && row.districtPreferences?.length === 3) {
        const event = buildSubmittedEvent(row, row.districtPreferences, traceId);
        await tx.insert(outboxEvents).values({
          eventId: event.eventId,
          eventType: event.eventType,
          traceId: event.traceId,
          aggregateId: event.aggregateId,
          event,
        });
      }
      return rows;
    });

    return res.status(200).json({
      applicantId,
      candidateId: existing.candidateId,
      photoObjectKey: updated?.photoObjectKey ?? objectKey,
      photoSha256: sha256,
    });
  } catch (error) {
    console.error("Failed to upload candidate photo:", error);
    return res.status(500).json({ message: "Unable to upload candidate photo." });
  }
});

applicantRoutes.get("/:applicantId/photo", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res
      .status(400)
      .json({ message: "applicantId must be a positive integer." });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  try {
    const [applicant] = await db
      .select({ photoObjectKey: applicants.photoObjectKey })
      .from(applicants)
      .where(eq(applicants.id, applicantId))
      .limit(1);

    if (!applicant) {
      return res.status(404).json({ message: "Applicant not found." });
    }
    if (!applicant.photoObjectKey) {
      return res.status(404).json({ message: "Candidate photo not uploaded." });
    }

    const file = await getCandidatePhoto(applicant.photoObjectKey);
    res.setHeader("Content-Type", file.contentType);
    return res.status(200).send(file.buffer);
  } catch (error) {
    console.error("Failed to fetch candidate photo:", error);
    return res.status(500).json({ message: "Unable to fetch candidate photo." });
  }
});

export default applicantRoutes;
