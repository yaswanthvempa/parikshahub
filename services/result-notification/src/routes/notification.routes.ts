import { Router, type Request, type Response } from "express";
import { requireCandidateOrStaff, requireStaff } from "../auth";
import {
  getCandidateNotificationStatus,
  getNotificationAttempts,
  getNotificationOwner,
  listNotifications,
} from "../services/notification.service";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const notificationRouter = Router();

notificationRouter.get("/", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ notifications: await listNotifications() });
  } catch (error) {
    console.error("Notification listing failed:", error);
    response.status(500).json({
      error: "An unexpected notification-service error occurred.",
    });
  }
});

notificationRouter.get(
  "/candidates/:candidateId",
  async (
    request: Request<{ candidateId: string }>,
    response: Response,
  ) => {
    const { candidateId } = request.params;
    if (!uuidPattern.test(candidateId)) {
      response.status(400).json({ error: "candidateId must be a valid UUID." });
      return;
    }
    if (!requireCandidateOrStaff(response, candidateId)) {
      return;
    }

    try {
      response.status(200).json({
        notifications: await getCandidateNotificationStatus(candidateId),
      });
    } catch (error) {
      console.error("Notification status lookup failed:", error);
      response.status(500).json({
        error: "An unexpected notification-service error occurred.",
      });
    }
  },
);

notificationRouter.get(
  "/:notificationId/attempts",
  async (
    request: Request<{ notificationId: string }>,
    response: Response,
  ) => {
    const { notificationId } = request.params;
    if (!uuidPattern.test(notificationId)) {
      response.status(400).json({ error: "notificationId must be a valid UUID." });
      return;
    }

    try {
      const ownerCandidateId = await getNotificationOwner(notificationId);
      if (ownerCandidateId && !requireCandidateOrStaff(response, ownerCandidateId)) {
        return;
      }
      if (!ownerCandidateId && !requireStaff(request, response)) {
        return;
      }

      response.status(200).json({
        attempts: await getNotificationAttempts(notificationId),
      });
    } catch (error) {
      console.error("Notification attempts lookup failed:", error);
      response.status(500).json({
        error: "An unexpected notification-service error occurred.",
      });
    }
  },
);
