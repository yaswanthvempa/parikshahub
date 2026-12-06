import {
  runProjectionWorker,
  stopProjectionWorker,
} from "./worker/projection.worker";

process.once("SIGINT", () => {
  void stopProjectionWorker().catch((error: unknown) => {
    console.error("Allocation projection worker shutdown failed:", error);
  });
});
process.once("SIGTERM", () => {
  void stopProjectionWorker().catch((error: unknown) => {
    console.error("Allocation projection worker shutdown failed:", error);
  });
});

runProjectionWorker().catch((error: unknown) => {
  console.error("Allocation projection worker stopped unexpectedly:", error);
  process.exitCode = 1;
});
