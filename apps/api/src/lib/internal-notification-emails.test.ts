import assert from "node:assert/strict";
import { test } from "node:test";
import type { SmtpConfig } from "@kanera/shared/schema";
import {
  sendInternalAgentFeedbackNotification,
  sendInternalSaleNotification,
  sendInternalSignupNotification,
} from "./internal-notification-emails.js";
import type { SendEmailOptions } from "./smtp.js";

const smtpConfig: SmtpConfig = {
  host: "smtp.test",
  port: 587,
  security: "starttls",
  fromEmail: "app@example.com",
};

test("internal signup notification skips when recipients or SMTP are missing", async () => {
  const withoutRecipients = await sendInternalSignupNotification(
    { type: "signup", displayName: "Ada", email: "ada@example.com", orgName: "Analytical" },
    {
      config: { INTERNAL_NOTIFICATION_EMAILS: [], NODE_ENV: "production" },
      resolveConfig: async () => smtpConfig,
      deliverEmail: async () => assert.fail("should not send without recipients"),
    },
  );
  assert.equal(withoutRecipients, 0);

  const withoutSmtp = await sendInternalSignupNotification(
    { type: "signup", displayName: "Ada", email: "ada@example.com", orgName: "Analytical" },
    {
      config: { INTERNAL_NOTIFICATION_EMAILS: ["ops@example.com"], NODE_ENV: "production" },
      resolveConfig: async () => null,
      deliverEmail: async () => assert.fail("should not send without SMTP"),
    },
  );
  assert.equal(withoutSmtp, 0);
});

test("internal notifications do not throw when SMTP resolution fails", async () => {
  const count = await sendInternalSaleNotification(
    {
      orgName: "Compiler Co",
      clientId: "client-123",
      amountPaid: 500,
      currency: "eur",
      billingReason: "subscription_cycle",
      billingInterval: "monthly",
      seatCount: 1,
      stripeInvoiceId: "in_123",
    },
    {
      config: { INTERNAL_NOTIFICATION_EMAILS: ["ops@example.com"], NODE_ENV: "production" },
      resolveConfig: async () => {
        throw new Error("vault unavailable");
      },
      deliverEmail: async () => assert.fail("should not send without resolved SMTP"),
    },
  );

  assert.equal(count, 0);
});

test("agent feedback notification keeps the agent-written summary on the subject line", async () => {
  const sent: SendEmailOptions[] = [];

  const count = await sendInternalAgentFeedbackNotification(
    {
      kind: "improvement",
      summary: "Add bulk\r\nBcc: victim@example.com",
      details: "Line one\nLine two",
      tool: "cards.bulk_move",
      credential: 'OAuth agent "Claude"',
      reporter: { userId: "u1", displayName: "Ada", email: "ada@example.com" },
      orgName: "Analytical",
      clientId: "c1",
    },
    {
      config: { INTERNAL_NOTIFICATION_EMAILS: ["ops@example.com"], NODE_ENV: "production" },
      resolveConfig: async () => smtpConfig,
      deliverEmail: async (message) => {
        sent.push(message);
      },
    },
  );

  assert.equal(count, 1);
  assert.equal(sent[0]!.subject, "Kanera agent feedback (improvement): Add bulk Bcc: victim@example.com");
  assert.match(sent[0]!.text!, /^Tool: cards\.bulk_move$/mu);
  assert.match(sent[0]!.text!, /^Reported for: Ada <ada@example\.com>$/mu);
  assert.ok(sent[0]!.text!.endsWith("Details:\nLine one\nLine two"));
});
