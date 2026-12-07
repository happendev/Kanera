import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "./../test/setup.js";
import { configureOpsAlertsForTests, resetOpsAlertThrottleForTests, sendOpsAlert } from "./ops-alerts.js";

const baseEnv = {
  NODE_ENV: "test" as const,
  OPS_ALERTS_ENABLED: true,
  OPS_ALERT_THROTTLE_MS: 300_000,
  ALERT_WEBHOOK_URL: undefined as string | undefined,
};

function inputUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function parseJsonBody(body: RequestInit["body"] | null | undefined): unknown {
  return typeof body === "string" ? JSON.parse(body) : null;
}

function createFetchRecorder(status = 200) {
  const calls: Array<{ url: string; body: unknown; headers: unknown }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({
      url: inputUrl(input),
      body: parseJsonBody(init?.body),
      headers: init?.headers,
    });
    return new Response("ok", { status });
  };
  return { calls, fetchImpl };
}

afterEach(() => {
  configureOpsAlertsForTests(null);
  resetOpsAlertThrottleForTests();
});

void test("payloads omit sensitive request headers and webhook URLs", async () => {
  const recorder = createFetchRecorder();

  await sendOpsAlert(
    {
      service: "api",
      type: "error",
      requestId: "req-1",
      method: "POST",
      url: "/auth/login",
      statusCode: 500,
      error: new Error("database unavailable"),
    },
    { env: { ...baseEnv, ALERT_WEBHOOK_URL: "https://hooks.slack.test/services/secret-token" }, fetch: recorder.fetchImpl },
  );

  const serialized = JSON.stringify(recorder.calls[0]!.body);
  assert.match(serialized, /database unavailable/);
  assert.doesNotMatch(serialized, /secret-token/);
  assert.doesNotMatch(serialized, /authorization/i);
  assert.doesNotMatch(serialized, /cookie/i);
});

void test("delivery failures are swallowed and logged without the full webhook URL", async () => {
  const warnings: unknown[] = [];
  const failingFetch: typeof fetch = async () => {
    throw new Error("network down");
  };
  const log = { warn: (...args: unknown[]) => warnings.push(args) };

  await assert.doesNotReject(() => sendOpsAlert(
    { service: "api", type: "startup", port: 3000 },
    {
      env: { ...baseEnv, ALERT_WEBHOOK_URL: "https://hooks.slack.test/services/secret-token" },
      fetch: failingFetch,
      log: log as never,
    },
  ));

  assert.equal(warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(warnings), /secret-token/);
});
