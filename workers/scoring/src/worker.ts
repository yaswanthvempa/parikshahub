import {
  runScoringWorker,
  stopScoringWorker,
} from "../../../services/scanning-scoring/src/worker/scoring-worker";

process.once("SIGINT", () => {
  void stopScoringWorker().catch((error: unknown) => {
    console.error("ScoringWorker shutdown failed:", error);
  });
});
process.once("SIGTERM", () => {
  void stopScoringWorker().catch((error: unknown) => {
    console.error("ScoringWorker shutdown failed:", error);
  });
});

runScoringWorker().catch((error: unknown) => {
  console.error("ScoringWorker stopped unexpectedly:", error);
  process.exitCode = 1;
});
