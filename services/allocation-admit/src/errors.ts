export class PermanentAllocationEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentAllocationEventError";
  }
}
