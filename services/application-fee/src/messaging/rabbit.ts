import amqp, { type ChannelModel, type ConfirmChannel } from "amqplib";

export const APPLICATION_SUBMITTED_QUEUE = "application.submitted";
export const APPLICATION_SUBMITTED_DLQ = "application.submitted.dlq";
export const FEE_PAYMENT_CONFIRMED_QUEUE = "fee.payment-confirmed";
export const FEE_PAYMENT_CONFIRMED_DLQ = "fee.payment-confirmed.dlq";
export const RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000] as const;

export function getRabbitUrl(): string {
  const url = process.env.RABBITMQ_URL;
  if (url) {
    return url;
  }

  const host = process.env.RABBITMQ_HOST;
  const user = process.env.RABBITMQ_USER;
  const password = process.env.RABBITMQ_PASSWORD;
  const port = process.env.RABBITMQ_PORT ?? "5672";
  if (!host || !user || !password) {
    throw new Error(
      "RABBITMQ_URL or RABBITMQ_HOST, RABBITMQ_USER and RABBITMQ_PASSWORD must be set",
    );
  }

  const brokerUrl = new URL(`amqp://${host}:${port}`);
  brokerUrl.username = user;
  brokerUrl.password = password;
  return brokerUrl.toString();
}

export async function assertApplicationTopology(
  channel: ConfirmChannel,
): Promise<void> {
  for (const [queue, dlq] of [
    [APPLICATION_SUBMITTED_QUEUE, APPLICATION_SUBMITTED_DLQ],
    [FEE_PAYMENT_CONFIRMED_QUEUE, FEE_PAYMENT_CONFIRMED_DLQ],
  ] as const) {
    await channel.assertQueue(queue, {
      durable: true,
      arguments: {
        "x-dead-letter-exchange": "",
        "x-dead-letter-routing-key": dlq,
      },
    });
    await channel.assertQueue(dlq, { durable: true });

    for (const delay of RETRY_DELAYS_MS) {
      await channel.assertQueue(`${queue}.retry.${delay}ms`, {
        durable: true,
        arguments: {
          "x-message-ttl": delay,
          "x-dead-letter-exchange": "",
          "x-dead-letter-routing-key": queue,
        },
      });
    }
  }
}

export async function createApplicationChannel(): Promise<{
  connection: ChannelModel;
  channel: ConfirmChannel;
}> {
  const connection = await amqp.connect(getRabbitUrl());
  const channel = await connection.createConfirmChannel();
  await assertApplicationTopology(channel);
  return { connection, channel };
}

export function publishConfirmed(
  channel: ConfirmChannel,
  queue: string,
  content: Buffer,
  headers: Record<string, unknown> = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.sendToQueue(
      queue,
      content,
      {
        persistent: true,
        contentType: "application/json",
        headers,
      },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}
