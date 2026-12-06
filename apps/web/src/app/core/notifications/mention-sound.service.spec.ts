import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MentionSoundService } from "./mention-sound.service";

describe("MentionSoundService", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    delete (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext;
  });

  it("swallows Web Audio playback errors", () => {
    class FailingAudioContext {
      readonly state: AudioContextState = "running";
      readonly currentTime = 0;
      resume = vi.fn(() => Promise.resolve());
      createOscillator = vi.fn(() => {
        throw new Error("audio failed");
      });
      createGain = vi.fn();
      readonly destination = {};
    }
    (window as unknown as { AudioContext: typeof FailingAudioContext }).AudioContext = FailingAudioContext;
    const service = TestBed.inject(MentionSoundService);

    expect(() => service.playMention()).not.toThrow();
  });

  // Browser E2E cannot deterministically hold the autoplay resume promise open.
  // Muting while it is pending must suppress the queued notification too.
  it("stays silent when muted while audio is resuming", async () => {
    let resumeAudio!: () => void;
    const resumed = new Promise<void>((resolve) => { resumeAudio = resolve; });
    const createOscillator = vi.fn();
    class SuspendedAudioContext {
      readonly state: AudioContextState = "suspended";
      readonly currentTime = 0;
      resume = () => resumed;
      createOscillator = createOscillator;
    }
    (window as unknown as { AudioContext: typeof SuspendedAudioContext }).AudioContext = SuspendedAudioContext;
    const service = TestBed.inject(MentionSoundService);
    service.playMention();
    service.setSound("none");
    resumeAudio();
    await resumed;
    expect(createOscillator).not.toHaveBeenCalled();
    service.playMention();
    expect(createOscillator).not.toHaveBeenCalled();
  });
});
