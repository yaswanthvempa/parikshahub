import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { outboxEvents, scoringResults } from "../src/schema";
import {
  createAnswerKey,
  rescoreSheetsForAnswerKey,
} from "../src/services/answer-key.service";
import {
  calculateRawScore,
  processScoringEvent,
} from "../src/services/scoring.service";
import {
  cleanupFixture,
  createSheetFixture,
  makeAnswers,
  makeQuestions,
  readOutboxEvent,
  type SheetFixture,
} from "./test-support";

const fixtures: SheetFixture[] = [];

after(async () => {
  for (const fixture of fixtures) {
    await cleanupFixture(fixture);
  }
  await pool.end();
});

test("scores correct, wrong, blank, dropped, and multiple accepted answers", () => {
  const questions = makeQuestions([
    { questionNumber: 1, acceptedAnswers: ["A", "B"] },
    { questionNumber: 4, acceptedAnswers: [], isDropped: true },
  ]);
  const answers = makeAnswers();
  answers["1"] = "B";
  answers["2"] = "C";
  answers["3"] = null;
  answers["4"] = "D";

  const score = calculateRawScore(questions, answers);
  assert.deepEqual(score, {
    correctCount: 1,
    wrongCount: 1,
    blankCount: 147,
    droppedCount: 1,
    rawMarks: 1.75,
  });
});

test("stores a scoring result once when the same worker event is delivered twice", async () => {
  const answers = makeAnswers();
  answers["1"] = "A";
  const fixture = await createSheetFixture({ answers });
  fixtures.push(fixture);
  const event = await readOutboxEvent(fixture.sheetId);

  const first = await processScoringEvent(event);
  const second = await processScoringEvent(event);
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);

  const results = await db
    .select()
    .from(scoringResults)
    .where(
      and(
        eq(scoringResults.scannedSheetId, fixture.sheetId),
        eq(scoringResults.answerKeyVersion, 1),
      ),
    );
  assert.equal(results.length, 1);
  assert.equal(results[0].correctCount, 1);
  assert.equal(results[0].blankCount, 149);

  const completedEvents = await db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateId, fixture.sheetId),
        eq(outboxEvents.eventType, "sheet.score-completed"),
      ),
    );
  assert.equal(completedEvents.length, 1);
  assert.equal(completedEvents[0].traceId, fixture.traceId);
  assert.equal(
    (completedEvents[0].event as { payload: { rawMarks: number } }).payload.rawMarks,
    1,
  );
});

test("rescores a sheet after Scenario 10 answer-key revision (3 changed answers, 1 dropped) and preserves score history", async () => {
  const answers = makeAnswers();
  answers["1"] = "B"; // wrong under v1 ('A'), correct under v2 ('B')
  answers["2"] = "C"; // wrong under v1 ('A'), correct under v2 ('C')
  answers["3"] = "D"; // wrong under v1 ('A'), correct under v2 ('D')
  answers["4"] = "C"; // wrong under v1 ('A'), dropped (+1) under v2
  const fixture = await createSheetFixture({ answers });
  fixtures.push(fixture);

  const v1Event = await readOutboxEvent(fixture.sheetId);
  const v1Result = await processScoringEvent(v1Event);
  assert.equal(v1Result.score?.rawMarks, -1); // 4 wrong = -1.0

  // Publish v2 with 3 changed answers and 1 dropped question
  const v2Questions = makeQuestions([
    { questionNumber: 1, acceptedAnswers: ["B"] },
    { questionNumber: 2, acceptedAnswers: ["C"] },
    { questionNumber: 3, acceptedAnswers: ["D"] },
    { questionNumber: 4, acceptedAnswers: [], isDropped: true },
  ]);
  await createAnswerKey({
    examId: fixture.examId,
    shiftId: fixture.shiftId,
    version: 2,
    questions: v2Questions,
  });

  const rescoreTraceId = randomUUID();
  const queued = await rescoreSheetsForAnswerKey({
    examId: fixture.examId,
    shiftId: fixture.shiftId,
    version: 2,
    traceId: rescoreTraceId,
  });
  assert.equal(queued.queuedSheets, 1);

  const v2Outbox = await db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateId, fixture.sheetId),
        eq(outboxEvents.eventType, "sheet.score-requested"),
        eq(outboxEvents.traceId, rescoreTraceId),
      ),
    );
  assert.equal(v2Outbox.length, 1);

  const v2Result = await processScoringEvent(v2Outbox[0].event);
  assert.equal(v2Result.score?.correctCount, 3);
  assert.equal(v2Result.score?.droppedCount, 1);
  assert.equal(v2Result.score?.wrongCount, 0);
  assert.equal(v2Result.score?.rawMarks, 4);

  const history = await db
    .select()
    .from(scoringResults)
    .where(eq(scoringResults.scannedSheetId, fixture.sheetId));
  assert.equal(history.length, 2);
  assert.deepEqual(
    history.map((h) => h.answerKeyVersion).sort(),
    [1, 2],
  );
});
