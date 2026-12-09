import assert from "node:assert/strict";
import { test } from "node:test";
import { env } from "../env.js";
import { assertWebhookUrlAllowed, isAlwaysBlockedNotificationAddress, isBlockedAddress } from "./ssrf.js";

test("isBlockedAddress flags loopback, private, link-local and metadata ranges", () => {
  for (const ip of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.5",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata endpoint
    "100.64.0.1", // CGNAT
    "0.0.0.0",
    "::1",
    "fc00::1", // IPv6 ULA
    "fe80::1", // IPv6 link-local
    "::ffff:127.0.0.1", // IPv4-mapped loopback must not bypass the IPv4 checks
    "::ffff:10.0.0.1",
    "64:ff9b::a9fe:a9fe", // NAT64 metadata target
    "2002:a9fe:a9fe::1", // 6to4 metadata target
    "fec0::1", // deprecated site-local
  ]) {
    assert.equal(isBlockedAddress(ip), true, `${ip} should be blocked`);
  }
});

test("isBlockedAddress allows ordinary public addresses", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "203.0.114.1", "2606:4700:4700::1111"]) {
    assert.equal(isBlockedAddress(ip), false, `${ip} should be allowed`);
  }
});

test("isBlockedAddress fails closed on unparseable input", () => {
  assert.equal(isBlockedAddress("not-an-ip"), true);
  assert.equal(isBlockedAddress(""), true);
});

test("private notification opt-in still blocks metadata, link-local, multicast, and reserved ranges", () => {
  for (const ip of ["169.254.169.254", "::ffff:169.254.169.254", "0.0.0.0", "224.0.0.1", "192.0.2.1", "fe80::1", "ff02::1", "2001:db8::1", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::1", "fec0::1"]) {
    assert.equal(isAlwaysBlockedNotificationAddress(ip), true, `${ip} should always be blocked`);
  }
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "100.64.0.1", "::1", "fd00::1"]) {
    assert.equal(isAlwaysBlockedNotificationAddress(ip), false, `${ip} should be allowed by the private-network opt-in`);
  }
});

// Save-time validation for webhook and chat destinations. Delivery re-checks the resolved address
// (outbound-http.test.ts), but credentials, fragments and the https rule are only enforced here.
test("webhook urls are rejected for credentials, fragments and always-blocked hosts in every mode", () => {
  const rejected: Array<[string, RegExp]> = [
    ["not a url", /invalid webhook url/],
    ["https://user:secret@hooks.example.com/", /must not contain credentials/],
    ["https://token@hooks.example.com/", /must not contain credentials/],
    ["https://:secret@hooks.example.com/", /must not contain credentials/],
    ["https://hooks.example.com/#fragment", /must not contain a fragment/],
    ["http://169.254.169.254/latest/meta-data", /host is not allowed/],
    ["http://[::ffff:a9fe:a9fe]/", /host is not allowed/],
    ["ftp://hooks.example.com/", /must use http\(s\)/],
  ];
  for (const [url, message] of rejected) assert.throws(() => assertWebhookUrlAllowed(url), message, url);
  // Outside production, local receivers stay usable for development and tests.
  for (const url of ["http://localhost:18080/webhook", "http://10.0.0.5/hook", "https://hooks.example.com/x"]) {
    assert.doesNotThrow(() => assertWebhookUrlAllowed(url), url);
  }
});

test("production webhook urls must be https and must not name a local or private host", () => {
  const previous = env.NODE_ENV;
  env.NODE_ENV = "production";
  try {
    const rejected: Array<[string, RegExp]> = [
      ["http://hooks.example.com/", /must use https/],
      ["https://localhost/hook", /host is not allowed/],
      ["https://receiver.localhost/hook", /host is not allowed/],
      ["https://printer.local/hook", /host is not allowed/],
      ["https://10.0.0.5/hook", /host is not allowed/],
      ["https://[::1]/hook", /host is not allowed/],
    ];
    for (const [url, message] of rejected) assert.throws(() => assertWebhookUrlAllowed(url), message, url);
    assert.doesNotThrow(() => assertWebhookUrlAllowed("https://hooks.example.com/x"));
    assert.doesNotThrow(() => assertWebhookUrlAllowed("https://8.8.8.8/x"));
  } finally {
    env.NODE_ENV = previous;
  }
});
