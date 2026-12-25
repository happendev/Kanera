import "./test/setup.integration.js";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { httpFixture } from "./test/http-fixtures.js";
import { pool } from "./db.js";
import { createECDH, randomBytes, randomUUID } from "node:crypto";

function keys() {
  return { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

async function storedEndpoints(userId: string) {
  const result = await pool.query<{ endpoint: string }>("select endpoint from push_subscription where user_id=$1 order by endpoint", [userId]);
  return result.rows.map(row => row.endpoint);
}

void test("direct push registration rejects unsafe destinations before storing anything", async (t) => {
  const { api, outsider: createOutsider } = await httpFixture(t);
  const me = await (await api.get("/me")).json() as { id: string };
  // These settings belong to the fixture organisation. Enabling its own push
  // creates the test deployment's VAPID configuration without a production service.
  expect((await api.patch("/clients/me", { data: { pushEnabled: false } })).status()).toBe(200);
  expect((await api.patch("/clients/me", { data: { pushEnabled: true } })).status()).toBe(200);
  const subscription = { endpoint: `https://8.8.8.8/${randomUUID()}`, keys: keys() };
  expect((await api.put("/notifications/push/subscription", { data: subscription })).status()).toBe(204);
  try {
    const unsafe = [
      { endpoint: "https://169.254.169.254/latest/meta-data/" },
      { endpoint: "https://[::ffff:a9fe:a9fe]/latest/meta-data/" },
      { endpoint: "http://push.example.test/subscription" },
      { endpoint: "https://user:password@push.example.test/subscription" },
    ];
    for (const change of unsafe) {
      const response = await api.put("/notifications/push/subscription", { data: { ...subscription, ...change } });
      expect(response.status(), await response.text()).toBe(400);
      expect(await storedEndpoints(me.id)).toEqual([subscription.endpoint]);
    }
    // Service workers rotate subscriptions through this unauthenticated endpoint.
    // Possession of the old capability must not bypass destination validation.
    const rotated = await api.post("/notifications/push/subscription-refresh", { data: {
      oldEndpoint: subscription.endpoint, oldAuth: subscription.keys.auth,
      endpoint: "https://169.254.169.254/latest/meta-data/", keys: keys(),
    } });
    expect(rotated.status(), await rotated.text()).toBe(400);
    expect(await storedEndpoints(me.id)).toEqual([subscription.endpoint]);
    const outsider = await createOutsider();
    const outsiderMe = await (await outsider.get("/me")).json() as { id: string };
    const stolen = await outsider.put("/notifications/push/subscription", { data: { endpoint: subscription.endpoint, keys: keys() } });
    expect(stolen.status(), await stolen.text()).toBe(404);
    expect(await storedEndpoints(me.id)).toEqual([subscription.endpoint]);
    expect(await storedEndpoints(outsiderMe.id)).toEqual([]);
    // A legitimate shared-browser account switch proves the existing keypair.
    expect((await outsider.put("/notifications/push/subscription", { data: subscription })).status()).toBe(204);
    expect(await storedEndpoints(me.id)).toEqual([]);
    expect(await storedEndpoints(outsiderMe.id)).toEqual([subscription.endpoint]);
    expect((await api.put("/notifications/push/subscription", { data: subscription })).status()).toBe(204);
    const occupied = { endpoint: `https://8.8.8.8/${randomUUID()}`, keys: keys() };
    expect((await api.put("/notifications/push/subscription", { data: occupied })).status()).toBe(204);
    try {
      const collision = await api.post("/notifications/push/subscription-refresh", { data: {
        oldEndpoint: subscription.endpoint, oldAuth: subscription.keys.auth,
        endpoint: occupied.endpoint, keys: keys(),
      } });
      expect(collision.status(), await collision.text()).toBe(409);
      expect(await storedEndpoints(me.id)).toEqual([subscription.endpoint, occupied.endpoint].sort());
    } finally {
      expect((await api.delete("/notifications/push/subscription", { data: { endpoint: occupied.endpoint } })).status()).toBe(204);
    }
  } finally {
    expect((await api.delete("/notifications/push/subscription", { data: { endpoint: subscription.endpoint } })).status()).toBe(204);
  }
});
