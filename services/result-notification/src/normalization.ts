export type ScoreForNormalization = {
  candidateId: string;
  shiftId: string;
  dateOfBirth: string;
  rawMarks: number;
  wrongCount: number;
};

export type Distribution = {
  mean: number;
  standardDeviation: number;
};

export type NormalizedScore = ScoreForNormalization & {
  normalizedMarks: number;
  meritRank: number;
};

function roundToTwoDecimals(value: number): number {
  const rounded =
    Math.sign(value) *
    Math.round((Math.abs(value) + Number.EPSILON) * 100) /
    100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function calculateDistribution(values: number[]): Distribution {
  if (values.length === 0 || values.some((value) => !Number.isFinite(value))) {
    throw new Error("Cannot calculate a distribution from empty or invalid marks.");
  }

  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  const variance =
    values.reduce((total, value) => total + (value - mean) ** 2, 0) /
    values.length;

  return { mean, standardDeviation: Math.sqrt(variance) };
}

export function normalizeAndRank(
  candidates: ScoreForNormalization[],
): {
  overall: Distribution;
  shifts: Map<string, Distribution>;
  results: NormalizedScore[];
} {
  if (candidates.length === 0) {
    throw new Error("At least one scored candidate is required.");
  }

  const overall = calculateDistribution(
    candidates.map((candidate) => candidate.rawMarks),
  );
  const shiftValues = new Map<string, number[]>();
  for (const candidate of candidates) {
    const values = shiftValues.get(candidate.shiftId) ?? [];
    values.push(candidate.rawMarks);
    shiftValues.set(candidate.shiftId, values);
  }

  const shifts = new Map<string, Distribution>();
  for (const [shiftId, values] of shiftValues) {
    shifts.set(shiftId, calculateDistribution(values));
  }

  const normalized = candidates.map((candidate) => {
    const shift = shifts.get(candidate.shiftId);
    if (!shift) {
      throw new Error(`Missing shift statistics for ${candidate.shiftId}.`);
    }

    const normalizedMarks =
      shift.standardDeviation === 0 || overall.standardDeviation === 0
        ? overall.mean
        : ((candidate.rawMarks - shift.mean) / shift.standardDeviation) *
            overall.standardDeviation +
          overall.mean;

    return {
      ...candidate,
      normalizedMarks: roundToTwoDecimals(normalizedMarks),
      meritRank: 0,
    };
  });

  normalized.sort(
    (left, right) =>
      right.normalizedMarks - left.normalizedMarks ||
      left.wrongCount - right.wrongCount ||
      left.dateOfBirth.localeCompare(right.dateOfBirth) ||
      left.candidateId.localeCompare(right.candidateId),
  );

  return {
    overall,
    shifts,
    results: normalized.map((result, index) => ({
      ...result,
      meritRank: index + 1,
    })),
  };
}
