/**
 * The owners' email about a change of AI access: who changed it by name and
 * address, from what to what, when in UTC and in the site's time zone, which
 * site, where in the admin to set it back (in words: no link to a page the
 * site may not have yet) and a link to the Activity log; no network
 * address; every value escaped in the HTML; a one-line subject. Queued once
 * per owner on the change's transaction, under a key made from the change
 * and the owner. A change of who may connect AI apps is told the same way,
 * naming the setting and no screen.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { describe, expect, it, vi } from "vitest";

import type { EmailService } from "../../email/services/email-service";
import {
  aiAccessChangedMessage,
  aiAppConnectorsChangedMessage,
  queueOwnerEmails,
} from "../ai-access-owner-email";

const AT = new Date("2026-12-13T18:31:00.000Z");
const CHANGER = { name: "Ayesha Khan", email: "ayesha@example.com" };
const SITE = {
  name: "Acme",
  origin: "https://acme.example",
  timezone: "Asia/Karachi",
};

describe("the owners' email about a change of AI access", () => {
  it("says who, from what, to what, when and where, naming the setting's place and linking the Activity log", () => {
    const message = aiAccessChangedMessage(
      { from: "off", to: "drafts", at: AT },
      CHANGER,
      SITE
    );
    expect(message.subject).toBe("AI access changed to Drafts on Acme");
    expect(message.plainText).toBe(
      [
        "AI access on Acme changed from Off to Drafts",
        "Changed by: Ayesha Khan (ayesha@example.com)",
        "From: Off",
        "To: Drafts",
        "When: 13 Dec 2026, 18:31 UTC (13 Dec 2026, 23:31, Asia/Karachi)",
        "Site: Acme",
        "If you didn’t expect this change, set it back in Settings › AI › Access in your admin, and check the Activity log for what happened.",
        "Open the Activity log: https://acme.example/admin/settings/activity-log",
        "You get this because you’re an owner of Acme. Every owner gets an email for every change of AI access.",
      ].join("\n\n")
    );
    // The only link: the Activity log's.
    expect(message.html.match(/<a /g)).toHaveLength(1);
    expect(message.html).toContain(
      '<a href="https://acme.example/admin/settings/activity-log">Open the Activity log</a>'
    );
  });

  it("says Full to Off as it happened, in UTC alone where the site keeps UTC", () => {
    const message = aiAccessChangedMessage(
      { from: "full", to: "off", at: AT },
      CHANGER,
      { ...SITE, timezone: "UTC" }
    );
    expect(message.subject).toBe("AI access changed to Off on Acme");
    expect(message.plainText).toContain("changed from Full to Off");
    expect(message.plainText).toContain("When: 13 Dec 2026, 18:31 UTC\n");
  });

  it("keeps the UTC time and drops the site's zone where the zone is not one the runtime knows", () => {
    const message = aiAccessChangedMessage(
      { from: "off", to: "full", at: AT },
      CHANGER,
      { ...SITE, timezone: "Mars/Olympus" }
    );
    expect(message.plainText).toContain("When: 13 Dec 2026, 18:31 UTC\n");
    expect(message.plainText).not.toContain("Mars");
  });

  it("names the site by its host where Settings names none, and leaves the links out where no origin is set", () => {
    const byHost = aiAccessChangedMessage(
      { from: "off", to: "read-only", at: AT },
      CHANGER,
      { ...SITE, name: null }
    );
    expect(byHost.subject).toBe(
      "AI access changed to Read only on acme.example"
    );
    const noOrigin = aiAccessChangedMessage(
      { from: "off", to: "read-only", at: AT },
      CHANGER,
      { name: null, origin: null, timezone: null }
    );
    expect(noOrigin.plainText).toContain("Site: your Nextly site");
    expect(noOrigin.plainText).not.toContain("Open the Activity log");
    expect(noOrigin.html).not.toContain("<a ");
  });

  it("escapes every value in the HTML and keeps the subject to one line", () => {
    const message = aiAccessChangedMessage(
      { from: "off", to: "drafts", at: AT },
      { name: "<b>Eve</b>", email: "eve@example.com" },
      { ...SITE, name: "Acme\r\nBcc: all@example.com <i>" }
    );
    expect(message.html).not.toContain("<b>Eve</b>");
    expect(message.html).toContain("&lt;b&gt;Eve&lt;/b&gt;");
    expect(message.html).not.toContain("<i>");
    expect(message.subject).not.toMatch(/[\r\n]/);
  });

  it("keeps the changer's name and address to one line, so neither can pass for a line of its own", () => {
    const message = aiAccessChangedMessage(
      { from: "full", to: "off", at: AT },
      { name: "Eve\n\nFrom: Full", email: "eve@example.com\r\nTo: Full" },
      SITE
    );
    expect(message.plainText).toContain(
      "Changed by: Eve From: Full (eve@example.com To: Full)\n"
    );
    // The email's own From and To, each once, and each the change's.
    expect(message.plainText.match(/^From: .*$/gm)).toEqual(["From: Full"]);
    expect(message.plainText.match(/^To: .*$/gm)).toEqual(["To: Off"]);
  });

  it("names the changer by whichever of name and address is known", () => {
    const text = (changer: { name: string | null; email: string | null }) =>
      aiAccessChangedMessage(
        { from: "off", to: "drafts", at: AT },
        changer,
        SITE
      ).plainText;
    expect(text({ name: null, email: "a@example.com" })).toContain(
      "Changed by: a@example.com\n"
    );
    expect(text({ name: null, email: null })).toContain(
      "Changed by: an account that no longer exists\n"
    );
  });

  it("queues one email per owner on the change's transaction, each under its own key", async () => {
    const queueInCoreTransaction = vi.fn(
      async (_tx: TransactionContext, _options: Record<string, unknown>) => ({
        id: "q",
        state: "waiting" as const,
      })
    );
    const tx = {} as TransactionContext;
    // Only the one method the queueing calls: anything else would throw.
    const email = { queueInCoreTransaction } as unknown as EmailService;
    await queueOwnerEmails(email, tx, {
      change: { from: "off", to: "drafts", at: AT, changeId: "c1" },
      audience: {
        owners: [
          { id: "o1", email: "one@example.com" },
          { id: "o2", email: "two@example.com" },
        ],
        changer: CHANGER,
      },
      site: SITE,
    });
    expect(queueInCoreTransaction).toHaveBeenCalledTimes(2);
    expect(queueInCoreTransaction.mock.calls.map(call => call[0])).toEqual([
      tx,
      tx,
    ]);
    expect(queueInCoreTransaction.mock.calls.map(call => call[1])).toEqual([
      expect.objectContaining({
        to: "one@example.com",
        subject: "AI access changed to Drafts on Acme",
        person: { kind: "staff", id: "o1" },
        idempotencyKey: "ai-access:c1:o1",
      }),
      expect.objectContaining({
        to: "two@example.com",
        person: { kind: "staff", id: "o2" },
        idempotencyKey: "ai-access:c1:o2",
      }),
    ]);
  });
});

describe("the owners' email about a change of who may connect AI apps", () => {
  it("says who, from what, to what and when, and names no screen to change it on", () => {
    const message = aiAppConnectorsChangedMessage(
      {
        from: "Built-in roles",
        to: "Chosen roles (Editor, Support)",
        toInSubject: "Chosen roles",
        at: AT,
      },
      CHANGER,
      { ...SITE, timezone: null }
    );
    expect(message.subject).toBe(
      "Who may connect AI apps changed to Chosen roles on Acme"
    );
    expect(message.plainText).toBe(
      [
        "Who may connect AI apps on Acme changed from Built-in roles to Chosen roles (Editor, Support)",
        "Changed by: Ayesha Khan (ayesha@example.com)",
        "From: Built-in roles",
        "To: Chosen roles (Editor, Support)",
        "When: 13 Dec 2026, 18:31 UTC",
        "Site: Acme",
        "If you didn’t expect this change, have someone who manages AI access set it back, and check the Activity log for what happened.",
        "Open the Activity log: https://acme.example/admin/settings/activity-log",
        "You get this because you’re an owner of Acme. Every owner gets an email for every change of AI access.",
      ].join("\n\n")
    );
  });

  it("keeps a role's name from passing for a line or a tag of the email's own", () => {
    const message = aiAppConnectorsChangedMessage(
      {
        from: "Built-in roles",
        to: "Chosen roles (<b>x</b>\n\nTo: Off)",
        toInSubject: "Chosen roles",
        at: AT,
      },
      CHANGER,
      SITE
    );
    expect(message.html).not.toContain("<b>");
    expect(message.plainText).toContain(
      "To: Chosen roles (<b>x</b> To: Off)\n"
    );
    expect(message.subject).not.toContain("\n");
  });
});
