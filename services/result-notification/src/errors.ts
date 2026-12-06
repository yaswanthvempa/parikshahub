export class ResultServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "ResultServiceError";
  }
}

export class PermanentResultEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentResultEventError";
  }
}
