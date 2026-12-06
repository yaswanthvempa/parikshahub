export class HttpError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export class PermanentScoringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentScoringError";
  }
}
