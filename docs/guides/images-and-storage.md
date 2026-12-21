# Images from chat and S3 storage

Create the presentation first. Call `add_asset` with `presentation_id` and **one** of these inputs, then use the returned `ref` as the image source in `update_slides` (for example, `<img src="asset:…" alt="…">`). Never save temporary links in slide HTML.

| Input | Limit | Default processing |
| --- | --- | --- |
| `file` supplied by ChatGPT | 8 MiB | Optimize |
| `source: { url }` over HTTPS | 8 MiB | Original |
| `source: { base64, media_type }` | 1 MiB decoded | Original |

Set `optimize` explicitly to override the default. Static images are auto-oriented, fitted inside 1920×1080 without enlargement and encoded without the original metadata as WebP (AVIF for AVIF input). Multi-frame images retain the original bytes, including metadata. The content hash identifies the stored version. Uploading an original and an optimized version can produce different references.

## Connector support

[ChatGPT](https://developers.openai.com/plugins/reference) discovers `file` via `openai/fileParams`. Refresh the connector's tools after upgrading. The host supplies `download_url`, `file_id` and optionally `mime_type` and `file_name`. PPTaken fetches the file immediately, bypassing its shared download cache. The server's external fetch switch, network restrictions and host lists still apply. If the link expired, attach the file again. A generated image is usable directly only if ChatGPT offers it as a file to the connector.

[Claude's native uploads](https://claude.com/docs/connectors/building/files) use a different experimental extension, `io.modelcontextprotocol/files`. Manual URL connections cannot transfer native attachments. A directory listing, approved hosts and an eligible account are required. PPTaken does not advertise this extension. A future implementation needs `x-mcp-file`, per-call capability negotiation, an `input_required` response, an authenticated single-use upload target, and a second tool call that verifies the digest and binds the file to the same principal and presentation. An Anthropic file ID is not a download URL. Use HTTPS or base64 when the client has access to the actual source.

## Storage in Docker Compose

`garage` is the default for both Compose files. A single private Garage node runs on the same host. Compose builds it from `docker/garage/` using the pinned Garage binary. The first start creates a bucket and a read/write key. Only the application key is shared with PPTaken, read-only. No S3 port is published. Keep `pptaken-data` (SQLite and instance secret) and `garage-data` (objects and Garage state) together. The `garage-key` volume is regenerated from Garage on startup. One node has no replica: keep backups on another machine.

On the **first** Garage start with an existing filesystem database, PPTaken copies and verifies the local objects before serving requests. Stop other writers and back up first. Allow time and free space for a second copy. The original files stay in `/data/blobs`. A successful copy records the Garage key ID in `/data/garage-key-id`; restarts skip the copy and reject an unexpected replacement node. If a copy fails, correct the cause and restart. If you previously used external S3, keep `PPTAKEN_STORAGE_DRIVER=s3` until you explicitly migrate.

For `npx` and the server image run alone, the default is still `filesystem`. With Compose, set `PPTAKEN_STORAGE_DRIVER=filesystem` or `s3` to change the active backend. To omit the Garage service entirely **after migrating**, append `-f docker/compose.no-garage.yaml` (Compose 2.24.4+). Keep the same Compose project name and data volume.

## Switch providers

Run `pptaken backup` first. Stop PPTaken and all other writers while leaving Garage running. Use the same Compose file and project as the installation. For example, from a source checkout:

```sh
dc() { docker compose -f docker/compose.source.yaml "$@"; }
dc stop pptaken
# Configure the external bucket and credentials below in the environment first.
dc run --rm -e PPTAKEN_STORAGE_DRIVER=s3 pptaken pptaken migrate-blobs garage-to-s3
# After successful verification, persist PPTAKEN_STORAGE_DRIVER=s3 in the deployment.
dc up -d
```

| Source → destination | Driver for the command | `migrate-blobs` argument |
| --- | --- | --- |
| Garage → external S3 | `s3` | `garage-to-s3` |
| External S3 → Garage | `s3` | `s3-to-garage` |
| Garage → filesystem | `garage` | `from-s3` |
| Filesystem → Garage | `garage` | `to-s3` |
| External S3 → filesystem | `s3` | `from-s3` |
| Filesystem → external S3 | `s3` | `to-s3` |

Direct S3 copies pass one object at a time through the process, without a local staging directory. All commands verify SHA-256 at both ends and keep the source. They can resume interrupted copies. Check the object count against the source; an inventory cannot detect an object already missing from the source. Switch the persistent driver only after verification. Check `/readyz` and an existing presentation. A switch alone does not sync later writes: copy back before rolling back.

## External S3 configuration

Use a dedicated private bucket per instance with list access and read, write and delete permissions on `pptaken/sha256/`. Create the bucket first. For AWS S3 use the bucket region and omit `PPTAKEN_S3_ENDPOINT`. For Cloudflare R2 use the account S3 endpoint and region `auto`. For Backblaze B2 use the bucket's S3 endpoint and corresponding region.

```dotenv
PPTAKEN_STORAGE_DRIVER=s3
PPTAKEN_S3_BUCKET=pptaken
PPTAKEN_S3_ENDPOINT=https://objects.example.org
PPTAKEN_S3_REGION=us-east-1
PPTAKEN_S3_PATH_STYLE=true
```

Supply `PPTAKEN_S3_ACCESS_KEY` and `PPTAKEN_S3_SECRET_KEY` together via the deployment's secret manager, or omit both to use AWS SDK credentials. For AWS omit the endpoint and set the bucket region. Use TLS outside trusted private networks. Both Docker Compose examples forward the PPTaken variables.

An S3-backed `pptaken backup` writes a portable local `pptaken.db` and `blobs/` copy. Restore with the filesystem driver first. The instance secret is separate from this backup.