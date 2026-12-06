import { randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { Router } from "express";
import { getAuthClaims, isStaffRole, requireApplicantAccess, requireStaff } from "../auth";
import { db } from "../db";
import type { FeePaymentConfirmedEvent } from "../events";
import {
  applicants,
  objections,
  outboxEvents,
  payments,
  paymentTransactions,
  refunds,
} from "../schema";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type CreatePaymentRequest = {
  applicantId: number;
  hasFullFeeWaiver: boolean;
};

type PaymentCallbackRequest = {
  applicantId: number;
  gatewayPaymentReference: string;
  outcome?: "paid" | "failed";
};

function isApplicantId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 2_147_483_647
  );
}

function parsePositiveApplicantId(value: string): number | null {
  const applicantId = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !isApplicantId(applicantId)) {
    return null;
  }
  return applicantId;
}

function isCreatePaymentRequest(value: unknown): value is CreatePaymentRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const body = value as Record<string, unknown>;

  return (
    isApplicantId(body.applicantId) &&
    typeof body.hasFullFeeWaiver === "boolean"
  );
}

function isPaymentCallbackRequest(
  value: unknown,
): value is PaymentCallbackRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const body = value as Record<string, unknown>;
  const validOutcome =
    body.outcome === undefined ||
    body.outcome === "paid" ||
    body.outcome === "failed";

  return (
    isApplicantId(body.applicantId) &&
    typeof body.gatewayPaymentReference === "string" &&
    body.gatewayPaymentReference.trim().length > 0 &&
    validOutcome
  );
}

function getUniqueConstraint(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  if ("code" in error && error.code === "23505") {
    return "constraint" in error && typeof error.constraint === "string"
      ? error.constraint
      : "unique";
  }

  return "cause" in error ? getUniqueConstraint(error.cause) : undefined;
}

function buildPaymentConfirmedEvent(input: {
  applicant: typeof applicants.$inferSelect;
  payment: typeof payments.$inferSelect;
  gatewayPaymentReference: string;
  paidAt: Date;
  traceId: string;
}): FeePaymentConfirmedEvent {
  return {
    eventId: randomUUID(),
    eventType: "fee.payment-confirmed",
    schemaVersion: 1,
    traceId: input.traceId,
    aggregateId: input.applicant.applicationId,
    occurredAt: input.paidAt.toISOString(),
    payload: {
      applicantId: input.applicant.id,
      candidateId: input.applicant.candidateId,
      applicationId: input.applicant.applicationId,
      applicationNumber:
        input.applicant.applicationNumber ??
        `PH2026-${String(input.applicant.id).padStart(6, "0")}`,
      fullName: input.applicant.fullName,
      dateOfBirth: input.applicant.dateOfBirth,
      accessibilityNeeds: input.applicant.accessibilityNeeds,
      districtPreferences: input.applicant.districtPreferences,
      hasFullFeeWaiver: input.payment.hasFullFeeWaiver,
      amountInRupees: input.payment.amountInRupees,
      gatewayPaymentReference: input.gatewayPaymentReference,
      paidAt: input.paidAt.toISOString(),
      submittedAt: input.applicant.createdAt.toISOString(),
    },
  };
}

async function processPaymentCallback(input: {
  applicantId: number;
  reference: string;
  outcome: "paid" | "failed";
  traceId: string;
}) {
  return db.transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.applicantId, input.applicantId))
      .limit(1)
      .for("update");

    if (!payment) {
      return { status: "not-found" as const };
    }

    if (payment.status === "paid") {
      if (
        input.outcome === "paid" &&
        payment.gatewayPaymentReference === input.reference
      ) {
        return { status: "already-processed" as const, payment };
      }
      return { status: "different-reference" as const };
    }

    if (payment.status === "failed") {
      if (
        input.outcome === "failed" &&
        payment.gatewayPaymentReference === input.reference
      ) {
        return { status: "already-failed" as const, payment };
      }
      return { status: "not-pending" as const };
    }

    if (input.outcome === "failed") {
      const [failedPayment] = await tx
        .update(payments)
        .set({
          status: "failed",
          gatewayPaymentReference: input.reference,
        })
        .where(eq(payments.id, payment.id))
        .returning();

      if (!failedPayment) {
        throw new Error("Payment update returned no row");
      }

      await tx.insert(paymentTransactions).values({
        applicantId: input.applicantId,
        paymentId: failedPayment.id,
        eventType: "callback_failed",
        status: "failed",
        amountInRupees: failedPayment.amountInRupees,
        gatewayReference: input.reference,
        notes: "Payment gateway reported failure.",
        traceId: input.traceId,
      });

      return { status: "marked-failed" as const, payment: failedPayment };
    }

    const paidAt = new Date();
    const [updatedPayment] = await tx
      .update(payments)
      .set({
        status: "paid",
        gatewayPaymentReference: input.reference,
        paidAt,
      })
      .where(eq(payments.id, payment.id))
      .returning();

    if (!updatedPayment) {
      throw new Error("Payment update returned no row");
    }

    const [applicant] = await tx
      .select()
      .from(applicants)
      .where(eq(applicants.id, input.applicantId))
      .limit(1);

    if (!applicant) {
      throw new Error("Applicant missing for payment");
    }

    await tx.insert(paymentTransactions).values({
      applicantId: input.applicantId,
      paymentId: updatedPayment.id,
      eventType: "callback_paid",
      status: "paid",
      amountInRupees: updatedPayment.amountInRupees,
      gatewayReference: input.reference,
      notes: "Payment confirmed via gateway callback.",
      traceId: input.traceId,
    });

    const event = buildPaymentConfirmedEvent({
      applicant,
      payment: updatedPayment,
      gatewayPaymentReference: input.reference,
      paidAt,
      traceId: input.traceId,
    });

    await tx.insert(outboxEvents).values({
      eventId: event.eventId,
      eventType: event.eventType,
      traceId: event.traceId,
      aggregateId: event.aggregateId,
      event,
      occurredAt: paidAt,
    });

    return { status: "processed" as const, payment: updatedPayment };
  });
}

const paymentRoutes = Router();

paymentRoutes.get("/", async (req, res) => {
  if (!requireStaff(req, res)) {
    return;
  }

  try {
    const rows = await db
      .select({
        id: payments.id,
        applicantId: payments.applicantId,
        candidateId: applicants.candidateId,
        applicantName: applicants.fullName,
        email: applicants.email,
        amountInRupees: payments.amountInRupees,
        status: payments.status,
        gatewayPaymentReference: payments.gatewayPaymentReference,
        hasFullFeeWaiver: payments.hasFullFeeWaiver,
        paidAt: payments.paidAt,
        createdAt: payments.createdAt,
        refundStatus: refunds.status,
        refundAmount: refunds.amountInRupees,
        refundReference: refunds.refundReference,
      })
      .from(payments)
      .innerJoin(applicants, eq(applicants.id, payments.applicantId))
      .leftJoin(refunds, eq(refunds.paymentId, payments.id))
      .orderBy(desc(payments.createdAt))
      .limit(200);

    return res.status(200).json({ payments: rows });
  } catch (error) {
    console.error("Failed to list payments:", error);
    return res.status(500).json({ message: "Unable to list payments." });
  }
});

paymentRoutes.get("/objections", async (req, res) => {
  const applicantIdParam = req.query.applicantId;
  if (typeof applicantIdParam === "string" && applicantIdParam.length > 0) {
    const applicantId = parsePositiveApplicantId(applicantIdParam);
    if (!applicantId) {
      return res
        .status(400)
        .json({ message: "applicantId query parameter must be a positive integer." });
    }
    if (!requireApplicantAccess(res, applicantId)) {
      return;
    }

    try {
      const rows = await db
        .select({
          id: objections.id,
          applicantId: objections.applicantId,
          paymentId: objections.paymentId,
          objectionType: objections.objectionType,
          reason: objections.reason,
          status: objections.status,
          resolutionNotes: objections.resolutionNotes,
          resolvedAt: objections.resolvedAt,
          createdAt: objections.createdAt,
          refundId: refunds.id,
          refundReference: refunds.refundReference,
          refundAmountInRupees: refunds.amountInRupees,
        })
        .from(objections)
        .leftJoin(refunds, eq(refunds.objectionId, objections.id))
        .where(eq(objections.applicantId, applicantId))
        .orderBy(desc(objections.createdAt));
      return res.status(200).json({ objections: rows });
    } catch (error) {
      console.error("Failed to list applicant objections:", error);
      return res.status(500).json({ message: "Unable to list objections." });
    }
  }

  if (!requireStaff(req, res)) {
    return;
  }

  try {
    const rows = await db
      .select({
        id: objections.id,
        applicantId: objections.applicantId,
        applicantName: applicants.fullName,
        paymentId: objections.paymentId,
        objectionType: objections.objectionType,
        reason: objections.reason,
        status: objections.status,
        resolutionNotes: objections.resolutionNotes,
        resolvedAt: objections.resolvedAt,
        createdAt: objections.createdAt,
        refundId: refunds.id,
        refundReference: refunds.refundReference,
        refundAmountInRupees: refunds.amountInRupees,
      })
      .from(objections)
      .innerJoin(applicants, eq(applicants.id, objections.applicantId))
      .leftJoin(refunds, eq(refunds.objectionId, objections.id))
      .orderBy(desc(objections.createdAt))
      .limit(200);
    return res.status(200).json({ objections: rows });
  } catch (error) {
    console.error("Failed to list objections:", error);
    return res.status(500).json({ message: "Unable to list objections." });
  }
});

paymentRoutes.post("/objections", async (req, res) => {
  const body = req.body as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ message: "Request body must be a JSON object." });
  }

  if (
    !isApplicantId(body.applicantId) ||
    typeof body.reason !== "string" ||
    body.reason.trim().length === 0
  ) {
    return res.status(400).json({
      message: "applicantId (positive integer) and reason are required.",
    });
  }

  const objectionType =
    body.objectionType === "duplicate_charge" ||
    body.objectionType === "answer_key" ||
    body.objectionType === "fee_dispute"
      ? body.objectionType
      : "fee_dispute";

  if (!requireApplicantAccess(res, body.applicantId)) {
    return;
  }

  try {
    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.applicantId, body.applicantId))
      .limit(1);

    if (!payment || payment.status !== "paid") {
      return res.status(409).json({
        message: "An objection requiring a refund can only be filed for a paid payment.",
      });
    }
    if (payment.hasFullFeeWaiver || payment.amountInRupees <= 0) {
      return res.status(409).json({
        message: "Fee-waived applications (₹0) are not eligible for a fee refund.",
      });
    }

    const [created] = await db
      .insert(objections)
      .values({
        applicantId: body.applicantId,
        paymentId: payment.id,
        objectionType,
        reason: body.reason.trim(),
      })
      .returning();

    return res.status(201).json(created);
  } catch (error) {
    console.error("Failed to create objection:", error);
    return res.status(500).json({ message: "Unable to create objection." });
  }
});

paymentRoutes.post("/objections/:objectionId/resolve", async (req, res) => {
  if (!requireStaff(req, res)) {
    return;
  }

  const { objectionId } = req.params;
  if (!uuidPattern.test(objectionId)) {
    return res.status(400).json({ message: "objectionId must be a valid UUID." });
  }

  const body = req.body as Record<string, unknown> | null;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    (body.decision !== "upheld" && body.decision !== "rejected")
  ) {
    return res.status(400).json({
      message: "decision must be 'upheld' or 'rejected'.",
    });
  }

  const decision = body.decision;
  const notes =
    typeof body.notes === "string" && body.notes.trim().length > 0
      ? body.notes.trim()
      : null;
  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();

  try {
    const result = await db.transaction(async (tx) => {
      const [objection] = await tx
        .select()
        .from(objections)
        .where(eq(objections.id, objectionId))
        .for("update")
        .limit(1);

      if (!objection) {
        return { kind: "not-found" as const };
      }

      if (objection.status !== "open") {
        if (objection.status === decision) {
          const [existingRefund] = await tx
            .select()
            .from(refunds)
            .where(eq(refunds.paymentId, objection.paymentId))
            .limit(1);
          return {
            kind: "already-resolved" as const,
            objection,
            refund: existingRefund ?? null,
          };
        }
        return { kind: "conflict" as const };
      }

      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, objection.paymentId))
        .for("update")
        .limit(1);

      if (!payment || payment.status !== "paid" || payment.amountInRupees <= 0) {
        return { kind: "ineligible-payment" as const };
      }

      const now = new Date();
      const [updatedObjection] = await tx
        .update(objections)
        .set({
          status: decision,
          resolutionNotes: notes,
          resolvedAt: now,
        })
        .where(eq(objections.id, objection.id))
        .returning();

      if (decision === "rejected") {
        return {
          kind: "resolved" as const,
          objection: updatedObjection,
          refund: null,
        };
      }

      const [existingRefund] = await tx
        .select()
        .from(refunds)
        .where(eq(refunds.paymentId, payment.id))
        .limit(1);

      if (existingRefund) {
        return {
          kind: "resolved" as const,
          objection: updatedObjection,
          refund: existingRefund,
        };
      }

      const refundReference = `RFND-${payment.id}-${objection.id.slice(0, 8).toUpperCase()}`;
      const [createdRefund] = await tx
        .insert(refunds)
        .values({
          objectionId: objection.id,
          paymentId: payment.id,
          applicantId: objection.applicantId,
          amountInRupees: payment.amountInRupees,
          refundReference,
          status: "refunded",
        })
        .onConflictDoNothing()
        .returning();

      const finalRefund =
        createdRefund ??
        (
          await tx
            .select()
            .from(refunds)
            .where(eq(refunds.paymentId, payment.id))
            .limit(1)
        )[0] ??
        null;

      if (createdRefund) {
        await tx.insert(paymentTransactions).values({
          applicantId: objection.applicantId,
          paymentId: payment.id,
          eventType: "refund_issued",
          status: "refunded",
          amountInRupees: createdRefund.amountInRupees,
          gatewayReference: createdRefund.refundReference,
          notes: `Upheld objection ${objection.id}: ${notes ?? objection.reason}`,
          traceId,
        });
      }

      return {
        kind: "resolved" as const,
        objection: updatedObjection,
        refund: finalRefund,
      };
    });

    if (result.kind === "not-found") {
      return res.status(404).json({ message: "Objection not found." });
    }
    if (result.kind === "conflict") {
      return res.status(409).json({
        message: "Objection was already resolved with a different decision.",
      });
    }
    if (result.kind === "ineligible-payment") {
      return res.status(409).json({
        message: "Payment is not eligible for refund.",
      });
    }

    return res.status(200).json({
      objection: result.objection,
      refund: result.refund,
      idempotentReplay: result.kind === "already-resolved",
    });
  } catch (error) {
    console.error("Failed to resolve objection:", error);
    return res.status(500).json({ message: "Unable to resolve objection." });
  }
});

paymentRoutes.post("/simulate-gateway", async (req, res) => {
  const body = req.body as Record<string, unknown> | null;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !isApplicantId(body.applicantId)
  ) {
    return res.status(400).json({
      message: "applicantId must be a positive integer.",
      simulated: true,
    });
  }

  if (!requireApplicantAccess(res, body.applicantId)) {
    return;
  }

  const scenario =
    typeof body.scenario === "string" ? body.scenario : "success";
  const reference =
    typeof body.gatewayPaymentReference === "string" &&
    body.gatewayPaymentReference.trim().length > 0
      ? body.gatewayPaymentReference.trim()
      : `SIM-GW-${body.applicantId}-${randomUUID().slice(0, 8)}`;
  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();

  if (scenario === "timeout") {
    return res.status(202).json({
      simulated: true,
      note: "Local gateway simulator: simulated gateway timeout; payment remains pending.",
      scenario: "timeout",
      applicantId: body.applicantId,
      gatewayPaymentReference: reference,
    });
  }

  if (scenario === "failure") {
    const result = await processPaymentCallback({
      applicantId: body.applicantId,
      reference,
      outcome: "failed",
      traceId,
    });
    if (result.status === "not-found") {
      return res.status(404).json({ simulated: true, message: "Payment not found." });
    }
    if (result.status === "different-reference" || result.status === "not-pending") {
      return res.status(409).json({
        simulated: true,
        message: "Payment is already in a terminal state.",
      });
    }
    return res.status(200).json({
      simulated: true,
      note: "Local gateway simulator: simulated failed payment callback.",
      scenario: "failure",
      payment: result.payment,
    });
  }

  if (scenario === "duplicate") {
    const first = await processPaymentCallback({
      applicantId: body.applicantId,
      reference,
      outcome: "paid",
      traceId,
    });
    if (first.status === "not-found") {
      return res.status(404).json({ simulated: true, message: "Payment not found." });
    }
    if (first.status === "different-reference" || first.status === "not-pending") {
      return res.status(409).json({
        simulated: true,
        message: "Payment is already paid with a different reference or not pending.",
      });
    }
    const second = await processPaymentCallback({
      applicantId: body.applicantId,
      reference,
      outcome: "paid",
      traceId,
    });
    return res.status(200).json({
      simulated: true,
      note: "Local gateway simulator: replayed identical success callback twice idempotently.",
      scenario: "duplicate",
      firstStatus: first.status,
      secondStatus: second.status,
      gatewayPaymentReference: reference,
    });
  }

  const outcome = await processPaymentCallback({
    applicantId: body.applicantId,
    reference,
    outcome: "paid",
    traceId,
  });
  if (outcome.status === "not-found") {
    return res.status(404).json({ simulated: true, message: "Payment not found." });
  }
  if (outcome.status === "different-reference" || outcome.status === "not-pending") {
    return res.status(409).json({
      simulated: true,
      message: "Payment is already paid with a different reference or not pending.",
    });
  }
  return res.status(200).json({
    simulated: true,
    note: "Local gateway simulator: payment marked as paid.",
    scenario,
    status: outcome.status,
    payment: outcome.payment,
  });
});

paymentRoutes.post("/", async (req, res) => {
  const body: unknown = req.body;

  if (!isCreatePaymentRequest(body)) {
    return res.status(400).json({
      message:
        "applicantId must be a positive integer and hasFullFeeWaiver must be a boolean.",
    });
  }

  if (!requireApplicantAccess(res, body.applicantId)) {
    return;
  }

  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();

  try {
    const outcome = await db.transaction(async (tx) => {
      const [applicant] = await tx
        .select()
        .from(applicants)
        .where(eq(applicants.id, body.applicantId))
        .limit(1);

      if (!applicant) {
        return { kind: "applicant-not-found" as const };
      }

      const [existingPayment] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.applicantId, body.applicantId))
        .limit(1);

      if (existingPayment) {
        return { kind: "already-exists" as const };
      }

      const now = new Date();
      const waiverRef = body.hasFullFeeWaiver ? `WAIVER-${applicant.id}` : null;
      const [payment] = await tx
        .insert(payments)
        .values({
          applicantId: body.applicantId,
          amountInRupees: body.hasFullFeeWaiver ? 0 : 500,
          status: body.hasFullFeeWaiver ? "paid" : "pending",
          gatewayPaymentReference: waiverRef,
          hasFullFeeWaiver: body.hasFullFeeWaiver,
          paidAt: body.hasFullFeeWaiver ? now : null,
        })
        .returning();

      if (!payment) {
        throw new Error("Payment insert returned no row");
      }

      await tx.insert(paymentTransactions).values({
        applicantId: body.applicantId,
        paymentId: payment.id,
        eventType: body.hasFullFeeWaiver ? "waiver_applied" : "created",
        status: payment.status,
        amountInRupees: payment.amountInRupees,
        gatewayReference: waiverRef,
        notes: body.hasFullFeeWaiver
          ? "Full fee waiver applied (₹0)."
          : "₹500 examination fee payment initiated.",
        traceId,
      });

      if (body.hasFullFeeWaiver && waiverRef) {
        const event = buildPaymentConfirmedEvent({
          applicant,
          payment,
          gatewayPaymentReference: waiverRef,
          paidAt: now,
          traceId,
        });
        await tx.insert(outboxEvents).values({
          eventId: event.eventId,
          eventType: event.eventType,
          traceId: event.traceId,
          aggregateId: event.aggregateId,
          event,
          occurredAt: now,
        });
      }

      return { kind: "created" as const, payment };
    });

    if (outcome.kind === "applicant-not-found") {
      return res.status(404).json({ message: "Applicant not found." });
    }
    if (outcome.kind === "already-exists") {
      return res.status(409).json({
        message: "A payment record already exists for this applicant.",
      });
    }

    return res.status(201).json(outcome.payment);
  } catch (error) {
    if (getUniqueConstraint(error)) {
      return res.status(409).json({
        message: "A payment record already exists for this applicant.",
      });
    }

    console.error("Failed to create payment:", error);
    return res.status(500).json({ message: "Unable to create payment." });
  }
});

paymentRoutes.post("/callback", async (req, res) => {
  const body: unknown = req.body;

  if (!isPaymentCallbackRequest(body)) {
    return res.status(400).json({
      message:
        "applicantId must be a positive integer and gatewayPaymentReference must be a non-empty string.",
    });
  }

  const claims = getAuthClaims(res);
  if (claims && !isStaffRole(claims.role) && claims.applicantId !== body.applicantId) {
    return res.status(403).json({
      message: "Candidates cannot trigger callbacks for another applicant.",
    });
  }

  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();
  const reference = body.gatewayPaymentReference.trim();
  const outcome = body.outcome ?? "paid";

  try {
    const result = await processPaymentCallback({
      applicantId: body.applicantId,
      reference,
      outcome,
      traceId,
    });

    if (result.status === "not-found") {
      return res.status(404).json({ message: "Payment not found." });
    }

    if (result.status === "already-processed") {
      return res.status(200).json({
        message: "Payment callback was already processed.",
      });
    }

    if (result.status === "already-failed") {
      return res.status(200).json({
        message: "Failed payment callback was already recorded.",
      });
    }

    if (result.status === "different-reference") {
      return res.status(409).json({
        message:
          "Payment is already paid with a different gateway payment reference.",
      });
    }

    if (result.status === "not-pending") {
      return res.status(409).json({
        message: "Payment is not pending and cannot be updated directly.",
      });
    }

    if (result.status === "marked-failed") {
      return res.status(200).json({ message: "Payment marked as failed." });
    }

    return res.status(200).json({ message: "Payment marked as paid." });
  } catch (error) {
    console.error("Failed to process payment callback:", error);
    return res.status(500).json({ message: "Unable to process payment callback." });
  }
});

paymentRoutes.post("/:applicantId/retry", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res.status(400).json({ message: "applicantId must be a positive integer." });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  const traceId = (res.locals.traceId as string | undefined) ?? randomUUID();

  try {
    const outcome = await db.transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.applicantId, applicantId))
        .for("update")
        .limit(1);

      if (!payment) {
        return { kind: "not-found" as const };
      }
      if (payment.status === "paid") {
        return { kind: "already-paid" as const };
      }
      if (payment.status === "pending") {
        return { kind: "already-pending" as const, payment };
      }

      const [updated] = await tx
        .update(payments)
        .set({ status: "pending", gatewayPaymentReference: null })
        .where(and(eq(payments.id, payment.id), eq(payments.status, "failed")))
        .returning();

      if (!updated) {
        return { kind: "already-paid" as const };
      }

      await tx.insert(paymentTransactions).values({
        applicantId,
        paymentId: updated.id,
        eventType: "retry_initiated",
        status: "pending",
        amountInRupees: updated.amountInRupees,
        gatewayReference: null,
        notes: "Retrying previously failed ₹500 payment.",
        traceId,
      });

      return { kind: "reopened" as const, payment: updated };
    });

    if (outcome.kind === "not-found") {
      return res.status(404).json({ message: "Payment not found." });
    }
    if (outcome.kind === "already-paid") {
      return res.status(409).json({
        message: "Payment is already paid and cannot be retried.",
      });
    }
    return res.status(200).json(outcome.payment);
  } catch (error) {
    console.error("Failed to retry payment:", error);
    return res.status(500).json({ message: "Unable to retry payment." });
  }
});

paymentRoutes.get("/:applicantId/history", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res.status(400).json({ message: "applicantId must be a positive integer." });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  try {
    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.applicantId, applicantId))
      .limit(1);

    if (!payment) {
      return res.status(404).json({
        message: "Payment not found for this applicant.",
      });
    }

    const [transactions, applicantObjections, applicantRefunds] =
      await Promise.all([
        db
          .select()
          .from(paymentTransactions)
          .where(eq(paymentTransactions.applicantId, applicantId))
          .orderBy(asc(paymentTransactions.createdAt)),
        db
          .select()
          .from(objections)
          .where(eq(objections.applicantId, applicantId))
          .orderBy(desc(objections.createdAt)),
        db
          .select()
          .from(refunds)
          .where(eq(refunds.applicantId, applicantId))
          .orderBy(desc(refunds.createdAt)),
      ]);

    return res.status(200).json({
      payment,
      transactions,
      objections: applicantObjections,
      refunds: applicantRefunds,
    });
  } catch (error) {
    console.error("Failed to load payment history:", error);
    return res.status(500).json({ message: "Unable to load payment history." });
  }
});

paymentRoutes.get("/:applicantId", async (req, res) => {
  const applicantId = parsePositiveApplicantId(req.params.applicantId);
  if (!applicantId) {
    return res.status(400).json({
      message: "applicantId must be a positive integer.",
    });
  }

  if (!requireApplicantAccess(res, applicantId)) {
    return;
  }

  try {
    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.applicantId, applicantId))
      .limit(1);

    if (!payment) {
      return res.status(404).json({
        message: "Payment not found for this applicant.",
      });
    }

    const [refund] = await db
      .select()
      .from(refunds)
      .where(eq(refunds.paymentId, payment.id))
      .limit(1);

    return res.status(200).json({
      ...payment,
      refund: refund ?? null,
    });
  } catch (error) {
    console.error("Failed to retrieve payment:", error);
    return res.status(500).json({ message: "Unable to retrieve payment." });
  }
});

export default paymentRoutes;
