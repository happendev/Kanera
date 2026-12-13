import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { env } from "../../env.js";
import { createLocalStorage } from "./local.js";

// Regression guard for path traversal: the storage key allowlist keeps "." characters, so "..
// segments must be rejected outright rather than joined into the tenant directory.
void test("local storage rejects traversing keys before touching the filesystem", async () => {
  const storage = createLocalStorage("00000000-0000-4000-8000-000000000001");
  for (const key of ["../../etc/passwd", "cards/../../../etc/passwd", "./x", "a//b", "../x"]) {
    await assert.rejects(storage.getObject(key), /invalid storage key/, key);
    await assert.rejects(storage.get(key), /invalid storage key/, key);
    await assert.rejects(storage.delete(key), /invalid storage key/, key);
    await assert.rejects(storage.put(key, Buffer.from("x"), "text/plain"), /invalid storage key/, key);
  }
});

void test("local storage serves an empty file as an empty body", async () => {
  const previous = env.UPLOADS_DIR;
  env.UPLOADS_DIR = await mkdtemp(path.join(tmpdir(), "kanera-local-storage-"));
  try {
    const storage = createLocalStorage("00000000-0000-4000-8000-000000000002");
    await storage.put("attachments/empty.txt", Buffer.alloc(0), "text/plain");
    const object = await storage.getObject("attachments/empty.txt");
    assert.equal(object.contentLength, 0);
    assert.equal(object.totalLength, 0);
    const chunks: Buffer[] = [];
    for await (const chunk of object.body) chunks.push(chunk as Buffer);
    assert.equal(Buffer.concat(chunks).length, 0);
  } finally {
    await rm(env.UPLOADS_DIR, { recursive: true, force: true });
    env.UPLOADS_DIR = previous;
  }
});
