import amqp, { type ChannelModel, type ConfirmChannel } from "amqplib";

export const SCORE_COMPLETED_QUEUE = "sheet.score-completed";
export const SCORE_COMPLETED_DLQ = "sheet.score-completed.dlq";
export const RESULT_PUBLISHED_QUEUE = "result.published";
export const RESULT_PUBLISHED_DLQ = "result.published.dlq";
export const RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000] as const;

function getRabbitUrl(): string {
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

export async function createResultChannel(): Promise<{
  connection: ChannelModel;
  channel: ConfirmChannel;
}> {
  const connection = await amqp.connect(getRabbitUrl());
  const channel = await connection.createConfirmChannel();
  await assertResultTopology(channel);
  return { connection, channel };
}

export async function assertResultTopology(
  channel: ConfirmChannel,
): Promise<void> {
  await channel.assertQueue(SCORE_COMPLETED_QUEUE, {
    durable: true,
    arguments: {
      "x-dead-letter-exchange": "",
      "x-dead-letter-routing-key": SCORE_COMPLETED_DLQ,
    },
  });
  await channel.assertQueue(SCORE_COMPLETED_DLQ, { durable: true });
  await channel.assertQueue(RESULT_PUBLISHED_QUEUE, {
    durable: true,
    arguments: {
      "x-dead-letter-exchange": "",
      "x-dead-letter-routing-key": RESULT_PUBLISHED_DLQ,
    },
  });
  await channel.assertQueue(RESULT_PUBLISHED_DLQ, { durable: true });

  for (const delay of RETRY_DELAYS_MS) {
    await channel.assertQueue(`${SCORE_COMPLETED_QUEUE}.retry.${delay}ms`, {
      durable: true,
      arguments: {
        "x-message-ttl": delay,
        "x-dead-letter-exchange": "",
        "x-dead-letter-routing-key": SCORE_COMPLETED_QUEUE,
      },
    });
    await channel.assertQueue(`${RESULT_PUBLISHED_QUEUE}.retry.${delay}ms`, {
      durable: true,
      arguments: {
        "x-message-ttl": delay,
        "x-dead-letter-exchange": "",
        "x-dead-letter-routing-key": RESULT_PUBLISHED_QUEUE,
      },
    });
  }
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
