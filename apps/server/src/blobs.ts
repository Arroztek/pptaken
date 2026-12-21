// SPDX-License-Identifier: AGPL-3.0-or-later
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openFsBlobStore } from "@pptaken/blob-fs";
import { S3BlobStore, type S3Options } from "@pptaken/blob-s3";
import { type BlobStore, sha256Hex } from "@pptaken/core";
import type { ServerConfig } from "./config.js";

export const localBlobs = (dir: string) =>
  openFsBlobStore({ root: join(dir, "blobs"), maxBlobBytes: 10 * 1024 * 1024 });

function garageOptions(): S3Options {
  // Only this bucket's application key crosses the read-only volume, never Garage's RPC secret.
  const credentials = JSON.parse(readFileSync("/run/pptaken-garage/key.json", "utf8"));
  if (
    typeof credentials.accessKeyId !== "string" ||
    !/^GK[0-9a-f]{24}$/i.test(credentials.accessKeyId) ||
    typeof credentials.secretAccessKey !== "string" ||
    !/^[0-9a-f]{64}$/i.test(credentials.secretAccessKey)
  )
    throw new Error("Invalid local Garage credentials");
  return {
    bucket: "pptaken",
    region: "garage",
    endpoint: "http://garage:3900",
    forcePathStyle: true,
    credentials,
  };
}

// Run before opening SQLite or accepting writes. An interrupted copy resumes on the next start.
export async function prepareGarage(config: ServerConfig) {
  if (!config.garage) return;
  const options = garageOptions();
  const marker = join(config.dataDir, "garage-key-id");
  const id = options.credentials!.accessKeyId;
  const remote = new S3BlobStore(options);
  try {
    await remote.ready();
    if (existsSync(marker)) {
      if (readFileSync(marker, "utf8") !== id)
        throw new Error(
          "Local Garage identity changed. Restore the original Garage volume before starting.",
        );
      return;
    }
    if (existsSync(join(config.dataDir, "pptaken.db"))) {
      if (!existsSync(join(config.dataDir, "blobs", "sha256")))
        throw new Error(
          "Missing filesystem source. Check storage settings before enabling Garage.",
        );
      const count = await copyBlobs(await localBlobs(config.dataDir), remote);
      process.stderr.write(`Verified ${count} local blobs in Garage. Source retained.\n`);
    }
    writeFileSync(marker + ".tmp", id, { mode: 0o600 });
    renameSync(marker + ".tmp", marker);
  } finally {
    remote.close();
  }
}

export async function openBlobs(config: ServerConfig) {
  if (config.s3 || config.garage) {
    const store = new S3BlobStore(config.s3 ?? garageOptions());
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
  const direct = direction === "garage-to-s3" || direction === "s3-to-garage";
  if (
    (direct && !config.s3) ||
    (!direct &&
      (!(config.s3 || config.garage) || !(direction === "to-s3" || direction === "from-s3")))
  ) {
    process.stderr.write(
      "Use garage or s3 for to-s3|from-s3. Use s3 with Garage mounted for garage-to-s3|s3-to-garage. Stop the server before copying.\n",
    );
    return 2;
  }
  if (
    !existsSync(join(config.dataDir, "pptaken.db")) ||
    (direction === "to-s3" && !existsSync(join(config.dataDir, "blobs", "sha256")))
  ) {
    throw new Error("Missing database or source directory. Check PPTAKEN_DATA_DIR.");
  }
  const local = direct ? new S3BlobStore(garageOptions()) : await localBlobs(config.dataDir);
  const remote = new S3BlobStore(config.s3 ?? garageOptions());
  try {
    if (local instanceof S3BlobStore) await local.ready();
    await remote.ready();
    const forward = direction === "to-s3" || direction === "garage-to-s3";
    const count = forward ? await copyBlobs(local, remote) : await copyBlobs(remote, local);
    if (direction === "s3-to-garage" || (direction === "to-s3" && config.garage)) {
      const marker = join(config.dataDir, "garage-key-id");
      writeFileSync(marker + ".tmp", garageOptions().credentials!.accessKeyId, { mode: 0o600 });
      renameSync(marker + ".tmp", marker);
    }
    process.stderr.write(`Verified ${count} blobs (${direction}). Source retained.\n`);
    return 0;
  } finally {
    remote.close();
    if (local instanceof S3BlobStore) local.close();
  }
}
