import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";

let client: S3Client | undefined;

function getBucket(): string {
  const bucket = process.env.MINIO_BUCKET;
  if (!bucket) {
    throw new Error("MINIO_BUCKET must be set");
  }
  return bucket;
}

function getClient(): S3Client {
  if (client) {
    return client;
  }

  const configuredEndpoint = process.env.MINIO_ENDPOINT;
  const accessKey = process.env.MINIO_ACCESS_KEY;
  const secretKey = process.env.MINIO_SECRET_KEY;
  if (!configuredEndpoint || !accessKey || !secretKey) {
    throw new Error(
      "MINIO_ENDPOINT, MINIO_ACCESS_KEY and MINIO_SECRET_KEY must be set",
    );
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

export async function putSheetImage(input: {
  key: string;
  body: Buffer;
  contentType: string;
  sha256: string;
}): Promise<void> {
  await getClient().send(
    new PutObjectCommand({
      Bucket: getBucket(),
      Key: input.key,
      Body: input.body,
      ContentType: input.contentType,
      Metadata: { sha256: input.sha256 },
    }),
  );
}

export async function deleteSheetImage(key: string): Promise<void> {
  await getClient().send(
    new DeleteObjectCommand({
      Bucket: getBucket(),
      Key: key,
    }),
  );
}

export async function getSheetImage(key: string): Promise<{
  buffer: Buffer;
  contentType: string;
}> {
  const response = await getClient().send(
    new GetObjectCommand({
      Bucket: getBucket(),
      Key: key,
    }),
  );
  if (!response.Body) {
    throw new Error("Empty sheet image returned from object storage.");
  }
  const bytes = await response.Body.transformToByteArray();
  return {
    buffer: Buffer.from(bytes),
    contentType: response.ContentType ?? "image/png",
  };
}
