export type NotificationProviderResult =
  | {
      kind: "accepted";
      willDeliver: boolean;
      receiptDelayMs: number;
    }
  | {
      kind: "temporary_failure" | "permanent_failure";
      errorMessage: string;
    };

export type NotificationProvider = {
  send(): Promise<NotificationProviderResult>;
};

export class SmsRateLimiter {
  private nextSendAt = 0;

  constructor(
    private readonly intervalMs = 10,
    private readonly sleep: (milliseconds: number) => Promise<void> = (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {}

  async waitTurn(): Promise<void> {
    const waitMs = Math.max(0, this.nextSendAt - Date.now());
    if (waitMs > 0) {
      await this.sleep(waitMs);
    }
    this.nextSendAt = Date.now() + this.intervalMs;
  }
}

export class SmsSimulator implements NotificationProvider {
  constructor(
    private readonly random: () => number = Math.random,
    private readonly rateLimiter = new SmsRateLimiter(),
  ) {}

  async send(): Promise<NotificationProviderResult> {
    await this.rateLimiter.waitTurn();
    const value = this.random();
    if (value < 0.02) {
      return {
        kind: "accepted",
        willDeliver: false,
        receiptDelayMs: 3_000,
      };
    }
    if (value < 0.05) {
      return {
        kind: "temporary_failure",
        errorMessage: "SMS simulator is temporarily throttling requests.",
      };
    }
    return {
      kind: "accepted",
      willDeliver: true,
      receiptDelayMs: 1_000,
    };
  }
}

export class WhatsAppSimulator implements NotificationProvider {
  constructor(private readonly random: () => number = Math.random) {}

  async send(): Promise<NotificationProviderResult> {
    const value = this.random();
    if (value < 0.05) {
      return {
        kind: "temporary_failure",
        errorMessage: "WhatsApp simulator is temporarily unavailable.",
      };
    }
    if (value < 0.06) {
      return {
        kind: "permanent_failure",
        errorMessage: "WhatsApp simulator rejected the destination.",
      };
    }
    return {
      kind: "accepted",
      willDeliver: true,
      receiptDelayMs: 750,
    };
  }
}
