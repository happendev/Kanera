import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createComponentFixture } from "../../../test/component-fixture";
import { ApiClient } from "../../core/api/api.client";
import { CardRelationsComponent } from "./card-relations.component";

describe("CardRelationsComponent", () => {
  afterEach(() => vi.useRealTimers());

  it("does not send a debounced search after the panel closes", async () => {
    vi.useFakeTimers();
    const get = vi.fn(() => Promise.resolve({ cards: [] }));
    TestBed.overrideComponent(CardRelationsComponent, { set: { template: "", imports: [] } });
    TestBed.configureTestingModule({
      imports: [CardRelationsComponent],
      providers: [provideZonelessChangeDetection(), { provide: ApiClient, useValue: { get } }],
    });
    const fixture = createComponentFixture(CardRelationsComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.detectChanges();

    fixture.componentInstance.onQuery("deploy");
    fixture.destroy();
    await vi.advanceTimersByTimeAsync(1000);

    expect(get).not.toHaveBeenCalled();
  });
});
