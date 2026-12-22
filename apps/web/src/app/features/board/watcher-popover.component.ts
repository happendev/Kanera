import type { OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from "@angular/core";
import { AuthService } from "../../core/auth/auth.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { ANCHORED_HOST_STYLES } from "../../shared/anchored-panel";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { AvatarComponent } from "../../shared/avatar.component";

@Component({
  selector: "k-watcher-popover",
  standalone: true,
  imports: [AvatarComponent],
  hostDirectives: [AnchoredPanelDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="wp-panel">
      @if (showToggle()) {
      <button type="button" class="wp-toggle" (click)="toggleWatching()" [disabled]="toggling()">
        <i aria-hidden="true" [class]="isWatching() ? 'ti ti-eye-off' : 'ti ti-eye'"></i>
        <span>{{ isWatching() ? stopLabel() : watchLabel() }}</span>
      </button>
      }

      <div class="wp-title">{{ title() }}</div>
      @if (loading()) {
      <p class="wp-empty" i18n>Loading watchers...</p>
      } @else if (error()) {
      <p class="wp-empty" i18n>Could not load watchers</p>
      } @else if (watchers().length === 0) {
      <p class="wp-empty" i18n>No watchers</p>
      } @else {
      <div class="wp-list">
        @for (watcher of watchers(); track watcher.userId) {
        <div class="wp-row">
          <k-avatar [url]="watcher.avatarUrl" [name]="watcher.displayName" [size]="28" [userId]="watcher.userId" [workspaceId]="workspaceId()" [showPresence]="true" />
          <span class="wp-name">{{ watcher.userId === currentUserId() ? meLabel : watcher.displayName }}</span>
        </div>
        }
      </div>
      }
    </div>
  `,
  styles: [
    ANCHORED_HOST_STYLES,
    `
    :host { display: block; }

    .wp-panel {
      width: 100%;
      max-height: var(--ap-max-height, 340px);
      overflow-y: auto;
      padding: 10px;
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md);
      background: var(--surface-overlay);
      box-shadow: var(--shadow-pop);
    }

    .wp-toggle {
      width: 100%;
      min-height: var(--h-lg);
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      /* Outlined like the board members menu's controls: --surface-2 sits below the dark overlay
         fill and --border vanished against it. */
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text);
      font: inherit;
      font-size: var(--text-base);
      font-weight: 600;
      cursor: pointer;
    }

    .wp-toggle:hover:not(:disabled) {
      background: var(--surface-hover);
    }

    .wp-toggle:disabled {
      cursor: progress;
      opacity: 0.7;
    }

    .wp-title {
      margin: 10px 6px 4px;
      color: var(--text-3);
      font-size: var(--text-xs);
      font-weight: 600;
    }

    .wp-list {
      max-height: 190px;
      overflow-y: auto;
      padding-right: 2px;
    }

    .wp-row {
      min-height: var(--h-lg);
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 5px 6px;
      border-radius: var(--radius-sm);
    }

    .wp-row:hover {
      background: var(--surface-hover);
    }

    .wp-name {
      min-width: 0;
      flex: 1;
      overflow: hidden;
      color: var(--text);
      font-size: var(--text-base);
      font-weight: 500;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .wp-empty {
      margin: 0;
      padding: 8px 6px;
      color: var(--text-muted);
      font-size: var(--text-sm);
    }
  `,
  ],
})
export class WatcherPopoverComponent implements OnInit {
  private readonly panel = inject(AnchoredPanelDirective);
  private readonly auth = inject(AuthService);
  private readonly notifications = inject(NotificationsService);

  constructor() {
    this.panel.configure({
      anchor: () => this.anchor(),
      placement: () => ({ align: "end", width: 280, maxHeight: 340 }),
      onDismiss: () => this.dismissed.emit(),
    });
  }

  readonly kind = input.required<"board" | "card">();
  readonly entityId = input.required<string>();
  readonly workspaceId = input<string | null>(null);
  readonly showToggle = input(true);
  /** Set when the popover opens from a menu elsewhere; otherwise it anchors to its wrapper. */
  readonly anchor = input<HTMLElement | null>(null);
  readonly dismissed = output<void>();

  readonly loading = signal(false);
  readonly error = signal(false);
  readonly toggling = signal(false);
  readonly currentUserId = computed(() => this.auth.user()?.id ?? null);
  readonly watchers = computed(() => {
    const id = this.entityId();
    return this.kind() === "board"
      ? this.notifications.boardWatchers()[id] ?? []
      : this.notifications.cardWatchers()[id] ?? [];
  });
  readonly isWatching = computed(() => {
    const id = this.entityId();
    return this.kind() === "board"
      ? this.notifications.isWatchingBoard(id)
      : this.notifications.isWatchingCard(id);
  });
  readonly meLabel = $localize`:Stands in for the viewer's own name in a list of people:Me`;
  readonly title = computed(() => this.kind() === "board" ? $localize`:Popover heading:Board watchers` : $localize`:Popover heading:Card watchers`);
  readonly watchLabel = computed(() => this.kind() === "board" ? $localize`:Button - follow notifications for this board:Watch board` : $localize`:Button - follow notifications for this card:Watch card`);
  readonly stopLabel = computed(() => this.kind() === "board" ? $localize`:Button:Stop watching board` : $localize`:Button:Stop watching card`);

  ngOnInit(): void {
    void this.load();
  }

  async toggleWatching(): Promise<void> {
    if (this.toggling()) return;
    this.toggling.set(true);
    try {
      if (this.kind() === "board") await this.notifications.toggleBoardWatch(this.entityId());
      else await this.notifications.toggleCardWatch(this.entityId());
    } finally {
      this.toggling.set(false);
    }
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      if (this.kind() === "board") await this.notifications.loadBoardWatchers(this.entityId());
      else await this.notifications.loadCardWatchers(this.entityId());
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
      queueMicrotask(() => this.panel.reposition());
    }
  }

}
