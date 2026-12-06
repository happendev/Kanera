import { createComponentFixture } from "../../test/component-fixture";
import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it } from "vitest";
import { DocsLinkComponent, type DocsPath } from "./docs-link.component";

@Component({
  standalone: true,
  imports: [DocsLinkComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<k-docs-link [path]="path()" [fragment]="fragment()" [label]="label()" />`,
})
class HostComponent {
  readonly path = signal<DocsPath>("automations");
  readonly fragment = signal<string | null>(null);
  readonly label = signal("Learn more");
}

describe("DocsLinkComponent", () => {
  // Docs open away from the app, so the tab-napping guard has to be on every one of these links.
  it("opens in a new tab without leaking the opener", async () => {
    await TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    const fixture = createComponentFixture(HostComponent);
    fixture.detectChanges();
    const anchor = fixture.nativeElement.querySelector("a") as HTMLAnchorElement;
    expect(anchor.getAttribute("target")).toBe("_blank");
    expect(anchor.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
