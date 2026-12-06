import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

/**
 * Worker-side S3-compatible client (ARCHITECTURE.md §1 "Storage:
 * S3-compatible (Cloudflare R2 / S3) | Signed URLs; content-addressed
 * keys"). Same shape as `apps/web/src/lib/s3.ts`'s `createS3Client()`/
 * `s3Bucket()`, duplicated here per the established M1 convention
 * (`apps/web/src/lib/queueClient.ts`'s own doc comment: cross-app
 * duplication beats a Files-allowed violation) -- apps/worker is a
 * different task's Files, so this file imports nothing from apps/web.
 * Config entirely from env (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY,
 * S3_SECRET_KEY) -- points at MinIO locally (infra/docker-compose.yml).
 */
export function createS3Client(): S3Client {
  return new S3Client({
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9000",
    region: "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? "",
      secretAccessKey: process.env.S3_SECRET_KEY ?? "",
    },
  });
}

export function s3Bucket(): string {
  return process.env.S3_BUCKET ?? "storyreel";
}

/**
 * Direct (non-presigned) upload: unlike `apps/web`'s `presignPutUrl` (the
 * browser has the bytes, the server only signs a URL), the worker already
 * holds the generated image bytes in memory, so it PUTs them straight to
 * S3 with no round trip through a signed URL.
 */
export async function putObject(
  key: string,
  body: Buffer,
  contentType: string,
  opts: { client?: S3Client } = {},
): Promise<void> {
  const client = opts.client ?? createS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: s3Bucket(),
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}
