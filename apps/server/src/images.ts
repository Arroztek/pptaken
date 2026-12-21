// SPDX-License-Identifier: AGPL-3.0-or-later
import { DomainError } from "@pptaken/core";
import sharp from "sharp";

// Decode only already-sniffed raster input. Bound concurrent native allocations as well as pixel count.
let active = 0;
export async function optimizeImage(bytes: Uint8Array, maxPixels: number): Promise<Uint8Array> {
  if (active >= 2)
    throw new DomainError("RATE_LIMITED", "Image processors are busy", {
      retryable: true,
      hint: "Retry the upload in a moment.",
    });
  active++;
  try {
    const image = sharp(bytes, {
      limitInputPixels: maxPixels,
      failOn: "error",
      sequentialRead: true,
    });
    const meta = await image.metadata();
    // Re-encoding the first frame alone would silently destroy an animation.
    if ((meta.pages ?? 1) > 1) return bytes;
    const resized = image
      .autoOrient()
      .resize({ width: 1920, height: 1080, fit: "inside", withoutEnlargement: true })
      .timeout({ seconds: 12 });
    // Sharp drops metadata by default. Preserve alpha and use AVIF for AVIF sources.
    return await (meta.format === "heif"
      ? resized.avif({ quality: 65, effort: 3 })
      : resized.webp({ quality: 87, effort: 4 })
    ).toBuffer();
  } catch {
    throw new DomainError("UNSUPPORTED_MEDIA", "Cannot decode or optimize this image", {
      hint: "Use a complete PNG, JPEG, WebP, AVIF or GIF within the size limits.",
    });
  } finally {
    active--;
  }
}
