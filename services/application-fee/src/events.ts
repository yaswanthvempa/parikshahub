import type { DistrictPreferenceInput } from "./schema";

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
    districtPreferences: DistrictPreferenceInput[];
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
    districtPreferences: DistrictPreferenceInput[] | null;
    hasFullFeeWaiver: boolean;
    amountInRupees: number;
    gatewayPaymentReference: string;
    paidAt: string;
    submittedAt: string;
  };
};
