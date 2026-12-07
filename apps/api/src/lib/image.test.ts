import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { generateThumbnail } from "./image.js";

function rgb(hex: string | null): [number, number, number] {
  assert.match(hex ?? "", /^#[0-9a-f]{6}$/);
  return [Number.parseInt(hex!.slice(1, 3), 16), Number.parseInt(hex!.slice(3, 5), 16), Number.parseInt(hex!.slice(5, 7), 16)];
}

void test("animated GIF thumbnails use only the first frame and become JPEG", async () => {
  const source = Buffer.from(
    "R0lGODlhAgACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACH/C0ltYWdlTWFnaWNrDmdhbW1hPTAuNDU0NTQ1ACwAAAAAAgACAAACAoRRACH5BAAKAAAAIf8LSW1hZ2VNYWdpY2sOZ2FtbWE9MC40NTQ1NDUALAAAAAACAAIAgAAA/wAAAAIChFEAOw==",
    "base64",
  );

  const thumbnail = await generateThumbnail(source, "image/gif");
  const sourceMetadata = await sharp(source, { animated: true }).metadata();
  const metadata = await sharp(thumbnail.buffer).metadata();
  const { dominant } = await sharp(thumbnail.buffer).stats();

  assert.equal(sourceMetadata.pages, 2);
  assert.equal(thumbnail.mimeType, "image/jpeg");
  assert.equal(thumbnail.ext, "jpg");
  assert.equal(metadata.pages ?? 1, 1);
  assert.ok(dominant.r > dominant.b, "the red first frame should be selected instead of the blue second frame");
  const [red, , blue] = rgb(thumbnail.dominantColor);
  assert.ok(red > blue, "the stored colour should also come from the red first-frame thumbnail");
});
