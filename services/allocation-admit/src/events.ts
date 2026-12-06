import { PermanentAllocationEventError } from "./errors";
import type { DistrictPreference } from "./schema";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ApplicationSubmittedEvent = {
  eventId: string;
  eventType: "application.submitted";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    applicantId: number;
    candidateId: string;
    applicationId: string;
    applicationNumber?: string | null;
    fullName: string;
    dateOfBirth: string;
    accessibilityNeeds: string;
    districtPreferences: DistrictPreference[];
    photoObjectKey?: string | null;
    submittedAt: string;
  };
};

export type FeePaymentConfirmedEvent = {
  eventId: string;
  eventType: "fee.payment-confirmed";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    applicantId: number;
    candidateId: string;
    applicationId: string;
    applicationNumber?: string | null;
    fullName: string;
    dateOfBirth: string;
    accessibilityNeeds: string;
    districtPreferences: DistrictPreference[] | null;
    hasFullFeeWaiver: boolean;
    amountInRupees: number;
    gatewayPaymentReference: string;
    paidAt: string;
    submittedAt: string;
  };
};

export type AdmitCardInvalidatedEvent = {
  eventId: string;
  eventType: "admit-card.invalidated";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    admitCardId: string;
    candidateId: string;
    allocationId: string;
    version: number;
    reason: string;
  };
};

export type AdmitCardGenerateRequestedEvent = {
  eventId: string;
  eventType: "admit-card.generate-requested";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    admitCardId: string;
    candidateId: string;
    allocationId: string;
    runId: string | null;
    version: number;
    priority: boolean;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validatePreferencesArray(
  value: unknown,
): DistrictPreference[] | null {
  if (!Array.isArray(value) || value.length !== 3) {
    return null;
  }
  const parsed: DistrictPreference[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isUuid(item.districtId) ||
      typeof item.rank !== "number" ||
      !Number.isInteger(item.rank) ||
      item.rank < 1 ||
      item.rank > 3
    ) {
      return null;
    }
    parsed.push({ districtId: item.districtId, rank: item.rank });
  }
  if (
    new Set(parsed.map((p) => p.rank)).size !== 3 ||
    new Set(parsed.map((p) => p.districtId)).size !== 3
  ) {
    return null;
  }
  return parsed.sort((a, b) => a.rank - b.rank);
}

function assertBaseEnvelope(
  value: unknown,
  expectedType: string,
): Record<string, unknown> {
  if (!isRecord(value) || !isRecord(value.payload)) {
    throw new PermanentAllocationEventError(`${expectedType} event must be an object.`);
  }
  if (
    value.eventType !== expectedType ||
    value.schemaVersion !== 1 ||
    !isUuid(value.eventId) ||
    !isUuid(value.traceId) ||
    !isUuid(value.aggregateId) ||
    typeof value.occurredAt !== "string" ||
    Number.isNaN(Date.parse(value.occurredAt))
  ) {
    throw new PermanentAllocationEventError(
      `${expectedType} event envelope is invalid.`,
    );
  }
  return value;
}

export function parseApplicationSubmittedEvent(
  value: unknown,
): ApplicationSubmittedEvent {
  const event = assertBaseEnvelope(value, "application.submitted");
  const payload = event.payload as Record<string, unknown>;
  const prefs = validatePreferencesArray(payload.districtPreferences);

  if (
    typeof payload.applicantId !== "number" ||
    !Number.isInteger(payload.applicantId) ||
    payload.applicantId <= 0 ||
    !isUuid(payload.candidateId) ||
    !isUuid(payload.applicationId) ||
    typeof payload.fullName !== "string" ||
    payload.fullName.trim().length === 0 ||
    !isDateOnly(payload.dateOfBirth) ||
    typeof payload.accessibilityNeeds !== "string" ||
    !prefs ||
    typeof payload.submittedAt !== "string" ||
    Number.isNaN(Date.parse(payload.submittedAt))
  ) {
    throw new PermanentAllocationEventError(
      "application.submitted event payload is invalid.",
    );
  }

  return {
    ...(event as ApplicationSubmittedEvent),
    payload: {
      applicantId: payload.applicantId,
      candidateId: payload.candidateId,
      applicationId: payload.applicationId,
      applicationNumber:
        typeof payload.applicationNumber === "string"
          ? payload.applicationNumber
          : null,
      fullName: payload.fullName.trim(),
      dateOfBirth: payload.dateOfBirth,
      accessibilityNeeds: payload.accessibilityNeeds,
      districtPreferences: prefs,
      photoObjectKey:
        typeof payload.photoObjectKey === "string"
          ? payload.photoObjectKey
          : null,
      submittedAt: payload.submittedAt,
    },
  };
}

export function parseFeePaymentConfirmedEvent(
  value: unknown,
): FeePaymentConfirmedEvent {
  const event = assertBaseEnvelope(value, "fee.payment-confirmed");
  const payload = event.payload as Record<string, unknown>;

  let prefs: DistrictPreference[] | null = null;
  if (payload.districtPreferences !== null && payload.districtPreferences !== undefined) {
    prefs = validatePreferencesArray(payload.districtPreferences);
    if (!prefs) {
      throw new PermanentAllocationEventError(
        "fee.payment-confirmed districtPreferences are invalid.",
      );
    }
  }

  if (
    typeof payload.applicantId !== "number" ||
    !Number.isInteger(payload.applicantId) ||
    payload.applicantId <= 0 ||
    !isUuid(payload.candidateId) ||
    !isUuid(payload.applicationId) ||
    typeof payload.fullName !== "string" ||
    payload.fullName.trim().length === 0 ||
    !isDateOnly(payload.dateOfBirth) ||
    typeof payload.accessibilityNeeds !== "string" ||
    typeof payload.hasFullFeeWaiver !== "boolean" ||
    typeof payload.amountInRupees !== "number" ||
    typeof payload.gatewayPaymentReference !== "string" ||
    payload.gatewayPaymentReference.trim().length === 0 ||
    typeof payload.paidAt !== "string" ||
    Number.isNaN(Date.parse(payload.paidAt)) ||
    typeof payload.submittedAt !== "string" ||
    Number.isNaN(Date.parse(payload.submittedAt))
  ) {
    throw new PermanentAllocationEventError(
      "fee.payment-confirmed event payload is invalid.",
    );
  }

  return {
    ...(event as FeePaymentConfirmedEvent),
    payload: {
      applicantId: payload.applicantId,
      candidateId: payload.candidateId,
      applicationId: payload.applicationId,
      applicationNumber:
        typeof payload.applicationNumber === "string"
          ? payload.applicationNumber
          : null,
      fullName: payload.fullName.trim(),
      dateOfBirth: payload.dateOfBirth,
      accessibilityNeeds: payload.accessibilityNeeds,
      districtPreferences: prefs,
      hasFullFeeWaiver: payload.hasFullFeeWaiver,
      amountInRupees: payload.amountInRupees,
      gatewayPaymentReference: payload.gatewayPaymentReference.trim(),
      paidAt: payload.paidAt,
      submittedAt: payload.submittedAt,
    },
  };
}

export function parseAdmitCardGenerateEvent(
  value: unknown,
): AdmitCardGenerateRequestedEvent {
  const event = assertBaseEnvelope(value, "admit-card.generate-requested");
  const payload = event.payload as Record<string, unknown>;

  if (
    !isUuid(payload.admitCardId) ||
    !isUuid(payload.candidateId) ||
    !isUuid(payload.allocationId) ||
    (payload.runId !== null && payload.runId !== undefined && !isUuid(payload.runId)) ||
    typeof payload.version !== "number" ||
    !Number.isInteger(payload.version) ||
    payload.version < 1 ||
    typeof payload.priority !== "boolean"
  ) {
    throw new PermanentAllocationEventError(
      "admit-card.generate-requested event payload is invalid.",
    );
  }

  return {
    ...(event as AdmitCardGenerateRequestedEvent),
    payload: {
      admitCardId: payload.admitCardId,
      candidateId: payload.candidateId,
      allocationId: payload.allocationId,
      runId: typeof payload.runId === "string" ? payload.runId : null,
      version: payload.version,
      priority: payload.priority,
    },
  };
}
