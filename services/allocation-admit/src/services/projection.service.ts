import { eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { PermanentAllocationEventError } from "../errors";
import {
  parseApplicationSubmittedEvent,
  parseFeePaymentConfirmedEvent,
} from "../events";
import {
  candidateProjections,
  districts,
  inboxEvents,
  type DistrictPreference,
} from "../schema";

async function assertValidDistrictReferences(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  preferences: DistrictPreference[],
): Promise<void> {
  if (preferences.length === 0) {
    return;
  }
  const ids = preferences.map((p) => p.districtId);
  const found = await tx
    .select({ id: districts.id })
    .from(districts)
    .where(inArray(districts.id, ids));

  if (found.length !== new Set(ids).size) {
    throw new PermanentAllocationEventError(
      "District preferences reference an unknown district ID.",
    );
  }
}

export async function processApplicationSubmittedEvent(
  value: unknown,
): Promise<{ duplicate: boolean; status: string }> {
  const event = parseApplicationSubmittedEvent(value);
  const payload = event.payload;
  const eventTime = new Date(event.occurredAt);

  return db.transaction(async (tx) => {
    const [received] = await tx
      .insert(inboxEvents)
      .values({
        eventId: event.eventId,
        eventType: event.eventType,
        traceId: event.traceId,
      })
      .onConflictDoNothing()
      .returning({ eventId: inboxEvents.eventId });

    if (!received) {
      return { duplicate: true, status: "duplicate" };
    }

    await assertValidDistrictReferences(tx, payload.districtPreferences);

    const [existing] = await tx
      .select()
      .from(candidateProjections)
      .where(eq(candidateProjections.candidateId, payload.candidateId))
      .for("update")
      .limit(1);

    const nextStatus = existing?.paymentConfirmed ? "eligible" : "pending_payment";

    if (!existing) {
      await tx.insert(candidateProjections).values({
        candidateId: payload.candidateId,
        applicationId: payload.applicationId,
        applicantId: payload.applicantId,
        applicationNumber: payload.applicationNumber ?? null,
        fullName: payload.fullName,
        dateOfBirth: payload.dateOfBirth,
        status: "pending_payment",
        paymentConfirmed: false,
        accessibilityNeeds: payload.accessibilityNeeds,
        preferences: payload.districtPreferences,
        photoObjectKey: payload.photoObjectKey ?? null,
        applicationTime: new Date(payload.submittedAt),
        updatedAt: eventTime,
      });
      return { duplicate: false, status: "pending_payment" };
    }

    if (eventTime < existing.updatedAt && existing.preferences.length === 3) {
      return { duplicate: false, status: existing.status };
    }

    await tx
      .update(candidateProjections)
      .set({
        applicantId: payload.applicantId,
        applicationNumber: payload.applicationNumber ?? existing.applicationNumber,
        fullName: payload.fullName,
        dateOfBirth: payload.dateOfBirth,
        accessibilityNeeds: payload.accessibilityNeeds,
        preferences: payload.districtPreferences,
        photoObjectKey: payload.photoObjectKey ?? existing.photoObjectKey,
        status: nextStatus,
        updatedAt: eventTime,
      })
      .where(eq(candidateProjections.candidateId, payload.candidateId));

    return { duplicate: false, status: nextStatus };
  });
}

export async function processFeePaymentConfirmedEvent(
  value: unknown,
): Promise<{ duplicate: boolean; status: string }> {
  const event = parseFeePaymentConfirmedEvent(value);
  const payload = event.payload;
  const eventTime = new Date(event.occurredAt);

  return db.transaction(async (tx) => {
    const [received] = await tx
      .insert(inboxEvents)
      .values({
        eventId: event.eventId,
        eventType: event.eventType,
        traceId: event.traceId,
      })
      .onConflictDoNothing()
      .returning({ eventId: inboxEvents.eventId });

    if (!received) {
      return { duplicate: true, status: "duplicate" };
    }

    if (payload.districtPreferences) {
      await assertValidDistrictReferences(tx, payload.districtPreferences);
    }

    const [existing] = await tx
      .select()
      .from(candidateProjections)
      .where(eq(candidateProjections.candidateId, payload.candidateId))
      .for("update")
      .limit(1);

    const resolvedPreferences: DistrictPreference[] =
      existing && existing.preferences.length === 3 && existing.updatedAt > eventTime
        ? existing.preferences
        : (payload.districtPreferences ?? existing?.preferences ?? []);
    const hasThreePrefs = resolvedPreferences.length === 3;
    const nextStatus = hasThreePrefs ? "eligible" : "pending_preferences";

    if (!existing) {
      await tx.insert(candidateProjections).values({
        candidateId: payload.candidateId,
        applicationId: payload.applicationId,
        applicantId: payload.applicantId,
        applicationNumber: payload.applicationNumber ?? null,
        fullName: payload.fullName,
        dateOfBirth: payload.dateOfBirth,
        status: nextStatus,
        paymentConfirmed: true,
        accessibilityNeeds: payload.accessibilityNeeds,
        preferences: resolvedPreferences,
        applicationTime: new Date(payload.submittedAt),
        updatedAt: eventTime,
      });
      return { duplicate: false, status: nextStatus };
    }

    await tx
      .update(candidateProjections)
      .set({
        applicantId: payload.applicantId,
        applicationNumber: payload.applicationNumber ?? existing.applicationNumber,
        fullName: payload.fullName,
        dateOfBirth: payload.dateOfBirth,
        accessibilityNeeds: payload.accessibilityNeeds,
        preferences: resolvedPreferences,
        paymentConfirmed: true,
        status: nextStatus,
        updatedAt: eventTime > existing.updatedAt ? eventTime : existing.updatedAt,
      })
      .where(eq(candidateProjections.candidateId, payload.candidateId));

    return { duplicate: false, status: nextStatus };
  });
}
