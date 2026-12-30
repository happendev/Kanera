import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { CardRecurrenceDetail } from "@kanera/shared/dto";
import type { WireCard } from "@kanera/shared/events";
import type { CardRecurrence } from "@kanera/shared/recurrence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCard } from "../../../test/card-test-fixtures";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { BoardState } from "./board-state";
import { RecurrencePopoverComponent } from "./recurrence-popover.component";

const NOTHING: CardRecurrenceDetail = { recurrence: null, currentCard: null, runs: [] };
const RULE: CardRecurrence = {
  pattern: { frequency: "weekly", interval: 2, weekdays: [1] }, mode: "schedule", workingDaysOnly: false, ends: { type: "never" },
  skipIfOpen: false, listId: "list-2", timezone: "Europe/London", startsOn: "2026-06-01", nextDate: "2026-06-15",
};

describe("RecurrencePopoverComponent", () => {
  const api = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };
  const state = { visibleLists: signal([{ id: "list-1", name: "Backlog" }, { id: "list-2", name: "Doing" }]), updateCard: vi.fn() };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Wednesday. The card below is due on Friday 12 June, the second Friday of the month.
    vi.setSystemTime(new Date(2026, 5, 10, 12));
    vi.clearAllMocks();
    api.get.mockResolvedValue(NOTHING);
    api.put.mockResolvedValue({ ...NOTHING, recurrence: { ...RULE, created: 0, stopped: null } });
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: api },
        { provide: BoardState, useValue: state },
        { provide: AuthService, useValue: { user: signal({ timezone: "Europe/London" }) } },
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  async function render(card: Partial<WireCard> = {}) {
    const fixture = TestBed.createComponent(RecurrencePopoverComponent);
    fixture.componentRef.setInput("card", createCard({ listId: "list-1", startDateLocalDate: null, dueDateLocalDate: "2026-06-12", recurrence: null, ...card }));
    const dismissed = vi.fn();
    fixture.componentInstance.dismissed.subscribe(dismissed);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const save = root.querySelector<HTMLButtonElement>(".rcp-save")!;
    const settle = () => fixture.whenStable();
    const choose = async (selector: string, value: string) => {
      const field = root.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement || field.type === "date" ? "change" : "input"));
      await settle();
    };
    return { component: fixture.componentInstance, root, save, dismissed, settle, choose, message: () => root.querySelector(".rcp-next")!.textContent!.trim() };
  }

  const savedBody = () => api.put.mock.calls[0]![1] as Record<string, unknown>;

  it("starts each unit from the card's own date", async () => {
    const view = await render();
    const unit = 'select[aria-label="Repeat unit"]';
    expect(view.message()).toContain("Fri 19 Jun");
    await view.choose(unit, "monthly");
    expect(view.message()).toContain("12 Jul");
    await view.choose('select[aria-label="Day of the month"]', "weekday");
    expect(view.message()).toContain("10 Jul");
    view.save.click();
    await view.settle();
    expect(savedBody()).toEqual({
      pattern: { frequency: "monthly", interval: 1, on: { type: "weekday", week: 2, weekday: 5 } },
      mode: "schedule", workingDaysOnly: false, skipIfOpen: false, ends: { type: "never" }, listId: "list-1",
    });
    expect(view.dismissed).toHaveBeenCalledOnce();
    expect(state.updateCard).toHaveBeenCalledWith(expect.objectContaining({ id: "card-1", recurrence: expect.objectContaining({ nextDate: "2026-06-15" }) as unknown }));
  });

  // A half-typed or impossible rule must not be sent, and the panel must say what to fix.
  it("blocks saving until the rule is complete", async () => {
    const view = await render();
    await view.choose(".rcp-number", "0");
    expect(view.message()).toBe("Enter a number from 1 to 99");
    expect(view.save.disabled).toBe(true);
    await view.choose(".rcp-number", "2");
    root(view, '.rcp-weekdays [aria-pressed="true"]').click();
    await view.settle();
    expect(view.message()).toBe("Pick at least one weekday");
    expect(view.save.disabled).toBe(true);
    root(view, '.rcp-weekdays button').click();
    await view.choose('select[id$="-ends"]', "on");
    expect(view.message()).toBe("Pick an end date");
    await view.choose('input[aria-label="End date"]', "2026-06-13");
    expect(view.message()).toBe("This rule ends before the next card");
    expect(view.save.disabled).toBe(true);
    await view.choose('input[aria-label="End date"]', "2026-12-31");
    expect(view.save.disabled).toBe(false);
  });

  it("keeps the plan limit message in the panel", async () => {
    const view = await render();
    api.put.mockRejectedValue(new ApiError(403, { code: "PLAN_LIMIT", message: "Repeating card limit reached" }));
    view.save.click();
    await view.settle();
    expect(root(view, '[role="alert"]').textContent).toContain("Repeating card limit reached");
    expect(view.dismissed).not.toHaveBeenCalled();
    expect(state.updateCard).not.toHaveBeenCalled();
    expect(view.save.disabled).toBe(false);
  });

  it("edits the saved rule and can stop it", async () => {
    const view = await render({ recurrence: RULE });
    // Every two weeks from Monday 1 June: the 15th, not the Monday after the due date plus two.
    expect(view.message()).toContain("Mon 15 Jun");
    expect(root<HTMLSelectElement>(view, 'select[id$="-list"]').value).toBe("list-2");
    api.delete.mockResolvedValue(NOTHING);
    root(view, ".rcp-stop").click();
    await view.settle();
    expect(state.updateCard).toHaveBeenCalledWith(expect.objectContaining({ recurrence: null }));
  });

  it("offers a yearly rule's next date, waiting for a leap year when needed", async () => {
    const yearly = (month: number, day: number): CardRecurrence => ({ ...RULE, mode: "schedule", pattern: { frequency: "yearly", interval: 1, month, day } });
    expect((await render({ recurrence: yearly(3, 4) })).component.yearlyDate()).toBe("2027-03-04");
    expect((await render({ recurrence: yearly(6, 10) })).component.yearlyDate()).toBe("2026-06-10");
    expect((await render({ recurrence: yearly(2, 29) })).component.yearlyDate()).toBe("2028-02-29");
  });

  // Opening a rule and saving it must not lose the parts the form shows differently.
  it.each<[string, CardRecurrence]>(([
    ["daily", { pattern: { frequency: "daily", interval: 3 }, workingDaysOnly: true, ends: { type: "after", count: 7 } }],
    ["weekly", { pattern: { frequency: "weekly", interval: 2, weekdays: [1, 4] }, skipIfOpen: true }],
    ["monthly by day", { pattern: { frequency: "monthly", interval: 1, on: { type: "day", day: 31 } }, ends: { type: "on", date: "2027-01-31" } }],
    ["monthly by weekday", { pattern: { frequency: "monthly", interval: 2, on: { type: "weekday", week: -1, weekday: 2 } } }],
    ["completion", { mode: "completion", pattern: { frequency: "monthly", interval: 3 } }],
    ["monthly by last working day", { pattern: { frequency: "monthly", interval: 1, on: { type: "lastWorkingDay" } } }],
    ["yearly", { pattern: { frequency: "yearly", interval: 1, month: 2, day: 29 } }],
  ] as [string, Partial<CardRecurrence>][]).map(([name, part]) => [name, { ...RULE, ...part } as CardRecurrence]))("saves an unchanged %s rule as it was", async (_name, rule) => {
    const view = await render({ recurrence: rule });
    view.save.click();
    await view.settle();
    expect(savedBody()).toEqual({ pattern: rule.pattern, mode: rule.mode, workingDaysOnly: rule.workingDaysOnly, skipIfOpen: rule.skipIfOpen, ends: rule.ends, listId: rule.listId });
  });

  it("sends new cards to the first list when the rule's list is gone", async () => {
    const view = await render({ recurrence: { ...RULE, listId: "archived-list" } });
    view.save.click();
    await view.settle();
    expect(savedBody()["listId"]).toBe("list-1");
  });

  it("previews what the chosen mode will do", async () => {
    // A card with both dates appears on its start date, two days before it is due.
    const view = await render({ startDateLocalDate: "2026-06-10" });
    expect(view.message()).toContain("Next card on Wed 17 Jun");
    expect(view.message()).toContain("due Fri 19 Jun");
    view.component.mode.set("completion");
    await view.settle();
    // A week from today, Wednesday 10 June, whatever day the card itself was due.
    expect(view.message()).toBe("Complete this card today and the next one appears a few seconds later, due Wed 17 Jun.");
    expect(root(view, ".rcp-label").textContent!.trim()).toBe("Due in");
    // Skipping while a card is open only means something on a schedule.
    view.component.skipIfOpen.set(true);
    view.save.click();
    await view.settle();
    expect(savedBody()).toMatchObject({ mode: "completion", pattern: { frequency: "weekly", interval: 1 }, skipIfOpen: false });
  });

  // The server refuses a day in completion mode, so none may be asked for, or block saving.
  it.each(["weekly", "monthly", "yearly"])("asks for no day in a %s rule when completed", async (unit) => {
    const view = await render();
    view.component.mode.set("completion");
    view.component.chosenWeekdays.set(new Set());
    view.component.monthDay.set(null);
    view.component.yearlyDate.set("");
    await view.choose('select[aria-label="Repeat unit"]', unit);
    expect(view.root.querySelector('.rcp-weekdays, select[aria-label="Day of the month"], [id$="-yearly"]')).toBeNull();
    view.save.click();
    await view.settle();
    expect(savedBody()["mode"]).toBe("completion");
    expect(savedBody()["pattern"]).toEqual({ frequency: unit, interval: 1 });
  });

  it("says the next card starts, not is due, when the card only has a start date", async () => {
    const view = await render({ dueDateLocalDate: null, startDateLocalDate: "2026-06-09" });
    view.component.mode.set("completion");
    await view.settle();
    expect(view.message()).toContain("a few seconds later, starting Wed 17 Jun.");
  });

  it.each([
    ["ended", "This repeat has ended"],
    ["plan", "This repeat is paused because your plan's limit"],
  ] as const)("starts from a stopped rule and explains %s", async (stopped, notice) => {
    api.get.mockResolvedValue({ ...NOTHING, recurrence: { ...RULE, ends: { type: "after", count: 5 }, created: 5, stopped } } satisfies CardRecurrenceDetail);
    const view = await render();
    expect(root(view, ".rcp-notice").textContent).toContain(notice);
    expect(root(view, ".rcp-count").textContent).toBe("5 of 5 created");
    expect(view.component.interval()).toBe(2);
    // An ended rule starts counting again, so it can be saved as it is.
    expect(view.save.disabled).toBe(stopped !== "ended");
  });

  // An earlier card of a series shows where the rule went; its history names what was skipped.
  it("points at the card the repeat moved to", async () => {
    api.get.mockResolvedValue({
      recurrence: { ...RULE, created: 1, stopped: null },
      currentCard: { id: "card-2", key: "OPS-2", url: "https://kanera.test/o/A/c/OPS-2" },
      runs: [
        { date: "2026-06-01", status: "skipped", reason: "previousOpen", card: null, createdAt: "2026-06-01T07:00:00Z" },
        { date: "2026-05-18", status: "skipped", reason: "missed", card: null, createdAt: "2026-06-01T07:00:00Z" },
        { date: "2026-05-04", status: "failed", reason: "noList", card: null, createdAt: "2026-05-04T07:00:00Z" },
        { date: "2026-04-20", status: "failed", reason: "noOwner", card: null, createdAt: "2026-04-20T07:00:00Z" },
        { date: "2026-04-06", status: "created", reason: null, card: null, createdAt: "2026-04-06T07:00:00Z" },
        { date: "2026-03-23", status: "created", reason: null, card: { id: "card-0", key: "OPS-1", url: "https://kanera.test/o/A/c/OPS-1" }, createdAt: "2026-03-23T07:00:00Z" },
      ],
    } satisfies CardRecurrenceDetail);
    const view = await render();
    expect(root<HTMLAnchorElement>(view, ".rcp-notice a").textContent).toContain("OPS-2");
    const history = root(view, ".rcp-history");
    for (const text of ["Skipped, last card still open", "Skipped, a later card covers it", "Failed, no list to create it in", "Failed, nobody left to own it", "Card deleted", "OPS-1"]) expect(history.textContent).toContain(text);
    // Links stay inside the app whatever host the API names.
    expect(history.querySelector("a")!.getAttribute("href")).toBe("/o/A/c/OPS-1");
    expect(view.root.querySelector(".rcp-stop")).toBeNull();
  });
});

function root<T extends HTMLElement = HTMLElement>(view: { root: HTMLElement }, selector: string): T {
  return view.root.querySelector<T>(selector)!;
}
