import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";

let client: S3Client | undefined;

function getBucket(): string {
  return process.env.MINIO_BUCKET ?? "parikshahub";
}

function getClient(): S3Client {
  if (client) {
    return client;
  }

  const configuredEndpoint = process.env.MINIO_ENDPOINT ?? "localhost";
  const accessKey = process.env.MINIO_ACCESS_KEY;
  const secretKey = process.env.MINIO_SECRET_KEY;
  if (!accessKey || !secretKey) {
    throw new Error("MINIO_ACCESS_KEY and MINIO_SECRET_KEY must be set");
  }

  const endpointText = configuredEndpoint.includes("://")
    ? configuredEndpoint
    : `http://${configuredEndpoint}`;
  const endpoint = new URL(endpointText);
  if (!endpoint.port) {
    endpoint.port = process.env.MINIO_PORT ?? "9000";
  }

  client = new S3Client({
    endpoint: endpoint.toString(),
    region: "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: accessKey,
      secretAccessKey: secretKey,
    },
  });
  return client;
}

export async function ensureBucket(): Promise<void> {
  const s3 = getClient();
  const bucket = getBucket();
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (
      !(error instanceof S3ServiceException) ||
      (error.$metadata.httpStatusCode !== 404 &&
        error.name !== "NotFound" &&
        error.name !== "NoSuchBucket")
    ) {
      throw error;
    }
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export async function putAdmitCardPdf(input: {
  key: string;
  body: Buffer;
  sha256: string;
}): Promise<void> {
  await ensureBucket();
  await getClient().send(
    new PutObjectCommand({
      Bucket: getBucket(),
      Key: input.key,
      Body: input.body,
      ContentType: "application/pdf",
      Metadata: { sha256: input.sha256 },
    }),
  );
}

export async function getAdmitCardPdf(key: string): Promise<Buffer> {
  const response = await getClient().send(
    new GetObjectCommand({
      Bucket: getBucket(),
      Key: key,
    }),
  );
  if (!response.Body) {
    throw new Error("Empty object body returned from S3.");
  }
  const bytes = await response.Body.transformToByteArray();
  return Buffer.from(bytes);
}

export async function headAdmitCardPdf(key: string): Promise<boolean> {
  try {
    await getClient().send(
      new HeadObjectCommand({
        Bucket: getBucket(),
        Key: key,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function getStoredObjectBuffer(key: string): Promise<Buffer | null> {
  try {
    const response = await getClient().send(
      new GetObjectCommand({
        Bucket: getBucket(),
        Key: key,
      }),
    );
    if (!response.Body) {
      return null;
    }
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  } catch {
    return null;
  }
}
