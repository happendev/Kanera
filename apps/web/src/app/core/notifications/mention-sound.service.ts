import { computed, Injectable, signal } from "@angular/core";
import { STORAGE_KEYS } from "../browser/browser-contracts";

type BrowserAudioContext = AudioContext & {
  state: AudioContextState;
};

const CHIME_START_DELAY_SECONDS = 0.01;
const PEOPLE_SOUNDS = ["default", "ripple", "bloom", "pebble"] as const;
const AGENT_SOUNDS = ["signal", "relay", "circuit"] as const;
type PeopleSound = (typeof PEOPLE_SOUNDS)[number];
type AgentSound = (typeof AGENT_SOUNDS)[number];
type NotificationSound = PeopleSound | "none";
// "match" plays the people sound so agent work can opt back into sounding the same.
type AgentNotificationSound = AgentSound | "match" | "none";
export type SoundSource = "people" | "agent";

type Tone = readonly [offset: number, frequency: number, duration: number, volume: number];

// Original Kanera motifs: soft sine tones with rounded attacks and short tails.
// Offsets, frequencies, durations and gains keep every motif below half a second.
const MOTIFS: Record<PeopleSound | AgentSound, readonly Tone[]> = {
  default: [[0, 880, 0.12, 0.09], [0.13, 1174.66, 0.18, 0.075]],
  ripple: [[0, 659.25, 0.16, 0.065], [0.09, 783.99, 0.18, 0.05], [0.18, 987.77, 0.22, 0.04]],
  bloom: [[0, 523.25, 0.28, 0.055], [0.04, 659.25, 0.28, 0.035], [0.12, 783.99, 0.28, 0.03]],
  pebble: [[0, 698.46, 0.10, 0.065], [0.12, 523.25, 0.20, 0.055]],
  // Agent motifs use a triangle wave and short, clipped notes so agent activity is
  // recognisable by ear and never mistaken for a person mentioning or assigning you.
  // A triangle wave carries less energy per unit of gain than a sine, and clipped notes leave
  // little time at full volume, so these gains are higher to land at the same loudness as the
  // people motifs (about -32 dBFS over the loudest 50 ms, measured with OfflineAudioContext).
  signal: [[0, 987.77, 0.06, 0.11], [0.09, 987.77, 0.11, 0.1]],
  relay: [[0, 987.77, 0.06, 0.135], [0.07, 1174.66, 0.06, 0.12], [0.14, 1479.98, 0.06, 0.108], [0.21, 1174.66, 0.08, 0.094]],
  circuit: [[0, 1174.66, 0.07, 0.08], [0.1, 880, 0.15, 0.087]],
};
const AGENT_WAVEFORM: OscillatorType = "triangle";

@Injectable({ providedIn: "root" })
export class MentionSoundService {
  readonly sound = signal<NotificationSound>(this.readSound());
  readonly agentSound = signal<AgentNotificationSound>(this.readAgentSound());
  readonly enabled = computed(() => this.sound() !== "none");
  readonly agentEnabled = computed(() => this.resolve("agent") !== null);
  readonly options: ReadonlyArray<{ value: NotificationSound; label: string }> = [
    { value: "default", label: $localize`:Notification sound:Default` },
    { value: "ripple", label: $localize`:Notification sound:Ripple` },
    { value: "bloom", label: $localize`:Notification sound:Bloom` },
    { value: "pebble", label: $localize`:Notification sound:Pebble` },
    { value: "none", label: $localize`:Notification sound:None` },
  ];
  readonly agentOptions: ReadonlyArray<{ value: AgentNotificationSound; label: string }> = [
    { value: "signal", label: $localize`:Agent notification sound:Signal` },
    { value: "relay", label: $localize`:Agent notification sound:Relay` },
    { value: "circuit", label: $localize`:Agent notification sound:Circuit` },
    { value: "match", label: $localize`:Agent notification sound:Same as notification sound` },
    { value: "none", label: $localize`:Agent notification sound:None` },
  ];

  private audioContext: BrowserAudioContext | null = null;
  private gestureListenersAttached = false;
  private unlocked = false;
  private chimePlayingUntil = 0;

  constructor() {
    this.attachGestureUnlock();
  }

  setSound(value: string): void {
    if (!this.options.some((option) => option.value === value)) return;
    this.sound.set(value as NotificationSound);
    try {
      localStorage.setItem(STORAGE_KEYS.NOTIFICATION_SOUND, value);
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
    if (this.anyEnabled()) this.attachGestureUnlock();
  }

  setAgentSound(value: string): void {
    if (!this.agentOptions.some((option) => option.value === value)) return;
    this.agentSound.set(value as AgentNotificationSound);
    try {
      localStorage.setItem(STORAGE_KEYS.AGENT_NOTIFICATION_SOUND, value);
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
    if (this.anyEnabled()) this.attachGestureUnlock();
  }

  playMention(source: SoundSource = "people"): void {
    if (!this.resolve(source)) return;
    try {
      const ctx = this.getAudioContext();
      if (!ctx) return;
      void this.playChime(ctx, source).catch(() => undefined);
    } catch {
      // Mention sound must never break realtime notification handling.
    }
  }

  private readSound(): NotificationSound {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.NOTIFICATION_SOUND);
      if (saved === "none" || PEOPLE_SOUNDS.includes(saved as PeopleSound)) return saved as NotificationSound;
      // Preserve existing opt-outs when upgrading from the old on/off control.
      return localStorage.getItem(STORAGE_KEYS.MENTION_SOUND_ENABLED) === "0" ? "none" : "default";
    } catch {
      return "default";
    }
  }

  private readAgentSound(): AgentNotificationSound {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.AGENT_NOTIFICATION_SOUND);
      // Field initialisers run before agentOptions exists, so validate against the constants.
      if (saved === "match" || saved === "none" || AGENT_SOUNDS.includes(saved as AgentSound)) return saved as AgentNotificationSound;
      // Someone who silenced notifications before agent sounds existed stays silent.
      return this.sound() === "none" ? "none" : "signal";
    } catch {
      return "signal";
    }
  }

  /** The motif and waveform to play for a source, or null when that source is silent. */
  private resolve(source: SoundSource): { motif: readonly Tone[]; waveform: OscillatorType } | null {
    const people = this.sound();
    const agent = source === "agent" ? this.agentSound() : "match";
    if (agent === "none") return null;
    if (agent !== "match") return { motif: MOTIFS[agent], waveform: AGENT_WAVEFORM };
    return people === "none" ? null : { motif: MOTIFS[people], waveform: "sine" };
  }

  private anyEnabled(): boolean {
    return this.enabled() || this.agentEnabled();
  }

  private attachGestureUnlock(): void {
    if (this.gestureListenersAttached || typeof window === "undefined") return;
    this.gestureListenersAttached = true;
    const unlock = () => {
      this.unlockAudio();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      this.gestureListenersAttached = false;
    };
    window.addEventListener("pointerdown", unlock, { once: true, passive: true });
    window.addEventListener("keydown", unlock, { once: true });
  }

  private unlockAudio(): void {
    if (this.unlocked || !this.anyEnabled()) return;
    try {
      const ctx = this.getAudioContext();
      if (!ctx) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      this.unlocked = true;
    } catch {
      // Browser audio support and autoplay policy differ; notification UI still works without sound.
    }
  }

  private getAudioContext(): BrowserAudioContext | null {
    if (this.audioContext) return this.audioContext;
    const AudioContextCtor = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioContextCtor) return null;
    this.audioContext = new AudioContextCtor() as BrowserAudioContext;
    return this.audioContext;
  }

  private async playChime(ctx: BrowserAudioContext, source: SoundSource): Promise<void> {
    if (ctx.state === "suspended") await ctx.resume();
    // Resolve after resuming: muting while autoplay is pending must still win.
    const sound = this.resolve(source);
    if (!sound) return;
    // A burst can contain many notification events. One chime communicates the
    // burst without overlapping sounds or making the user hear a long queue.
    if (ctx.currentTime < this.chimePlayingUntil) return;
    const start = ctx.currentTime + CHIME_START_DELAY_SECONDS;
    const { motif, waveform } = sound;
    this.chimePlayingUntil = start + Math.max(...motif.map(([offset, , duration]) => offset + duration + 0.03));
    for (const [offset, frequency, duration, volume] of motif) {
      this.playTone(ctx, start + offset, frequency, duration, volume, waveform);
    }
  }

  private playTone(ctx: BrowserAudioContext, start: number, frequency: number, duration: number, volume: number, waveform: OscillatorType): void {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();

    oscillator.type = waveform;
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.03);
  }
}

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}
