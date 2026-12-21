// SPDX-License-Identifier: AGPL-3.0-or-later
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { optimizeImage } from "../src/images.js";

describe("image optimization", () => {
  it("fits the slide after EXIF rotation and strips EXIF", async () => {
    const photo = await sharp({
      create: { width: 2400, height: 1200, channels: 3, background: "red" },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const output = await optimizeImage(photo, 4_000_000);
    const info = await sharp(output).metadata();
    expect(info).toMatchObject({ width: 540, height: 1080, format: "webp" });
    expect(info.exif).toBeUndefined();
    await expect(optimizeImage(photo, 100)).rejects.toMatchObject({ code: "UNSUPPORTED_MEDIA" });
  });
  it("keeps animation frames intact", async () => {
    const gif = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
      raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
    })
      .gif({ delay: [100, 100] })
      .toBuffer();
    expect((await sharp(gif).metadata()).pages).toBe(2);
    expect(await optimizeImage(gif, 100)).toEqual(gif);
  });
});
