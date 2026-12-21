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

## Optional S3 backend

By default the instance stores objects under `PPTAKEN_DATA_DIR/blobs`. SQLite and the instance secret always stay in the data directory. Use a dedicated private bucket per instance, with list access and read, write and delete permissions on `pptaken/sha256/`. Create the bucket before use. Example for an S3-compatible endpoint:

```dotenv
PPTAKEN_STORAGE_DRIVER=s3
PPTAKEN_S3_BUCKET=pptaken
PPTAKEN_S3_ENDPOINT=https://objects.example.org
PPTAKEN_S3_REGION=us-east-1
PPTAKEN_S3_PATH_STYLE=true
```

Supply `PPTAKEN_S3_ACCESS_KEY` and `PPTAKEN_S3_SECRET_KEY` together via the deployment's secret manager, or omit both to use AWS SDK credentials. For AWS omit the endpoint and set the bucket region. Use TLS outside trusted private networks. Both Docker Compose examples forward the PPTaken variables.

## Move an existing instance

1. With the old backend configured, run `pptaken backup ./before-migration` into a new directory. Stop all writers, including maintenance jobs.
2. Set the S3 variables above for the migration command. Use the same data directory as the server. Run `pptaken migrate-blobs to-s3` for local → S3 or `pptaken migrate-blobs from-s3` for S3 → local. Both commands require `PPTAKEN_STORAGE_DRIVER=s3`.
3. Confirm the verified object count against the source. The command copies all listed objects, verifies SHA-256 on both sides and keeps the source. It can be rerun after an interruption. It does not verify database references to objects already missing from the source.
4. Set the destination driver (`s3` or `filesystem`), restart and check `/readyz` and a presentation with images. Keep the source until verified. Switching the driver alone does not transfer data. To roll back after new writes, stop and copy back first.

An S3-backed `pptaken backup` writes a portable local `pptaken.db` and `blobs/` copy. Restore with the filesystem driver first. The instance secret is separate from this backup.