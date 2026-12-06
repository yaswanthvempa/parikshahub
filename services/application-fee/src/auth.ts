import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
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

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) {
    return false;
  }
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(derived, expected);
}

export function signToken(
  claims: Omit<AuthClaims, "exp">,
  ttlSeconds = 60 * 60 * 12,
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      ...claims,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    }),
  ).toString("base64url");
  const data = `${header}.${payload}`;
  const sig = createHmac("sha256", getJwtSecret()).update(data).digest("base64url");
  return `${data}.${sig}`;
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

export function extractAuth(request: Request): {
  claims: AuthClaims | null;
  invalidToken: boolean;
} {
  const serviceSecret = request.get("x-service-secret");
  if (serviceSecret && serviceSecret === getServiceSecret()) {
    return {
      claims: {
        sub: "internal-service",
        role: "service",
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      invalidToken: false,
    };
  }

  const header = request.get("authorization");
  if (!header) {
    return { claims: null, invalidToken: false };
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    return { claims: null, invalidToken: true };
  }
  const claims = verifyToken(match[1]);
  return claims
    ? { claims, invalidToken: false }
    : { claims: null, invalidToken: true };
}

export const attachAuthMiddleware: RequestHandler = (request, response, next) => {
  const { claims, invalidToken } = extractAuth(request);
  if (invalidToken) {
    response.status(401).json({ message: "Invalid or expired authentication token." });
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
      response.status(401).json({ message: "Authentication is required." });
      return false;
    }
    return true;
  }
  if (!isStaffRole(claims.role)) {
    response.status(403).json({ message: "Administrator or operator access required." });
    return false;
  }
  return true;
}

export function requireApplicantAccess(
  response: Response,
  applicantId: number,
): boolean {
  const claims = getAuthClaims(response);
  if (!claims) {
    if (isAuthRequired()) {
      response.status(401).json({ message: "Authentication is required." });
      return false;
    }
    return true;
  }
  if (isStaffRole(claims.role)) {
    return true;
  }
  if (claims.role === "candidate" && claims.applicantId === applicantId) {
    return true;
  }
  response.status(403).json({
    message: "Candidates cannot access another applicant's records.",
  });
  return false;
}
