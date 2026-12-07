import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { AnchoredPanelDirective } from "./anchored-panel.directive";

@Component({
  standalone: true,
  imports: [AnchoredPanelDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="wrap">
      <button #trigger class="trigger" type="button" (click)="open.update((value) => !value)">Open</button>
      @if (open()) {
        <div
          class="panel"
          kAnchoredPanel
          [apAnchor]="trigger"
          [apPlacement]="{ width: 200 }"
          (apDismissed)="open.set(false)"
        ></div>
      }
    </div>
  `,
})
class PanelHostComponent {
  readonly open = signal(false);
}

describe("AnchoredPanelDirective", () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it("survives the click that opened it, then dismisses on the next outside click", async () => {
    const fixture = TestBed.createComponent(PanelHostComponent);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;

    // The opening click reaches `document` before the panel mounts, so the panel is not yet a stack
    // layer and cannot close itself. Registration in `ngAfterViewInit` is what guarantees that.
    root.querySelector<HTMLButtonElement>("button")!.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.open()).toBe(true);
    expect(root.querySelector(".panel")).not.toBeNull();

    // Proves the first assertion is not vacuous: the dismissal path is live by now.
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await fixture.whenStable();

    expect(fixture.componentInstance.open()).toBe(false);
  });
});
