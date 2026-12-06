export type SheetScoreRequestedEvent = {
  eventId: string;
  eventType: "sheet.score-requested";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    sheetId: string;
    candidateId: string;
    allocationId: string;
    examId: string;
    shiftId: string;
    answerKeyVersion: number;
  };
};

export type SheetScoreCompletedEvent = {
  eventId: string;
  eventType: "sheet.score-completed";
  schemaVersion: 1;
  traceId: string;
  aggregateId: string;
  occurredAt: string;
  payload: {
    sheetId: string;
    candidateId: string;
    examId: string;
    shiftId: string;
    answerKeyVersion: number;
    correctCount: number;
    wrongCount: number;
    blankCount: number;
    droppedCount: number;
    rawMarks: number;
  };
};
