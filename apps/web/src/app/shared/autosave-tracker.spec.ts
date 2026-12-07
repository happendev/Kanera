import { describe, expect, it } from "vitest";
import { AutosaveTracker } from "./autosave-tracker";

describe("AutosaveTracker", () => {
  it("rethrows a failed save so the caller can roll back, and shows the error", async () => {
    const tracker = new AutosaveTracker();
    await expect(tracker.track(() => Promise.reject(new Error("nope")))).rejects.toThrow("nope");
    expect(tracker.state()).toBe("error");
  });
});
