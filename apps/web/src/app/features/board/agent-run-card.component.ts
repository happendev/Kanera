import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import type { AgentRunUpdateRow, AgentRunUpdatesResponse } from "@kanera/shared/dto";
import { SERVER_EVENTS, type WireAgentRun, type WireBoardMemberUser } from "@kanera/shared/events";
import type { AgentRunStep } from "@kanera/shared/schema";
import { ApiClient } from "../../core/api/api.client";
import { icu } from "../../core/i18n/icu";
import { registerSocketHandlers } from "../../core/realtime/socket-handlers";
import { SocketService } from "../../core/realtime/socket.service";
import { AgentIconPipe } from "../../shared/agent-icon.pipe";
import { formatDateTime, formatRelativeTime, formatTime } from "../../shared/date-format";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { AgentRunTimelineComponent } from "./agent-run-timeline.component";
import { blockedSinceMs, groupRunSteps, isLiveRun, mergeRunNotes, runDurationMs, runEndMs, runNoteFromFeed, stepDurationMs, type RunStepGroup } from "./agent-run-view";
import { agentRunStartedLabel, agentRunStatusIcon, agentRunStatusLabel, agentRunStepIcon, agentRunStepStatusLabel } from "./card-detail-text.util";
import { DescriptionViewerComponent } from "./description-viewer.component";
import { formatTrackedDuration } from "./time-in-progress.util";

const LATEST_NOTES = 3;
// In the compact card, counting the one in the tinted box.
const COMPACT_NOTES = 2;
const STEP_NOTES = 5;
// Every note is a rendered markdown view, and a long run has hundreds, so the log opens in pages.
const LOG_PAGE = 20;

interface StepView {
  id: string;
  step: AgentRunStep;
  icon: string;
  statusLabel: string;
  duration: string | null;
  line: string | null;
  subagents: { step: AgentRunStep; icon: string; statusLabel: string; duration: string | null }[];
  subagentText: string | null;
  notes: AgentRunUpdateRow[];
  earlierNotes: number;
  expandable: boolean;
  open: boolean;
}

/**
 * One agent run: where it is now, its steps, and its log. The run row itself comes from board state
 * and stays live there; the notes are loaded here when the card is shown, then kept live here too.
 */
@Component({
  selector: "k-agent-run-card",
  standalone: true,
  imports: [AgentIconPipe, AgentRunTimelineComponent, DescriptionViewerComponent, NgTemplateOutlet, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./agent-run-card.component.html",
  styleUrl: "./agent-run-card.component.scss",
})
export class AgentRunCardComponent {
  private readonly api = inject(ApiClient);
  private readonly sockets = inject(SocketService);
  private readonly now = inject(MinuteClockService).now;

  readonly run = input.required<WireAgentRun>();
  /** Drops the heading and frame, for a run opened under its own row in the list of earlier runs. */
  readonly nested = input(false);
  /** Only the state, title, current step and latest notes, for the card's Agent runs section. The rest is behind `viewMore`. */
  readonly compact = input(false);
  readonly hasOutcomeComment = input(false);
  readonly workspaceId = input<string | null>(null);
  readonly members = input<WireBoardMemberUser[]>([]);
  readonly openOutcomeComment = output<void>();
  readonly viewMore = output<void>();

  private readonly fetchedNotes = signal<readonly AgentRunUpdateRow[]>([]);
  // Kept apart from the fetched ones, so a note that arrives during the request is not overwritten by it.
  private readonly liveNotes = signal<readonly AgentRunUpdateRow[]>([]);
  readonly notesFailed = signal(false);
  readonly notes = computed(() => mergeRunNotes(this.fetchedNotes(), this.liveNotes()));
  readonly logOpen = signal(false);
  readonly logLimit = signal(LOG_PAGE);
  readonly timelineOpen = signal(false);
  private readonly toggledSteps = signal<ReadonlyMap<string, boolean>>(new Map());

  readonly live = computed(() => isLiveRun(this.run()));
  readonly statusLabel = computed(() => agentRunStatusLabel(this.run()));
  readonly statusIcon = computed(() => agentRunStatusIcon(this.run()));
  readonly startedLabel = computed(() => agentRunStartedLabel(this.run()));
  readonly timeText = computed(() => {
    const run = this.run();
    if (run.status === "stalled") return $localize`:Time an AI agent run that went silent last reported:Last seen ${formatTime(run.heartbeatAt)}:time:`;
    // A finished run stays on the card for weeks, where how old the result is matters more than how long it took.
    if (this.compact() && !this.live() && run.endedAt) return formatRelativeTime(run.endedAt, { now: new Date(this.now()) });
    return formatTrackedDuration(runDurationMs(run, this.now()));
  });

  /** What the reader should know first, in a tinted box: the question, what is happening now, or the newest note. */
  readonly headline = computed(() => {
    const run = this.run();
    if (run.status === "blocked") {
      return { kind: "question" as const, text: run.summary ?? $localize`:Shown on an AI agent run that needs a person but left no message:Waiting for your answer.` };
    }
    if (run.status !== "running") return null;
    if (run.now) return { kind: "now" as const, text: run.now };
    return run.summary ? { kind: "latest" as const, text: run.summary } : null;
  });
  /** Notes without the newest one when the tinted box already shows it, so it is not repeated below. */
  private readonly unboxedNotes = computed(() => {
    const box = this.headline();
    const notes = this.notes();
    // The compact card shows a stalled run's last note as its summary.
    if (this.compact() && !this.live() && notes[0]?.summary === this.run().summary) return notes.slice(1);
    return box && box.kind !== "now" && notes[0]?.summary === box.text ? notes.slice(1) : notes;
  });
  readonly checkedInText = computed(() => $localize`:When an AI agent last reported on its run, e.g. "Checked in 2m ago":Checked in ${formatRelativeTime(this.run().heartbeatAt, { now: new Date(this.now()) })}:time:`);
  readonly latestNoteTime = computed(() => formatRelativeTime(this.notes()[0]?.createdAt ?? this.run().heartbeatAt, { now: new Date(this.now()) }));
  readonly waitingText = computed(() => {
    if (this.run().status !== "blocked") return null;
    const since = blockedSinceMs(this.notes());
    return since === null ? null : $localize`:How long an AI agent has been waiting for a person's answer:Waiting ${formatTrackedDuration(Math.max(0, this.now() - since))}:duration: for an answer`;
  });

  readonly groups = computed(() => groupRunSteps(this.run().steps));
  readonly settledSteps = computed(() => this.groups().filter(({ step }) => step.status === "done" || step.status === "skipped").length);
  readonly progressText = computed(() => {
    const done = this.settledSteps();
    const total = this.groups().length;
    return $localize`:How many of an AI agent run's steps are finished, e.g. "3 of 4":${done}:done: of ${total}:total:`;
  });
  readonly stalledStep = computed(() => {
    if (this.run().status !== "stalled") return null;
    const index = this.groups().findIndex(({ step }) => step.status === "running");
    const group = this.groups()[index];
    return group ? { number: index + 1, total: this.groups().length, title: group.step.title } : null;
  });
  readonly showSteps = computed(() => this.groups().length > 0 && this.run().status !== "stalled");
  readonly steps = computed((): StepView[] => {
    const run = this.run();
    const endMs = runEndMs(run, this.now());
    const toggled = this.toggledSteps();
    const notes = this.unboxedNotes();
    // The compact card shows only the step being worked on, so none once the run has finished, and leaves what is inside it to the full run.
    const compact = this.compact();
    return this.groups().filter(({ step }) => !compact || (this.live() && step.status === "running")).map((group) => {
      const own = notes.filter((note) => note.stepId === group.step.id);
      const expandable = !compact && (own.length > 0 || group.subagents.length > 0);
      return {
        id: group.step.id,
        step: group.step,
        icon: run.status === "blocked" && group.step.status === "running" ? "message-question" : agentRunStepIcon(group.step.status),
        statusLabel: agentRunStepStatusLabel(group.step.status),
        duration: this.durationText(group.step, endMs),
        line: this.stepLine(group.step),
        subagents: group.subagents.map((step) => ({ step, icon: agentRunStepIcon(step.status), statusLabel: agentRunStepStatusLabel(step.status), duration: this.durationText(step, endMs) })),
        subagentText: this.subagentText(group),
        notes: own.slice(0, STEP_NOTES),
        earlierNotes: Math.max(0, own.length - STEP_NOTES),
        expandable,
        open: expandable && (toggled.get(group.step.id) ?? (run.status === "running" && group.step.status === "running")),
      };
    });
  });

  /** Notes shown under the box: in the compact card until the run finishes and its summary says it all, else while a run without steps is going, so it still reads as progress. */
  readonly latestNotes = computed(() => {
    if (this.compact() && !this.live() && this.run().status !== "stalled") return [];
    if (this.compact()) return this.unboxedNotes().slice(0, COMPACT_NOTES - (this.notes().length - this.unboxedNotes().length));
    if (this.groups().length || !this.live()) return [];
    return this.unboxedNotes().slice(0, LATEST_NOTES);
  });
  readonly earlierNotes = computed(() => this.unboxedNotes().length - this.latestNotes().length);
  readonly log = computed(() => this.notes().slice(0, this.logLimit()));
  readonly logRemaining = computed(() => Math.max(0, this.notes().length - this.logLimit()));
  // Live runs switch between steps and log as tabs; once a run has ended the steps are the record
  // and the log is a detail opened below them.
  readonly showTabs = computed(() => !this.compact() && this.run().status === "running" && this.groups().length > 0 && this.notes().length > 0);
  readonly showTimeline = computed(() => this.run().steps.some((step) => step.attempts.length > 0));

  constructor() {
    effect((onCleanup) => {
      const runId = this.runId();
      onCleanup(registerSocketHandlers(this.sockets.connect(), {
        [SERVER_EVENTS.CARD_FEED_ITEM_CREATED]: ({ item }) => {
          const note = runNoteFromFeed(item, runId);
          if (note) this.liveNotes.update((notes) => [...notes, note]);
        },
      }));
    });
    effect((onCleanup) => {
      const runId = this.runId();
      // Reload on reconnect: notes sent while offline are only in the feed if they fit its first page.
      if (!this.sockets.displayedOnline()) return;
      let current = true;
      onCleanup(() => { current = false; });
      untracked(() => void this.loadNotes(runId, () => current));
    });
  }

  private readonly runId = computed(() => this.run().id);

  private async loadNotes(runId: string, current: () => boolean) {
    this.notesFailed.set(false);
    try {
      const { updates } = await this.api.get<AgentRunUpdatesResponse>(`/agent-runs/${runId}/updates`);
      if (current()) this.fetchedNotes.set(updates);
    } catch {
      if (current()) this.notesFailed.set(true);
    }
  }

  retryNotes() {
    const runId = this.runId();
    void this.loadNotes(runId, () => this.runId() === runId);
  }

  toggleStep(step: StepView) {
    this.toggledSteps.update((map) => new Map(map).set(step.id, !step.open));
  }

  showMoreLog() {
    this.logLimit.update((limit) => limit + LOG_PAGE);
  }

  earlierText(count: number): string {
    return icu($localize`:Button on an AI agent run that shows its older notes:{count, plural, one {# earlier update} other {# earlier updates}}`, { count });
  }

  noteTime(note: AgentRunUpdateRow): string {
    return formatTime(note.createdAt);
  }

  noteFullTime(note: AgentRunUpdateRow): string {
    return formatDateTime(note.createdAt);
  }

  private durationText(step: AgentRunStep, endMs: number): string | null {
    const duration = stepDurationMs(step, endMs);
    return duration === null ? null : formatTrackedDuration(duration);
  }

  private stepLine(step: AgentRunStep): string | null {
    const attempts = step.attempts.length;
    const attempt = attempts < 2 ? null
      : step.status === "done"
        ? $localize`:Under a finished step of an AI agent run that needed retries:Passed on attempt ${attempts}:number:`
        : $localize`:Under a step of an AI agent run that is being retried:Attempt ${attempts}:number:`;
    return [attempt, step.detail].filter(Boolean).join(" · ") || null;
  }

  private subagentText({ subagents }: RunStepGroup): string | null {
    if (!subagents.length) return null;
    const working = subagents.filter((step) => step.status === "running").length;
    const finished = subagents.filter((step) => step.status === "done").length;
    return [
      icu($localize`:How many helper AI agents are on a step:{count, plural, one {# subagent} other {# subagents}}`, { count: subagents.length }),
      working ? icu($localize`:How many helper AI agents are busy:{count, plural, one {# working} other {# working}}`, { count: working }) : null,
      finished ? icu($localize`:How many helper AI agents are done:{count, plural, one {# finished} other {# finished}}`, { count: finished }) : null,
    ].filter(Boolean).join(" · ");
  }
}
