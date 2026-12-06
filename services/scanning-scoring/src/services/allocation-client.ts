import { HttpError } from "../errors";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function validateCurrentAllocation(
  candidateId: string,
  allocationId: string,
): Promise<{ shiftId: string }> {
  const baseUrl = (
    process.env.ALLOCATION_SERVICE_URL ?? "http://localhost:3000"
  ).replace(/\/+$/, "");

  let response: Response;
  try {
    response = await fetch(
      `${baseUrl}/api/allocations/${encodeURIComponent(candidateId)}`,
      {
        headers: {
          "X-Service-Secret":
            process.env.SERVICE_AUTH_SECRET ?? "parikshahub-internal-service-secret",
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
  } catch (error) {
    throw new HttpError(
      `Allocation service is unavailable: ${
        error instanceof Error ? error.message : "request failed"
      }`,
      503,
    );
  }

  if (response.status === 404) {
    throw new HttpError("The candidate has no current allocation.", 409);
  }
  if (!response.ok) {
    throw new HttpError("Allocation service could not validate the allocation.", 503);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new HttpError("Allocation service returned an invalid response.", 502);
  }
  if (
    typeof body !== "object" ||
    body === null ||
    !("allocation" in body) ||
    typeof body.allocation !== "object" ||
    body.allocation === null
  ) {
    throw new HttpError("Allocation service returned an invalid response.", 502);
  }

  const allocation = body.allocation;
  if (
    !("id" in allocation) ||
    !("candidateId" in allocation) ||
    !("shiftId" in allocation) ||
    allocation.id !== allocationId ||
    allocation.candidateId !== candidateId ||
    typeof allocation.shiftId !== "string" ||
    !uuidPattern.test(allocation.shiftId)
  ) {
    throw new HttpError("The supplied allocation is not current for this candidate.", 409);
  }

  return { shiftId: allocation.shiftId };
}
