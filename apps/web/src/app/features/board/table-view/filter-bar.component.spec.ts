import { createComponentFixture, type HtmlComponentFixture } from "../../../../test/component-fixture";
import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it } from "vitest";
import { FilterBarComponent } from "./filter-bar.component";
import type { FilterValue } from "./filter.types";
import type { AnyCustomField } from "./table-view.types";

const EMPTY: FilterValue = {
  labelIds: [],
  memberIds: [],
  listIds: [],
  boardIds: [],
  cfConditions: [],
  showUnreadOnly: false,
  showOverdueOnly: false,
  showInactiveOnly: false,
  showInProgressOnly: false,
  showPrioritySetOnly: false,
  showReminderSetOnly: false,
  showBlockedOnly: false,
  showRepeatingOnly: false,
};

const LABELS = [
  { id: "l1", name: "Bug", color: "red" },
  { id: "l2", name: "Urgent", color: "orange" },
];

const LISTS = [
  { id: "li1", name: "Todo", icon: "list" },
  { id: "li2", name: "Doing", icon: "list" },
];

function textField(): AnyCustomField {
  return {
    id: "text-1",
    workspaceId: "w1",
    name: "Client",
    icon: "forms",
    type: "text",
    position: "1000.0000000000",
    showOnCard: true,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as AnyCustomField;
}

function makeFixture(value: FilterValue, inputs: Record<string, unknown> = {}): HtmlComponentFixture<FilterBarComponent> {
  TestBed.configureTestingModule({
    imports: [FilterBarComponent],
    providers: [provideZonelessChangeDetection()],
  });
  const fixture = createComponentFixture(FilterBarComponent);
  fixture.componentRef.setInput("value", value);
  fixture.componentRef.setInput("labels", LABELS);
  fixture.componentRef.setInput("lists", LISTS);
  for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
  fixture.detectChanges();
  return fixture;
}

/** Click the first button whose text contains `text`. */
function clickButton(fixture: HtmlComponentFixture<FilterBarComponent>, text: string) {
  const buttons = Array.from(fixture.nativeElement.querySelectorAll("button")) as HTMLButtonElement[];
  const btn = buttons.find((b) => (b.textContent ?? "").includes(text));
  if (!btn) throw new Error(`No button containing "${text}". Buttons: ${buttons.map((b) => b.textContent?.trim()).join(" | ")}`);
  btn.click();
  fixture.detectChanges();
}

describe("FilterBarComponent", () => {
  // Data-loss guard: a typed operand that has not yet been debounced must still reach the parent
  // when the panel closes, or the user's filter silently drops what they typed.
  it("flushes a pending typed operand before pruning on close", () => {
    const fixture = makeFixture({
      ...EMPTY,
      cfConditions: [{ fieldId: "text-1", op: "contains" }],
    }, { customFields: [textField()] });
    const emissions: FilterValue[] = [];
    fixture.componentInstance.valueChange.subscribe((v) => {
      emissions.push(v);
      fixture.componentRef.setInput("value", v);
      fixture.detectChanges();
    });

    fixture.componentInstance.editCondition(0);
    fixture.componentInstance.patchCfDebounced({ value: "Acme" });
    clickButton(fixture, "Filter");
    (fixture.nativeElement.querySelector(".fb-btn") as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(emissions.at(-1)?.cfConditions).toEqual([{ fieldId: "text-1", op: "contains", value: "Acme" }]);
  });
});
