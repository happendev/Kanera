import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import JSZip from "jszip";
import { badRequest } from "../../../lib/errors.js";

const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 4_096;

/**
 * ExcelJS materializes every workbook member, including hidden sheets and media. Use its ZIP
 * reader to count actual output before loading the workbook model. Each entry streams into the
 * same byte budget, so neither the declared sizes nor the compression ratio decides what fits.
 */
export async function checkWorkbookSize(buffer: Buffer, maxBytes = MAX_EXPANDED_BYTES): Promise<void> {
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ENTRIES) throw badRequest("file too large");

  let remaining = maxBytes;
  for (const entry of entries) {
    if (entry.dir) continue;
    await pipeline(entry.nodeStream(), new Writable({
      write(chunk: Buffer, _encoding, done) {
        remaining -= chunk.length;
        done(remaining < 0 ? badRequest("file too large") : null);
      },
    }));
  }
}
