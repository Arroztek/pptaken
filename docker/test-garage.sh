#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Run from the repository root with a local Docker engine. Only disposable test volumes are removed.
set -eu
project="pptaken-garage-test-$$"
dc() { docker compose -p "$project" -f docker/compose.source.yaml "$@"; }
trap 'dc down -v' EXIT
export PPTAKEN_STORAGE_DRIVER=garage
dc build
dc up -d --wait garage
dc run --rm --no-deps -e PPTAKEN_STORAGE_DRIVER=filesystem pptaken node --input-type=module -e '
  import {openSqliteStorage} from "@pptaken/storage-sqlite";
  import {openFsBlobStore} from "@pptaken/blob-fs";
  const db=openSqliteStorage({filename:"/data/pptaken.db"});
  await db.close();
  const store=await openFsBlobStore({root:"/data/blobs"});
  await store.put(Buffer.from("legacy-image-test"));
'
dc up -d --wait --wait-timeout 90
dc stop pptaken
dc restart garage
dc up -d --wait --wait-timeout 90
dc exec -T pptaken wget -qO- http://127.0.0.1:8080/readyz
dc exec -T pptaken pptaken backup /tmp/snapshot
dc exec -T pptaken sh -ec '
  hash=dd3ad6717a4aa961700e3c04b8b04432cfe9f9b03111a0ca7ea1a30adbfc0f68
  cmp "/data/blobs/sha256/dd/$hash" "/tmp/snapshot/blobs/sha256/dd/$hash"
'
