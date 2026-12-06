import {
  runNotificationWorker,
  stopNotificationWorker,
} from "./worker/notifications.worker";

process.once("SIGINT", () => {
  void stopNotificationWorker().catch((error: unknown) => {
    console.error("Notification worker shutdown failed:", error);
  });
});
process.once("SIGTERM", () => {
  void stopNotificationWorker().catch((error: unknown) => {
    console.error("Notification worker shutdown failed:", error);
  });
});

runNotificationWorker().catch((error: unknown) => {
  console.error("Notification worker stopped unexpectedly:", error);
  process.exitCode = 1;
});
