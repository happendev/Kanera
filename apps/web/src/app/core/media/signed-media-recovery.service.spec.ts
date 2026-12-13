import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/api.client";
import { SignedMediaRecoveryService } from "./signed-media-recovery.service";

const signed = (key: string, token = "old") => `${window.location.origin}/api/media/client-1/${key}?t=${token}&e=1`;

describe("SignedMediaRecoveryService", () => {
  let get: ReturnType<typeof vi.fn>;
  let img: HTMLImageElement;
  let service: SignedMediaRecoveryService;

  beforeEach(() => {
    get = vi.fn((path: string) => {
      const failed = decodeURIComponent(path.slice(path.indexOf("u=") + 2));
      return Promise.resolve({ url: failed.replace("t=old", "t=fresh") });
    });
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: ApiClient, useValue: { get } }],
    });
    service = TestBed.inject(SignedMediaRecoveryService);
    service.init();
    img = document.createElement("img");
    document.body.appendChild(img);
  });

  afterEach(() => {
    document.removeEventListener("error", (service as unknown as { onError: EventListener }).onError, true);
    img.remove();
    TestBed.resetTestingModule();
  });

  const fail = async () => {
    img.dispatchEvent(new Event("error"));
    await Promise.resolve();
    await Promise.resolve();
  };

  it("retries a recycled element once for each media object it shows", async () => {
    img.src = signed("cover-a");
    await fail();
    expect(img.src).toBe(signed("cover-a", "fresh"));

    // The re-signed URL failing again is the loop guard: no second request for the same object.
    await fail();
    expect(get).toHaveBeenCalledTimes(1);

    // Angular rebinds the same <img> to another card's cover; its expiry must still self-heal.
    img.src = signed("cover-b");
    await fail();
    expect(get).toHaveBeenCalledTimes(2);
    expect(img.src).toBe(signed("cover-b", "fresh"));
  });

  it("does not overwrite an element rebound or removed while the re-sign was in flight", async () => {
    let resolve!: (value: { url: string }) => void;
    get.mockImplementation(() => new Promise((r) => { resolve = r; }));

    img.src = signed("cover-a");
    img.dispatchEvent(new Event("error"));
    img.src = signed("cover-b", "valid");
    resolve({ url: signed("cover-a", "fresh") });
    await Promise.resolve();
    await Promise.resolve();
    expect(img.src).toBe(signed("cover-b", "valid"));

    img.src = signed("cover-c");
    img.dispatchEvent(new Event("error"));
    img.remove();
    resolve({ url: signed("cover-c", "fresh") });
    await Promise.resolve();
    await Promise.resolve();
    expect(img.src).toBe(signed("cover-c"));
  });
});
