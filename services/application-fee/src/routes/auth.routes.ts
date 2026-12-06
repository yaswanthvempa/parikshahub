import { eq } from "drizzle-orm";
import { Router } from "express";
import {
  getAuthClaims,
  hashPassword,
  signToken,
  verifyPassword,
  type UserRole,
} from "../auth";
import { db } from "../db";
import { applicants } from "../schema";

type StaffAccount = {
  username: string;
  role: Extract<UserRole, "admin" | "controller" | "operator">;
  displayName: string;
  passwordHash: string;
};

let cachedStaffAccounts: StaffAccount[] | null = null;

function getStaffAccounts(): StaffAccount[] {
  if (cachedStaffAccounts) {
    return cachedStaffAccounts;
  }
  cachedStaffAccounts = [
    {
      username: process.env.ADMIN_USERNAME ?? "admin",
      role: "admin",
      displayName: "Recruitment Board Admin",
      passwordHash: hashPassword(process.env.ADMIN_PASSWORD ?? "Admin@123"),
    },
    {
      username: process.env.CONTROLLER_USERNAME ?? "controller",
      role: "controller",
      displayName: "Controller of Examinations",
      passwordHash: hashPassword(
        process.env.CONTROLLER_PASSWORD ?? "Controller@123",
      ),
    },
    {
      username: process.env.OPERATOR_USERNAME ?? "operator",
      role: "operator",
      displayName: "Scanning & Operations",
      passwordHash: hashPassword(process.env.OPERATOR_PASSWORD ?? "Operator@123"),
    },
  ];
  return cachedStaffAccounts;
}

const authRoutes = Router();

authRoutes.post("/login", async (req, res) => {
  const body = req.body as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ message: "Login payload must be a JSON object." });
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (password.length === 0) {
    return res.status(400).json({ message: "Password is required." });
  }

  if (typeof body.username === "string" && body.username.trim().length > 0) {
    const username = body.username.trim().toLowerCase();
    const account = getStaffAccounts().find((item) => item.username === username);
    if (!account || !verifyPassword(password, account.passwordHash)) {
      return res.status(401).json({ message: "Invalid staff username or password." });
    }

    const token = signToken({
      sub: `staff:${account.username}`,
      role: account.role,
      username: account.username,
    });
    return res.status(200).json({
      token,
      user: {
        role: account.role,
        username: account.username,
        displayName: account.displayName,
      },
    });
  }

  if (typeof body.email === "string" && body.email.trim().length > 0) {
    const email = body.email.trim().toLowerCase();
    try {
      const [applicant] = await db
        .select()
        .from(applicants)
        .where(eq(applicants.email, email))
        .limit(1);

      if (!applicant || !applicant.passwordHash) {
        return res.status(401).json({ message: "Invalid candidate email or password." });
      }
      if (!verifyPassword(password, applicant.passwordHash)) {
        return res.status(401).json({ message: "Invalid candidate email or password." });
      }

      const token = signToken({
        sub: applicant.candidateId,
        role: "candidate",
        applicantId: applicant.id,
        candidateId: applicant.candidateId,
        email: applicant.email,
      });
      return res.status(200).json({
        token,
        user: {
          role: "candidate",
          applicantId: applicant.id,
          candidateId: applicant.candidateId,
          applicationId: applicant.applicationId,
          applicationNumber:
            applicant.applicationNumber ??
            `PH2026-${String(applicant.id).padStart(6, "0")}`,
          fullName: applicant.fullName,
          email: applicant.email,
        },
      });
    } catch (error) {
      console.error("Candidate login failed:", error);
      return res.status(500).json({ message: "Unable to complete login." });
    }
  }

  return res.status(400).json({
    message: "Provide either email + password (candidate) or username + password (staff).",
  });
});

authRoutes.get("/me", (_req, res) => {
  const claims = getAuthClaims(res);
  if (!claims) {
    return res.status(401).json({ message: "Not authenticated." });
  }
  return res.status(200).json({ user: claims });
});

export default authRoutes;
