import assert from "node:assert/strict";
import { test } from "node:test";
import {
  avatarStorageKey,
  cardAttachmentStorageKey,
  noteAttachmentStorageKey,
  orgLogoStorageKey,
  storageProbeKey,
} from "./keys.js";

void test("upload storage keys are nested under purpose-specific directories", () => {
  assert.match(
    avatarStorageKey("user/../bad id", ".JPG"),
    /^avatars\/user_.._bad_id\/[0-9a-f-]{36}\.jpg$/,
  );
  assert.match(cardAttachmentStorageKey("card/../bad id", ".PDF"), /^cards\/card_.._bad_id\/[0-9a-f-]{36}\.pdf$/);
  assert.match(noteAttachmentStorageKey("note/../bad id", "txt"), /^notes\/note_.._bad_id\/[0-9a-f-]{36}\.txt$/);
  assert.match(orgLogoStorageKey("Png"), /^org\/logo\/[0-9a-f-]{36}\.png$/);
  assert.match(storageProbeKey(), /^system\/storage-tests\/[0-9a-f-]{36}\.txt$/);
});
