import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from "@angular/core";
import { SocketService } from "../core/realtime/socket.service";
import { ToastComponent } from "./toast.component";

const OFFLINE_NOTICE_DELAY_MS = 5_000;

@Component({
  selector: "k-disconnect-prompt",
  standalone: true,
  imports: [ToastComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(document:visibilitychange)": "pageVisible.set(isPageVisible())" },
  template: `
    <k-toast [show]="sockets.accessRefreshing() || offlineNoticeDue()" [icon]="icon()" [message]="message()" />
  `,
})
export class DisconnectPromptComponent {
  readonly sockets = inject(SocketService);
  readonly pageVisible = signal(this.isPageVisible());
  readonly offlineNoticeDue = signal(false);
  readonly icon = computed(() => this.sockets.accessRefreshing() ? "user-shield" : "wifi-off");
  readonly message = computed(() => {
    if (this.sockets.accessRefreshing()) return $localize`:Connection banner:Updating permissions...`;
    return this.sockets.reconnecting() ? $localize`:Connection banner:You're offline - reconnecting...` : $localize`:Connection banner:Disconnected - retrying...`;
  });

  constructor() {
    // Phones suspend background tabs and drop their socket, and returning normally reconnects within
    // a few seconds. Only time spent offline while visible counts, restarting on every return. Delay
    // just this notice: open cards rely on displayedOnline flipping to refetch what they missed.
    effect((onCleanup) => {
      if (this.sockets.displayedOnline() || !this.pageVisible()) return;
      const timer = setTimeout(() => this.offlineNoticeDue.set(true), OFFLINE_NOTICE_DELAY_MS);
      onCleanup(() => {
        clearTimeout(timer);
        this.offlineNoticeDue.set(false);
      });
    });
  }

  isPageVisible(): boolean {
    return document.visibilityState !== "hidden";
  }
}
