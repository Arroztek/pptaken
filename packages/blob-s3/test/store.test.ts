// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { CreateBucketCommand, DeleteBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { runBlobStoreContract } from "@pptaken/testing";
import { describe, expect, it } from "vitest";
import { S3BlobStore } from "../src/index.js";

const endpoint = process.env.PPTAKEN_TEST_S3_ENDPOINT;
const config = {
  region: "us-east-1",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
  ...(endpoint ? { endpoint } : {}),
};
it("rejects oversize writes and malformed keys before sending any requests", async () => {
  const store = new S3BlobStore({ ...config, bucket: "unused" });
  try {
    expect(await store.get("../secret")).toBeNull();
    await expect(store.put(new Uint8Array(5), { maxBytes: 4 })).rejects.toThrow();
  } finally {
    store.close();
  }
});
describe.runIf(endpoint)("S3 emulator", () => {
  runBlobStoreContract("blob-s3", async () => {
    const bucket = `test-${randomUUID()}`;
    const admin = new S3Client(config);
    await admin.send(new CreateBucketCommand({ Bucket: bucket }));
    const store = new S3BlobStore({ ...config, bucket });
    return {
      store,
      cleanup: async () => {
        try {
          for await (const item of store.list()) await store.delete(item.sha256);
          await admin.send(new DeleteBucketCommand({ Bucket: bucket }));
        } finally {
          store.close();
          admin.destroy();
        }
      },
    };
  });
});
