import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";

export type UserRole = "candidate" | "admin" | "controller" | "operator" | "service";

export type AuthClaims = {
  sub: string;
  role: UserRole;
  applicantId?: number;
  candidateId?: string;
  email?: string;
  username?: string;
  exp: number;
};

function getJwtSecret(): string {
  return process.env.AUTH_JWT_SECRET ?? "parikshahub-local-dev-secret-change-in-prod";
}

function getServiceSecret(): string {
  return process.env.SERVICE_AUTH_SECRET ?? "parikshahub-internal-service-secret";
}

export function isAuthRequired(): boolean {
  return process.env.AUTH_REQUIRED === "true";
}

export function verifyToken(token: string): AuthClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [header, payload, sig] = parts;
  const data = `${header}.${payload}`;
  const expected = createHmac("sha256", getJwtSecret()).update(data).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as AuthClaims;
    if (
      typeof decoded.sub !== "string" ||
      typeof decoded.role !== "string" ||
      typeof decoded.exp !== "number" ||
      decoded.exp < Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export const attachAuthMiddleware: RequestHandler = (request, response, next) => {
  const serviceSecret = request.get("x-service-secret");
  if (serviceSecret && serviceSecret === getServiceSecret()) {
    response.locals.auth = {
      sub: "internal-service",
      role: "service",
      exp: Math.floor(Date.now() / 1000) + 300,
    } satisfies AuthClaims;
    next();
    return;
  }

  const header = request.get("authorization");
  if (!header) {
    response.locals.auth = null;
    next();
    return;
  }

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    response.status(401).json({ error: "Invalid authorization header." });
    return;
  }

  const claims = verifyToken(match[1]);
  if (!claims) {
    response.status(401).json({ error: "Invalid or expired authentication token." });
    return;
  }

  response.locals.auth = claims;
  next();
};

export function getAuthClaims(response: Response): AuthClaims | null {
  return (response.locals.auth as AuthClaims | null | undefined) ?? null;
}

export function isStaffRole(role: UserRole): boolean {
  return role === "admin" || role === "controller" || role === "operator" || role === "service";
}

export function requireStaff(request: Request, response: Response): boolean {
  const claims = getAuthClaims(response);
  if (!claims) {
    if (isAuthRequired()) {
      response.status(401).json({ error: "Authentication is required." });
      return false;
    }
    return true;
  }
  if (!isStaffRole(claims.role)) {
    response.status(403).json({ error: "Administrator or controller access required." });
    return false;
  }
  return true;
}

export function requireCandidateOrStaff(
  response: Response,
  candidateId: string,
): boolean {
  const claims = getAuthClaims(response);
  if (!claims) {
    if (isAuthRequired()) {
      response.status(401).json({ error: "Authentication is required." });
      return false;
    }
    return true;
  }
  if (isStaffRole(claims.role)) {
    return true;
  }
  if (claims.role === "candidate" && claims.candidateId === candidateId) {
    return true;
  }
  response.status(403).json({
    error: "Candidates cannot access another candidate's results or notifications.",
  });
  return false;
}
