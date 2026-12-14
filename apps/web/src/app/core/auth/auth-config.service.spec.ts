import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it, vi } from "vitest";
import { AuthConfigService } from "./auth-config.service";
import { PublicAuthClient } from "./public-auth.client";

function setup(responses: Response[]) {
  const get = vi.fn(() => Promise.resolve(responses.shift()!));
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), { provide: PublicAuthClient, useValue: { get } }],
  });
  return { service: TestBed.inject(AuthConfigService), get };
}

describe("AuthConfigService", () => {
  it("shares one request between callers once the config has loaded", async () => {
    const { service, get } = setup([new Response(JSON.stringify({ deploymentMode: "hosted" }), { status: 200 })]);
    const [first, second] = await Promise.all([service.load(), service.load()]);
    expect(first).toEqual({ deploymentMode: "hosted" });
    expect(second).toBe(first);
    expect(await service.load()).toBe(first);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failed response, so the next page retries", async () => {
    const { service, get } = setup([
      new Response("bad gateway", { status: 502 }),
      new Response(JSON.stringify({ deploymentMode: "hosted" }), { status: 200 }),
    ]);
    expect(await service.load()).toBeNull();
    expect(await service.load()).toEqual({ deploymentMode: "hosted" });
    expect(get).toHaveBeenCalledTimes(2);
  });
});
