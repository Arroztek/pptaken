// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { type BlobInfo, type BlobPutOptions, type BlobStore, limitExceeded } from "@pptaken/core";

export interface S3Options {
  bucket: string;
  region: string;
  endpoint?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
  forcePathStyle: boolean;
}

const PREFIX = "pptaken/sha256/";
const valid = (hash: string) => /^[0-9a-f]{64}$/.test(hash);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const MAX_BYTES = 10 * 1024 * 1024;
function check(size: number, max = MAX_BYTES) {
  if (size > max) throw limitExceeded("Blob too large", max, size, { unit: "bytes" });
}
function absent(e: unknown) {
  return e instanceof Error && (e.name === "NoSuchKey" || e.name === "NotFound");
}

/** One private bucket per instance. Never expose credentials or signed URLs to viewers. */
export class S3BlobStore implements BlobStore {
  private readonly client: S3Client;
  private readonly bucket: string;
  constructor({ bucket, ...config }: S3Options) {
    this.bucket = bucket;
    this.client = new S3Client({
      ...config,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      maxAttempts: 3,
    });
  }
  close() {
    this.client.destroy();
  }
  private object(hash: string) {
    return { Bucket: this.bucket, Key: PREFIX + hash };
  }
  async ready() {
    await this.client.send(
      new ListObjectsV2Command({ Bucket: this.bucket, Prefix: PREFIX, MaxKeys: 1 }),
      { abortSignal: AbortSignal.timeout(5000) },
    );
  }
  async put(bytes: Uint8Array, options: BlobPutOptions = {}) {
    check(bytes.length, Math.min(options.maxBytes ?? MAX_BYTES, MAX_BYTES));
    const body = Buffer.from(bytes);
    const sha256 = digest(body);
    // Replacing with identical bytes also refreshes the GC grace period, like blob-fs.
    await this.client.send(
      new PutObjectCommand({
        ...this.object(sha256),
        Body: body,
        ContentType: "application/octet-stream",
      }),
    );
    return { sha256, bytes: body.length };
  }
  async putStream(chunks: AsyncIterable<Uint8Array>, options: BlobPutOptions = {}) {
    // The object key is content-derived; bound the buffer before starting an atomic PUT.
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of chunks) {
      size += chunk.length;
      check(size, Math.min(options.maxBytes ?? MAX_BYTES, MAX_BYTES));
      if (chunk.length) parts.push(Buffer.from(chunk));
    }
    return this.put(Buffer.concat(parts, size), options);
  }
  async has(hash: string) {
    if (!valid(hash)) return false;
    try {
      await this.client.send(new HeadObjectCommand(this.object(hash)));
      return true;
    } catch (e) {
      if (absent(e)) return false;
      throw e;
    }
  }
  async getStream(hash: string) {
    if (!valid(hash)) return null;
    try {
      const { Body } = await this.client.send(new GetObjectCommand(this.object(hash)));
      if (!Body) throw new Error("S3 returned no body");
      return verifiedStream(Body as AsyncIterable<Uint8Array>, hash);
    } catch (e) {
      if (absent(e)) return null;
      throw e;
    }
  }
  async get(hash: string) {
    const stream = await this.getStream(hash);
    if (!stream) return null;
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    return new Uint8Array(Buffer.concat(chunks));
  }
  async delete(hash: string) {
    if (!(await this.has(hash))) return false;
    await this.client.send(new DeleteObjectCommand(this.object(hash)));
    return true;
  }
  async *list(): AsyncIterable<BlobInfo> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: PREFIX, ContinuationToken: token }),
      );
      for (const entry of page.Contents ?? []) {
        const sha256 = entry.Key?.slice(PREFIX.length);
        if (!sha256 || !valid(sha256)) continue;
        if (!entry.LastModified || entry.Size === undefined)
          throw new Error("Incomplete S3 object metadata");
        yield { sha256, bytes: entry.Size, createdAt: entry.LastModified.getTime() };
      }
      if (page.IsTruncated && (!page.NextContinuationToken || token === page.NextContinuationToken))
        throw new Error("Incomplete S3 listing");
      token = page.NextContinuationToken;
    } while (token);
  }
}

async function* verifiedStream(body: AsyncIterable<Uint8Array>, hash: string) {
  let size = 0;
  const actual = createHash("sha256");
  for await (const part of body) {
    size += part.length;
    check(size);
    actual.update(part);
    yield part;
  }
  if (actual.digest("hex") !== hash) throw new Error("S3 object failed integrity check");
}
