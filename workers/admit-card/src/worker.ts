import {
  runAdmitCardWorker,
  stopAdmitCardWorker,
} from "../../../services/allocation-admit/src/worker/admit-card.worker";

process.once("SIGINT", () => {
  void stopAdmitCardWorker().catch((error: unknown) => {
    console.error("AdmitCardWorker shutdown failed:", error);
  });
});
process.once("SIGTERM", () => {
  void stopAdmitCardWorker().catch((error: unknown) => {
    console.error("AdmitCardWorker shutdown failed:", error);
  });
});

runAdmitCardWorker().catch((error: unknown) => {
  console.error("AdmitCardWorker stopped unexpectedly:", error);
  process.exitCode = 1;
});
