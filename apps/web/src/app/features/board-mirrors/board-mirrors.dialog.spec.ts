import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BoardMirrorsDialogComponent } from "./board-mirrors.dialog";
import { BoardMirrorsService } from "./board-mirrors.service";

describe("BoardMirrorsDialogComponent", () => {
  const service = {
    inbound: vi.fn().mockResolvedValue([]),
    outbound: vi.fn().mockResolvedValue([]),
  };

  beforeEach(async () => {
    service.inbound.mockClear();
    service.outbound.mockClear();
    await TestBed.configureTestingModule({
      imports: [BoardMirrorsDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: BoardMirrorsService, useValue: service },
      ],
    }).compileComponents();
  });

  it("reloads inbound and outbound rows when realtime invalidates the dialog", async () => {
    const fixture = TestBed.createComponent(BoardMirrorsDialogComponent);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.detectChanges();
    await vi.waitFor(() => expect(service.inbound).toHaveBeenCalledTimes(1));
    expect(service.outbound).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput("refreshVersion", 1);
    fixture.detectChanges();

    await vi.waitFor(() => expect(service.inbound).toHaveBeenCalledTimes(2));
    expect(service.outbound).toHaveBeenCalledTimes(2);
  });
});
