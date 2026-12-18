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

  describe("agent sounds", () => {
    function installRecordingAudio() {
      const tones: { type: OscillatorType; frequencies: number[] }[] = [];
      class RecordingAudioContext {
        readonly state: AudioContextState = "running";
        currentTime = 0;
        readonly destination = {};
        resume = () => Promise.resolve();
        createOscillator = () => {
          const tone = { type: "sine" as OscillatorType, frequencies: [] as number[] };
          tones.push(tone);
          return {
            set type(value: OscillatorType) { tone.type = value; },
            frequency: { setValueAtTime: (value: number) => tone.frequencies.push(value) },
            connect: vi.fn(), start: vi.fn(), stop: vi.fn(),
          };
        };
        createGain = () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() });
      }
      (window as unknown as { AudioContext: typeof RecordingAudioContext }).AudioContext = RecordingAudioContext;
      return tones;
    }

    it("plays a distinct triangle-wave motif for agent work by default", async () => {
      const tones = installRecordingAudio();
      const service = TestBed.inject(MentionSoundService);
      expect(service.agentSound()).toBe("signal");

      service.playMention("agent");
      await vi.waitFor(() => expect(tones.length).toBeGreaterThan(0));

      expect(tones.every((tone) => tone.type === "triangle")).toBe(true);
      expect(tones.map((tone) => tone.frequencies[0])).toEqual([987.77, 987.77]);
    });

    it("plays the people sound for agents when set to match, and nothing when muted", async () => {
      const tones = installRecordingAudio();
      const service = TestBed.inject(MentionSoundService);
      service.setAgentSound("match");
      service.playMention("agent");
      await vi.waitFor(() => expect(tones.length).toBe(2));
      expect(tones.map((tone) => [tone.type, tone.frequencies[0]])).toEqual([["sine", 880], ["sine", 1174.66]]);
      expect(localStorage.getItem("kanera:agent-notification-sound")).toBe("match");

      service.setSound("none");
      expect(service.agentEnabled()).toBe(false);
      service.setAgentSound("relay");
      expect(service.agentEnabled()).toBe(true);
      service.setAgentSound("none");
      service.setAgentSound("bogus");
      expect(service.agentSound()).toBe("none");
    });

    it("keeps agents silent for people who already muted notification sounds", () => {
      localStorage.setItem("kanera:notification-sound", "none");
      const service = TestBed.inject(MentionSoundService);
      expect(service.agentSound()).toBe("none");
    });

    it.each(["circuit", "match", "none"])("restores a saved %s agent sound", (saved) => {
      localStorage.setItem("kanera:agent-notification-sound", saved);
      expect(TestBed.inject(MentionSoundService).agentSound()).toBe(saved);
    });

    it("leaves people sounds alone and silences only agents when the agent sound is off", async () => {
      const tones = installRecordingAudio();
      const service = TestBed.inject(MentionSoundService);
      service.setAgentSound("none");
      expect(service.agentEnabled()).toBe(false);

      service.playMention("agent");
      service.playMention();
      await vi.waitFor(() => expect(tones.length).toBe(2));

      expect(tones.map((tone) => [tone.type, tone.frequencies[0]])).toEqual([["sine", 880], ["sine", 1174.66]]);
    });
  });
});
