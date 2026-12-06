import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * S3-compatible client (ARCHITECTURE.md §1 "Storage: S3-compatible
 * (Cloudflare R2 / S3) | Signed URLs; content-addressed keys", §12
 * "Uploads go directly to S3 with presigned URLs scoped to
 * projects/{id}/uploads/"). Config entirely from env (SKILL.md
 * Environment variables: S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY,
 * S3_SECRET_KEY) — points at MinIO locally (infra/docker-compose.yml).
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

/** Presigns a scoped PUT URL for `key` (caller builds the key, e.g. `projects/{id}/refs/{uuid}`). */
export async function presignPutUrl(
  key: string,
  opts: { contentType?: string; expiresInSec?: number; client?: S3Client } = {},
): Promise<string> {
  const client = opts.client ?? createS3Client();
  const command = new PutObjectCommand({
    Bucket: s3Bucket(),
    Key: key,
    ContentType: opts.contentType,
  });
  return getSignedUrl(client, command, { expiresIn: opts.expiresInSec ?? 900 });
}

/**
 * Presigns a short-lived GET URL for `key` — the bucket has no public-read
 * policy (infra/docker-compose.yml's `minio-create-bucket` job only runs
 * `s3 mb`, nothing else), so an `Asset`'s `storageKey` is never directly
 * browser-fetchable; a route checking project ownership redirects here
 * instead of exposing the bucket itself.
 */
export async function presignGetUrl(
  key: string,
  opts: { expiresInSec?: number; client?: S3Client } = {},
): Promise<string> {
  const client = opts.client ?? createS3Client();
  const command = new GetObjectCommand({ Bucket: s3Bucket(), Key: key });
  return getSignedUrl(client, command, { expiresIn: opts.expiresInSec ?? 300 });
}
