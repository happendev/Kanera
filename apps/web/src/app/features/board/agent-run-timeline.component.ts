import { CdkTrapFocus } from "@angular/cdk/a11y";
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from "@angular/core";
import type { WireAgentRun } from "@kanera/shared/events";
import { AgentIconPipe } from "../../shared/agent-icon.pipe";
import { formatDate, formatDateTime, formatTime } from "../../shared/date-format";
import { localDateKey, toTimestampMs } from "../../shared/day-key.util";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { groupRunSteps, isLiveRun, runDurationMs, runEndMs, stepDurationMs, timelineSegments, timelineTicks, type TimelineSegment } from "./agent-run-view";
import { agentRunStatusIcon, agentRunStatusLabel, agentRunStepIcon, agentRunStepStatusLabel } from "./card-detail-text.util";
import { formatTrackedDuration } from "./time-in-progress.util";

const MAX_TICKS = 8;
/** Shares of the axis a bar needs before its text fits. Narrower bars keep their tooltip. */
const NUMBER_WIDTH = 3;
const OUTCOME_WIDTH = 10;

/** An agent run's steps on a time axis: what overlapped, and where retries went. */
@Component({
  selector: "k-agent-run-timeline",
  standalone: true,
  imports: [AgentIconPipe, CdkTrapFocus, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./agent-run-timeline.component.html",
  styleUrl: "./agent-run-timeline.component.scss",
})
export class AgentRunTimelineComponent {
  private readonly now = inject(MinuteClockService).now;

  readonly run = input.required<WireAgentRun>();
  readonly updateCount = input(0);
  readonly closed = output<void>();

  readonly statusLabel = computed(() => agentRunStatusLabel(this.run()));
  readonly statusIcon = computed(() => agentRunStatusIcon(this.run()));
  private readonly startMs = computed(() => toTimestampMs(this.run().startedAt) ?? this.now());
  // A run that has only just started still needs an axis with some length.
  private readonly endMs = computed(() => Math.max(this.startMs() + 60_000, runEndMs(this.run(), this.now())));
  readonly rangeText = computed(() => {
    const start = formatDateTime(this.startMs());
    if (isLiveRun(this.run())) return $localize`:When an AI agent run that is still going started:Since ${start}:time:`;
    const end = localDateKey(new Date(this.startMs())) === localDateKey(new Date(this.endMs())) ? formatTime(this.endMs()) : formatDateTime(this.endMs());
    return $localize`:When an AI agent run started and ended:${start}:start: to ${end}:end:`;
  });
  readonly durationText = computed(() => formatTrackedDuration(runDurationMs(this.run(), this.now())));
  readonly stepsText = computed(() => {
    const groups = groupRunSteps(this.run().steps);
    const done = groups.filter(({ step }) => step.status === "done" || step.status === "skipped").length;
    return $localize`:How many of an AI agent run's steps are finished, e.g. "3 of 4":${done}:done: of ${groups.length}:total:`;
  });
  readonly retries = computed(() => this.run().steps.reduce((total, step) => total + Math.max(0, step.attempts.length - 1), 0));
  readonly ticks = computed(() => {
    const start = this.startMs();
    const span = this.endMs() - start;
    return timelineTicks(start, this.endMs(), MAX_TICKS).map((at) => {
      const date = new Date(at);
      // On a run longer than a day, midnight names the day so the clock times stay unambiguous.
      const midnight = date.getHours() === 0 && date.getMinutes() === 0;
      return { at, left: ((at - start) / span) * 100, label: midnight && span > 86_400_000 ? formatDate(date) : formatTime(date) };
    });
  });
  readonly rows = computed(() => this.run().steps.map((step) => {
    const duration = stepDurationMs(step, this.endMs());
    const segments = timelineSegments(step, this.startMs(), this.endMs());
    return {
      step,
      icon: agentRunStepIcon(step.status),
      statusLabel: agentRunStepStatusLabel(step.status),
      duration: duration === null ? null : formatTrackedDuration(duration),
      segments: segments.map((segment) => ({
        ...segment,
        text: this.segmentText(segment, segments.length),
        tooltip: this.segmentTooltip(segment, segments.length),
      })),
    };
  }));
  readonly hasRunning = computed(() => this.run().steps.some((step) => step.attempts.some((attempt) => attempt.status === "running")));
  readonly hasStopped = computed(() => this.run().steps.some((step) => step.attempts.some((attempt) => attempt.status === "failed" || attempt.status === "skipped")));

  onEscape(event: Event) {
    // The card drawer closes on an Escape nobody handled; this one belongs to the dialog.
    event.preventDefault();
    event.stopPropagation();
    this.closed.emit();
  }

  private segmentText(segment: TimelineSegment, attempts: number): string {
    if (attempts < 2 || segment.width < NUMBER_WIDTH) return "";
    return segment.status === "done" && segment.width >= OUTCOME_WIDTH
      ? $localize`:On a timeline bar, the attempt number that succeeded, e.g. "9 passed":${segment.number}:number: passed`
      : String(segment.number);
  }

  private segmentTooltip(segment: TimelineSegment, attempts: number): string {
    const range = `${formatTime(segment.startMs)}–${formatTime(segment.endMs)}`;
    const text = `${agentRunStepStatusLabel(segment.status)} · ${range} · ${formatTrackedDuration(segment.endMs - segment.startMs)}`;
    return attempts < 2 ? text : `${$localize`:Under a step of an AI agent run that is being retried:Attempt ${segment.number}:number:`} · ${text}`;
  }
}
