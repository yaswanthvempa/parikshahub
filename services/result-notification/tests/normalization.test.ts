import assert from "node:assert/strict";
import test from "node:test";
import { calculateDistribution, normalizeAndRank } from "../src/normalization";

test("normalizes each shift against the overall population and rounds to two decimals", () => {
  const candidates = [
    { candidateId: "a", shiftId: "morning", dateOfBirth: "2000-01-01", rawMarks: 10, wrongCount: 0 },
    { candidateId: "b", shiftId: "morning", dateOfBirth: "2000-01-01", rawMarks: 20, wrongCount: 0 },
    { candidateId: "c", shiftId: "evening", dateOfBirth: "2000-01-01", rawMarks: 30, wrongCount: 0 },
    { candidateId: "d", shiftId: "evening", dateOfBirth: "2000-01-01", rawMarks: 50, wrongCount: 0 },
  ];

  const result = normalizeAndRank(candidates);
  assert.equal(result.overall.mean, 27.5);
  assert.equal(result.shifts.get("morning")?.standardDeviation, 5);
  assert.equal(result.results.find((score) => score.candidateId === "a")?.normalizedMarks, 12.71);
  assert.equal(result.results.find((score) => score.candidateId === "b")?.normalizedMarks, 42.29);
  assert.equal(result.results.find((score) => score.candidateId === "c")?.normalizedMarks, 12.71);
  assert.equal(result.results.find((score) => score.candidateId === "d")?.normalizedMarks, 42.29);
});

test("uses overall mean for a shift with zero standard deviation", () => {
  const result = normalizeAndRank([
    { candidateId: "a", shiftId: "flat", dateOfBirth: "2000-01-01", rawMarks: 3, wrongCount: 0 },
    { candidateId: "b", shiftId: "flat", dateOfBirth: "2000-01-02", rawMarks: 3, wrongCount: 0 },
    { candidateId: "c", shiftId: "varied", dateOfBirth: "2000-01-03", rawMarks: 9, wrongCount: 0 },
    { candidateId: "d", shiftId: "varied", dateOfBirth: "2000-01-04", rawMarks: 15, wrongCount: 0 },
  ]);

  assert.equal(result.overall.mean, 7.5);
  assert.equal(result.shifts.get("flat")?.standardDeviation, 0);
  assert.equal(result.results.find((score) => score.candidateId === "a")?.normalizedMarks, 7.5);
  assert.equal(result.results.find((score) => score.candidateId === "b")?.normalizedMarks, 7.5);
});

test("calculates population standard deviation", () => {
  assert.deepEqual(calculateDistribution([2, 4]), {
    mean: 3,
    standardDeviation: 1,
  });
});
