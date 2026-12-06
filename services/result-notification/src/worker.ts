import {
  runResultWorker,
  stopResultWorker,
} from "./worker/score-completed.worker";

process.once("SIGINT", () => {
  void stopResultWorker().catch((error: unknown) => {
    console.error("Result worker shutdown failed:", error);
  });
});
process.once("SIGTERM", () => {
  void stopResultWorker().catch((error: unknown) => {
    console.error("Result worker shutdown failed:", error);
  });
});

runResultWorker().catch((error: unknown) => {
  console.error("Result worker stopped unexpectedly:", error);
  process.exitCode = 1;
});
