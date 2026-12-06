import assert from "node:assert/strict";
import { test } from "node:test";
import { EMAIL_QUEUE_STATUS, type EmailQueue } from "@kanera/shared/schema";
import { emailHeaders, isReservedEmailDomain, renderEmail, shouldSendDailyDigest } from "./mailer.js";

test("daily digests are skipped for observers and empty payloads", () => {
  const params = {
    locale: "en-GB" as const,
    displayName: "Ada",
    localDate: "2026-05-26",
    localDateLabel: "May 26, 2026",
    dueToday: [{ title: "Ship release", boardName: "Launch", cardUrl: "https://kanera.test/c/PROJ-1" }],
    overdue: [],
  };

  assert.equal(shouldSendDailyDigest("observer", params), false);
  assert.equal(shouldSendDailyDigest("editor", { ...params, dueToday: [], overdue: [] }), false);
  assert.equal(shouldSendDailyDigest("editor", params), true);
});

test("assignee notification email types render", () => {
  const base = {
    id: "email-1",
    toEmail: "member@example.com",
    status: EMAIL_QUEUE_STATUS.queued,
    processingLeaseExpiresAt: null,
    retries: 0,
    nextAttemptAt: new Date(),
    lastError: null,
    sentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const rows: EmailQueue[] = [
    {
      ...base,
      subject: "Assigned to you: Prepare launch",
      type: "card_assigned" as const,
      data: {
        displayName: "Member",
        actorName: "Owner",
        cardTitle: "Prepare launch",
        boardName: "Inbox",
        cardUrl: "https://kanera.test/c/PROJ-1",
      },
    },
    {
      ...base,
      subject: "New comment on Prepare launch",
      type: "card_comment_added" as const,
      data: {
        displayName: "Member",
        actorName: "Owner",
        cardTitle: "Prepare launch",
        boardName: "Inbox",
        cardUrl: "https://kanera.test/c/PROJ-1",
        commentExcerpt: "Please review today.",
      },
    },
    {
      ...base,
      subject: "Owner mentioned you on Prepare launch",
      type: "comment_mentioned" as const,
      data: {
        displayName: "Member",
        actorName: "Owner",
        cardTitle: "Prepare launch",
        boardName: "Inbox",
        cardUrl: "https://kanera.test/c/PROJ-1",
        commentExcerpt: "Please review today.",
      },
    },
    {
      ...base,
      subject: "Due date changed: Prepare launch",
      type: "card_due_date_changed" as const,
      data: {
        displayName: "Member",
        actorName: "Owner",
        cardTitle: "Prepare launch",
        boardName: "Inbox",
        cardUrl: "https://kanera.test/c/PROJ-1",
        previousDueLabel: null,
        nextDueLabel: "May 27, 2026",
      },
    },
    {
      ...base,
      subject: "Overdue: Prepare launch",
      type: "card_overdue" as const,
      data: {
        displayName: "Member",
        cardTitle: "Prepare launch",
        boardName: "Inbox",
        cardUrl: "https://kanera.test/c/PROJ-1",
        dueLabel: "May 27, 2026",
      },
    },
    {
      ...base,
      subject: "Member joined Acme",
      type: "invite_accepted" as const,
      data: {
        displayName: "Owner",
        acceptedByName: "Member",
        acceptedByEmail: "member@example.com",
        orgName: "Acme",
        orgRole: "member",
        membersUrl: "https://kanera.test/settings/users",
      },
    },
  ];

  for (const row of rows) {
    const html = renderEmail(row);
    assertRenderedEmail(html, row.subject);
    assert.match(html, /Prepare launch|Member|Acme/);
  }

  // Card notifications follow the notification settings, so they link there and offer one-click
  // unsubscribe; an invite-accepted notice is account mail and does neither.
  const assigned = rows[0]!;
  assert.match(renderEmail(assigned), /settings\/notifications"[^>]*>Manage email notifications</);
  assert.match(renderEmail(assigned), />\s*Open card\s*</);
  assert.match(emailHeaders(assigned)?.["List-Unsubscribe"] ?? "", /\/api\/email\/unsubscribe\/one-click\?token=n\./);
  const accepted = rows.at(-1)!;
  assert.doesNotMatch(renderEmail(accepted), /Manage email notifications/);
  assert.equal(emailHeaders(accepted), undefined);
});

function assertRenderedEmail(html: string, subject: string): void {
  assert.match(html, /^<!DOCTYPE html>/);
  // Rows queued before localisation carry no locale and render in the source language.
  assert.match(html, /<html lang="en-GB">/);
  assert.match(html, new RegExp(`<title>${escapeRegExp(subject)}</title>`));
  assert.match(html, /<meta name="color-scheme" content="light">/);
  assert.match(html, /<meta name="supported-color-schemes" content="light">/);
  assert.match(html, /<img src="https:\/\/www\.kanera\.app\/assets\/logo\/jpg\/logo%20light%20long\.jpg" alt="Kanera"/);
  assert.match(html, /class="email-card"/);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

void test("a queued row renders in the locale it was queued with", () => {
  const row: EmailQueue = {
    id: "email-locale",
    toEmail: "member@example.com",
    status: EMAIL_QUEUE_STATUS.queued,
    processingLeaseExpiresAt: null,
    retries: 0,
    nextAttemptAt: new Date(),
    lastError: null,
    sentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    subject: "Your Kanera reminder",
    type: "card_reminder",
    data: { locale: "en-US", displayName: "Ada", cardTitle: "Ship", boardName: "Launch", cardUrl: "https://kanera.test/c/PROJ-1" },
  };
  assert.match(renderEmail(row), /<html lang="en-US">/);
  // An unknown stored value (a language since removed, say) falls back to the source language.
  assert.match(renderEmail({ ...row, data: { ...row.data, locale: "xx" as never } }), /<html lang="en-GB">/);
});

void test("reserved email domains match RFC 2606 names without catching lookalikes", () => {
  for (const email of ["priya@kanera.test", "a@example.com", "a@mail.example.org", "a@host.invalid", "a@box.localhost", "A@EXAMPLE.NET.", "a@foo.example"]) {
    assert.equal(isReservedEmailDomain(email), true, email);
  }
  for (const email of ["a@kanera.app", "a@notexample.com", "a@example.co", "a@testing.io", "a@example.com.au"]) {
    assert.equal(isReservedEmailDomain(email), false, email);
  }
});
