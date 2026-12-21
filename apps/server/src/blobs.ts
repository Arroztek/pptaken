// SPDX-License-Identifier: AGPL-3.0-or-later
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openFsBlobStore } from "@pptaken/blob-fs";
import { S3BlobStore } from "@pptaken/blob-s3";
import { type BlobStore, sha256Hex } from "@pptaken/core";
import type { ServerConfig } from "./config.js";

export const localBlobs = (dir: string) =>
  openFsBlobStore({ root: join(dir, "blobs"), maxBlobBytes: 10 * 1024 * 1024 });

export async function openBlobs(config: ServerConfig) {
  if (config.s3) {
    const store = new S3BlobStore(config.s3);
    return { store, ready: () => store.ready(), close: () => store.close() };
  }
  return {
    store: await localBlobs(config.dataDir),
    ready: async () => {
      if (!existsSync(join(config.dataDir, "blobs"))) throw new Error("blob directory missing");
    },
    close: () => {},
  };
}

/** Copy, never move. Verify both sides and never silently overwrite corrupt destination data. */
export async function copyBlobs(source: BlobStore, target: BlobStore) {
  let count = 0;
  for await (const entry of source.list()) {
    const data = await source.get(entry.sha256);
    if (!data || data.length !== entry.bytes || sha256Hex(data) !== entry.sha256)
      throw new Error(`Invalid source blob: ${entry.sha256}`);
    if (!(await target.has(entry.sha256))) await target.put(data);
    const copy = await target.get(entry.sha256);
    if (!copy || sha256Hex(copy) !== entry.sha256)
      throw new Error(`Invalid destination blob: ${entry.sha256}`);
    count++;
  }
  return count;
}

export async function migrateBlobs(config: ServerConfig, direction: string | undefined) {
  if (!config.s3 || !(direction === "to-s3" || direction === "from-s3")) {
    process.stderr.write(
      "Set PPTAKEN_STORAGE_DRIVER=s3 and use migrate-blobs to-s3|from-s3. Stop the server before copying.\n",
    );
    return 2;
  }
  if (
    !existsSync(join(config.dataDir, "pptaken.db")) ||
    (direction === "to-s3" && !existsSync(join(config.dataDir, "blobs", "sha256")))
  ) {
    throw new Error("Missing database or source directory. Check PPTAKEN_DATA_DIR.");
  }
  const local = await localBlobs(config.dataDir);
  const remote = new S3BlobStore(config.s3);
  try {
    await remote.ready();
    const count =
      direction === "to-s3" ? await copyBlobs(local, remote) : await copyBlobs(remote, local);
    process.stderr.write(`Verified ${count} blobs (${direction}). Source retained.\n`);
    return 0;
  } finally {
    remote.close();
  }
}
