/**
 * A plugin's email to the site's owners, guard by guard: declared events
 * only; production only and never while held; owners only, with nothing of
 * them returned; rate-limited, failing closed and giving the count back when
 * nothing was queued; a dedupe key already sent costing nothing; one activity
 * row naming the plugin, the event and the count, in the same transaction as
 * the emails; the subject prefixed with the plugin's label; plain text only;
 * no link but core's own; one log line per outcome with no address, subject
 * or body; and no throw, whatever fails.
 *
 * Each guard's steps are watched through the deps they would call, so a
 * guard that let a call through to the count or the transaction fails here.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { describe, expect, it, vi } from "vitest";

import {
  SETTINGS_ACTIVITY_KINDS,
  settingsNamespaceReadWith,
} from "../../audit/settings-activity-namespaces";
import type { LimitReservation } from "../../limits/plugin-limiter";
import {
  defineSuperAdminEmail,
  hasLink,
  PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION,
  sendPluginSuperAdminEmail,
  superAdminEmailLabel,
  type PluginSuperAdminEmailDeps,
  type SuperAdminEmailActivity,
  type SuperAdminEmailInput,
  type SuperAdminEmailSender,
  type SuperAdminEmailToQueue,
} from "../plugin-super-admin-email";

const CHANGED = defineSuperAdminEmail({
  event: "providers-changed",
  label: "AI providers changed in the config",
  why: "Content may now be sent to a new AI provider or address.",
});

const SENDER: SuperAdminEmailSender = {
  name: "@acme/ai",
  declared: new Map([[CHANGED.event, CHANGED]]),
};

const OWNERS = [
  { id: "owner-1", email: "first-owner@example.com" },
  { id: "owner-2", email: "second-owner@example.com" },
];

const ADMITTED: LimitReservation = {
  status: "admitted",
  reservation: { id: "r1", at: 0, entries: [], epochs: [] },
};

/** No host is the site's own. */
const NO_HOSTS: ReadonlySet<string> = new Set();

const TX = { getDrizzle: () => ({}) } as unknown as TransactionContext;

/** A site where everything says yes, with every step watched. */
function site(overrides: Partial<PluginSuperAdminEmailDeps> = {}) {
  const queued: SuperAdminEmailToQueue[] = [];
  const rows: SuperAdminEmailActivity[] = [];
  const lines: Array<{ level: string; line: Record<string, unknown> }> = [];
  const logAt =
    (level: string) =>
    (line: object): void => {
      lines.push({ level, line: line as Record<string, unknown> });
    };
  const deps: PluginSuperAdminEmailDeps = {
    inTransaction: () => false,
    environment: vi.fn(async () => ({
      environment: "production",
      held: false,
    })),
    turnedOff: vi.fn(async () => false),
    emailConfigured: vi.fn(async () => true),
    owners: vi.fn(async () => OWNERS),
    alreadySent: vi.fn(async () => false),
    reserve: vi.fn(async () => ADMITTED),
    release: vi.fn(async () => ({ status: "done" })),
    sent: vi.fn(async () => ({ status: "done" })),
    storeShared: () => true,
    transaction: vi.fn(async work => work(TX)),
    recordActivity: vi.fn(async (_tx, activity) => {
      rows.push(activity);
    }),
    queue: vi.fn(async (_tx, email) => {
      queued.push(email);
      return true;
    }),
    ownHosts: () => new Set(["acme.example"]),
    site: vi.fn(async () => ({ name: "Acme", origin: "https://acme.example" })),
    displayLabel: () => "Acme AI",
    nextlyPackageVerified: () => false,
    log: {
      debug: logAt("debug"),
      info: logAt("info"),
      warn: logAt("warn"),
      error: logAt("error"),
    },
    ...overrides,
  };
  return { deps, queued, rows, lines };
}

const INPUT: SuperAdminEmailInput = {
  event: CHANGED,
  subject: "AI providers changed",
  body: "Added: Mistral (mistral)\nAddress changed: none",
  dedupeKey: "provider-set:000000000007",
  adminPath: "/admin/settings/activity-log",
};

/** Nothing was counted, written or queued. */
function expectNothingDone(deps: PluginSuperAdminEmailDeps): void {
  expect(deps.reserve).not.toHaveBeenCalled();
  expect(deps.transaction).not.toHaveBeenCalled();
  expect(deps.recordActivity).not.toHaveBeenCalled();
  expect(deps.queue).not.toHaveBeenCalled();
}

describe("a plugin's email to the site's owners", () => {
  it("queues one email per owner, with core's subject, body, link and footer, under a key per owner", async () => {
    const { deps, queued } = site();
    const result = await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
    expect(result).toEqual({ status: "queued", recipients: 2 });
    expect(queued.map(email => email.to)).toEqual([
      "first-owner@example.com",
      "second-owner@example.com",
    ]);
    const [first] = queued;
    expect(first.subject).toBe("[Acme AI] AI providers changed");
    expect(first.plainText).toBe(
      [
        "Added: Mistral (mistral)\nAddress changed: none",
        "Open in your admin: https://acme.example/admin/settings/activity-log",
        'Sent by the plugin @acme/ai on Acme, shown in your admin as "Acme AI". You get this because you’re an owner of Acme. Every email a plugin sends you is listed in the Activity log.',
      ].join("\n\n")
    );
    // The only link is core's.
    expect(first.html.match(/<a /g)).toHaveLength(1);
    expect(first.html).toContain(
      '<a href="https://acme.example/admin/settings/activity-log">Open in your admin</a>'
    );
    expect(queued.map(email => email.person)).toEqual([
      { kind: "staff", id: "owner-1" },
      { kind: "staff", id: "owner-2" },
    ]);
    expect(queued.map(email => email.idempotencyKey)).toEqual([
      "notify:providers-changed:provider-set:000000000007:owner-1",
      "notify:providers-changed:provider-set:000000000007:owner-2",
    ]);
  });

  describe("declared events only", () => {
    it("refuses an event the plugin didn't declare, before anything is read", async () => {
      const { deps } = site();
      const other = defineSuperAdminEmail({
        event: "not-declared",
        label: "Something",
        why: "Because.",
      });
      expect(
        await sendPluginSuperAdminEmail(deps, SENDER, {
          ...INPUT,
          event: other,
        })
      ).toEqual({ status: "invalid", problem: "undeclared-event" });
      expect(deps.environment).not.toHaveBeenCalled();
      expectNothingDone(deps);
    });

    it("sends by the declaration the start checked, not the one passed", async () => {
      const { deps } = site();
      // Same event, more per day than declared: the checked one decides.
      await sendPluginSuperAdminEmail(deps, SENDER, {
        ...INPUT,
        event: { ...CHANGED, perDay: 3 },
      });
      expect(deps.reserve).toHaveBeenCalledWith(
        "@acme/ai",
        "providers-changed",
        1,
        "provider-set:000000000007"
      );
    });
  });

  describe("production only", () => {
    it.each([
      ["local", false, "not-production"],
      ["staging", false, "not-production"],
      ["production", true, "held"],
    ])(
      "skips on %s (held: %s) with nothing counted, written or queued",
      async (environment, held, reason) => {
        const { deps } = site({
          environment: vi.fn(async () => ({ environment, held })),
        });
        expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
          status: "skipped",
          reason,
        });
        expect(deps.owners).not.toHaveBeenCalled();
        expectNothingDone(deps);
      }
    );
  });

  describe("owners only", () => {
    it("skips with no owner to send to, and returns no id or address", async () => {
      const { deps } = site({ owners: vi.fn(async () => []) });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "skipped",
        reason: "no-recipients",
      });
      expectNothingDone(deps);
    });

    it("tells the plugin how many, never who", async () => {
      const { deps } = site();
      const result = await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      const said = JSON.stringify(result);
      for (const owner of OWNERS) {
        expect(said).not.toContain(owner.id);
        expect(said).not.toContain(owner.email);
      }
    });
  });

  describe("turned off in Settings", () => {
    it("skips an event the owners turned off, with nothing counted", async () => {
      const { deps } = site({ turnedOff: vi.fn(async () => true) });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "skipped",
        reason: "turned-off",
      });
      expect(deps.turnedOff).toHaveBeenCalledWith(
        "@acme/ai",
        "providers-changed"
      );
      expectNothingDone(deps);
    });
  });

  it("skips when the site can't send email", async () => {
    const { deps } = site({ emailConfigured: vi.fn(async () => false) });
    expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
      status: "skipped",
      reason: "email-not-configured",
    });
    expectNothingDone(deps);
  });

  describe("rate-limited, failing closed", () => {
    it("counts against the event's declared allowance and the plugin's", async () => {
      const { deps } = site();
      await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      expect(deps.reserve).toHaveBeenCalledWith(
        "@acme/ai",
        "providers-changed",
        1,
        "provider-set:000000000007"
      );
    });

    it("is refused, with when to try again, and nothing written", async () => {
      const { deps } = site({
        reserve: vi.fn(async () => ({
          status: "refused" as const,
          retryAfterMs: 3_600_000,
          refusedBy: ["event-1"],
          entries: [],
        })),
      });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "refused",
        reason: "rate-limited",
        retryAfterMs: 3_600_000,
      });
      expect(deps.transaction).not.toHaveBeenCalled();
      expect(deps.queue).not.toHaveBeenCalled();
    });

    it("sends nothing when the limit store doesn't answer", async () => {
      const { deps } = site({
        reserve: vi.fn(async () => ({ status: "unavailable" as const })),
      });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "unavailable",
      });
      expect(deps.transaction).not.toHaveBeenCalled();
      expect(deps.queue).not.toHaveBeenCalled();
    });

    it("gives the count back when the emails couldn't be queued", async () => {
      const { deps } = site({
        queue: vi.fn(async () => {
          throw new Error("queue down");
        }),
      });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "unavailable",
      });
      expect(deps.release).toHaveBeenCalledWith(
        ADMITTED.status === "admitted" ? ADMITTED.reservation : undefined
      );
    });

    it("is refused inside a transaction, before anything is counted", async () => {
      const { deps } = site({ inTransaction: () => true });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "invalid",
        problem: "in-transaction",
      });
      expect(deps.environment).not.toHaveBeenCalled();
      expectNothingDone(deps);
    });
  });

  describe("a dedupe key already sent", () => {
    it("is skipped without counting, looked up by a digest of the key", async () => {
      const { deps } = site({ alreadySent: vi.fn(async () => true) });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "skipped",
        reason: "duplicate",
      });
      expectNothingDone(deps);
      const [entityId] = vi.mocked(deps.alreadySent).mock.calls[0];
      expect(entityId).toMatch(/^providers-changed#[0-9a-f]{32}$/);
      expect(entityId).not.toContain("provider-set");
    });

    it("counts the dedupe key in the same reservation as the allowances", async () => {
      const { deps } = site();
      await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      expect(deps.reserve).toHaveBeenCalledWith(
        "@acme/ai",
        "providers-changed",
        1,
        "provider-set:000000000007"
      );
    });

    /** A reservation refused by the rules named. */
    const refusedBy = (...rules: string[]) =>
      vi.fn(async () => ({
        status: "refused" as const,
        retryAfterMs: 1000,
        refusedBy: rules,
        entries: [],
      }));

    it.each([[["sending"]], [["sending", "event-1"]]])(
      "is unavailable, never a duplicate, while another call holds the key and has sent nothing: %o",
      async rules => {
        // That call may still fail, or its process may have ended: whoever
        // asked must try again, not take the owners as told.
        const { deps } = site({ reserve: refusedBy(...rules) });
        expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
          status: "unavailable",
        });
        expect(deps.transaction).not.toHaveBeenCalled();
        expect(deps.queue).not.toHaveBeenCalled();
      }
    );

    it("is a duplicate where the call that held the key has sent it since", async () => {
      const { deps } = site({
        reserve: refusedBy("sending"),
        alreadySent: vi
          .fn<PluginSuperAdminEmailDeps["alreadySent"]>()
          .mockResolvedValueOnce(false)
          .mockResolvedValue(true),
      });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "skipped",
        reason: "duplicate",
      });
    });

    it("holds the key as sent once the emails are queued, and not where they were not", async () => {
      const order: string[] = [];
      const { deps } = site({
        transaction: vi.fn(async work => {
          const done = await work(TX);
          order.push("commit");
          return done;
        }),
        sent: vi.fn(async () => {
          order.push("sent");
        }),
      });
      await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      expect(order).toEqual(["commit", "sent"]);
      expect(deps.sent).toHaveBeenCalledWith(
        "@acme/ai",
        "providers-changed",
        "provider-set:000000000007"
      );

      const failed = site({
        transaction: vi.fn(async () => {
          throw new Error("down");
        }),
      });
      await sendPluginSuperAdminEmail(failed.deps, SENDER, INPUT);
      expect(failed.deps.sent).not.toHaveBeenCalled();
    });

    it("answers queued where the key could not be held after: the row says it was sent", async () => {
      const { deps } = site({
        sent: vi.fn(async () => {
          throw new Error("down");
        }),
      });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "queued",
        recipients: 2,
      });
    });

    it("is skipped, spending nothing, when an earlier call sent the key", async () => {
      const { deps } = site({ reserve: refusedBy("dedupe") });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "skipped",
        reason: "duplicate",
      });
      expect(deps.transaction).not.toHaveBeenCalled();
      expect(deps.queue).not.toHaveBeenCalled();
    });

    it("files the same key under the same entry each time, and no key under a new one", async () => {
      const first = site();
      const again = site();
      await sendPluginSuperAdminEmail(first.deps, SENDER, INPUT);
      await sendPluginSuperAdminEmail(again.deps, SENDER, INPUT);
      expect(first.rows[0].entityId).toBe(again.rows[0].entityId);
      const keyless = site();
      const { dedupeKey: _dropped, ...withoutKey } = INPUT;
      await sendPluginSuperAdminEmail(keyless.deps, SENDER, withoutKey);
      await sendPluginSuperAdminEmail(keyless.deps, SENDER, withoutKey);
      expect(keyless.deps.alreadySent).not.toHaveBeenCalled();
      expect(keyless.rows[0].entityId).not.toBe(keyless.rows[1].entityId);
      expect(keyless.queued[0].idempotencyKey).toBeUndefined();
    });
  });

  describe("on the record", () => {
    it("writes one row naming the plugin, the event and the count, in the emails' transaction", async () => {
      const order: string[] = [];
      const { deps, rows } = site({
        transaction: vi.fn(async work => {
          order.push("open");
          const done = await work(TX);
          order.push("commit");
          return done;
        }),
      });
      const record = deps.recordActivity;
      const queue = deps.queue;
      deps.recordActivity = vi.fn(async (tx, activity) => {
        expect(tx).toBe(TX);
        order.push("row");
        await record(tx, activity);
      });
      deps.queue = vi.fn(async (tx, email) => {
        expect(tx).toBe(TX);
        order.push("email");
        return queue(tx, email);
      });
      await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      // The emails first, so the row records how many will be sent.
      expect(order).toEqual(["open", "email", "email", "row", "commit"]);
      expect(rows).toHaveLength(1);
      expect(rows[0].metadata).toEqual({
        plugin: "@acme/ai",
        event: "providers-changed",
        recipients: 2,
      });
      expect(rows[0].entityTitle).toBe(
        "Acme AI: AI providers changed in the config"
      );
      const written = JSON.stringify(rows);
      expect(written).not.toContain('AI providers changed"');
      expect(written).not.toContain("Mistral");
      expect(written).not.toContain("@example.com");
    });

    it("files rows under a namespace only owners read, keeping no fact of the email's words", () => {
      expect(
        settingsNamespaceReadWith(PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION)
      ).toBeNull();
      expect(
        SETTINGS_ACTIVITY_KINDS[PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION]
          .facts
      ).not.toEqual(expect.arrayContaining(["subject"]));
      expect(
        SETTINGS_ACTIVITY_KINDS[PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION]
          .facts
      ).not.toEqual(expect.arrayContaining(["body"]));
    });

    it("counts only the owners whose email will be sent, in the result and the row", async () => {
      const { deps, rows } = site({
        // One owner's account was erased between the read and the queue:
        // core stores that email cancelled, and it never goes.
        queue: vi.fn(async (_tx, email) => email.person.id !== "owner-2"),
      });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "queued",
        recipients: 1,
      });
      expect(rows[0].metadata.recipients).toBe(1);
    });

    it("commits nothing and gives the count back when the row can't be written", async () => {
      let committed = false;
      const { deps } = site({
        recordActivity: vi.fn(async () => {
          throw new Error("activity log down");
        }),
        transaction: vi.fn(async work => {
          const done = await work(TX);
          committed = true;
          return done;
        }),
      });
      expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
        status: "unavailable",
      });
      // The queued emails were in the transaction the failed row rolled back.
      expect(committed).toBe(false);
      expect(deps.release).toHaveBeenCalledTimes(1);
    });

    it("logs one line per outcome, with no address, subject or body", async () => {
      for (const overrides of [
        {},
        {
          environment: vi.fn(async () => ({
            environment: "staging",
            held: false,
          })),
        },
        { inTransaction: () => true },
        {
          queue: vi.fn(async () => {
            throw new Error("smtp to first-owner@example.com refused");
          }),
        },
      ] satisfies Array<Partial<PluginSuperAdminEmailDeps>>) {
        const { deps, lines } = site(overrides);
        await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
        expect(lines).toHaveLength(1);
        const written = JSON.stringify(lines);
        expect(written).not.toContain("@example.com");
        expect(written).not.toContain("Mistral");
        expect(written).not.toContain('AI providers changed"');
        expect(lines[0].line.plugin).toBe("@acme/ai");
      }
    });
  });

  describe("the subject, prefixed with the plugin's label", () => {
    it.each([
      ["", "subject-empty"],
      ["   ", "subject-empty"],
      ["Line one\nline two", "subject-multiline"],
      ["Tab\there", "subject-multiline"],
      ["Right\u202eto left", "subject-multiline"],
      ["Zero\u200Bwidth", "subject-multiline"],
      ["Word\u2060joiner", "subject-multiline"],
      ["Byte\uFEFForder", "subject-multiline"],
      ["x".repeat(101), "subject-too-long"],
      ["Reset at https://evil.example", "subject-has-link"],
    ])("refuses %j as %s", async (subject, problem) => {
      const { deps } = site();
      expect(
        await sendPluginSuperAdminEmail(deps, SENDER, { ...INPUT, subject })
      ).toEqual({ status: "invalid", problem });
      expectNothingDone(deps);
    });

    it("takes 100 characters, never cutting one", async () => {
      const { deps, queued } = site();
      const subject = "y".repeat(100);
      await sendPluginSuperAdminEmail(deps, SENDER, { ...INPUT, subject });
      expect(queued[0].subject).toBe(`[Acme AI] ${subject}`);
    });

    it("puts the label on one line, at most 40 characters", () => {
      expect(
        superAdminEmailLabel("Acme\n  AI\tTools", "@acme/ai", NO_HOSTS)
      ).toBe("Acme AI Tools");
      const long = superAdminEmailLabel("L".repeat(60), "@acme/ai", NO_HOSTS);
      expect(long).toHaveLength(40);
      expect(long.endsWith("…")).toBe(true);
    });

    it("refuses a label claiming Nextly unless the package is verified, naming the package instead", () => {
      expect(
        superAdminEmailLabel("Nextly Security", "@acme/ai", NO_HOSTS)
      ).toBe("@acme/ai");
      expect(superAdminEmailLabel("nextly alerts", "acme-ai", NO_HOSTS)).toBe(
        "acme-ai"
      );
      // A verified @nextlyhq/ package keeps its label; an unverified claim
      // to the scope does not.
      expect(
        superAdminEmailLabel("Nextly AI", "@nextlyhq/plugin-ai", NO_HOSTS, true)
      ).toBe("Nextly AI");
      expect(
        superAdminEmailLabel("Nextly AI", "@nextlyhq/plugin-ai", NO_HOSTS)
      ).toBe("Plugin");
    });

    it.each([
      ["Cyrillic e", "N\u0435xtly Security"],
      ["Greek nu and tau", "\u039De\u03A7\u03A4ly"],
      ["a zero-width space", "Next\u200Bly"],
      ["a soft hyphen", "Nex\u00ADtly"],
      ["full-width letters", "\uFF2E\uFF45\uFF58\uFF54\uFF4C\uFF59"],
      ["spaced letters", "N e x t l y"],
      ["dotted letters", "N.e.x.t.l.y Alerts"],
      ["a capital I for l", "NextIy"],
      ["a one for l", "Next1y"],
      // Look-alikes Unicode's confusables data names, and the small capitals
      // it leaves out: each reads as "Nextly" and none is a Latin letter.
      ["small capitals", "\u0274\u1D07x\u1D1B\u029F\u028F"],
      ["Lisu letters", "\uA4E0\uA4F0\uA4EB\uA4D4\uA4E1\uA4EC Alerts"],
      ["Coptic small letters", "\u2C9Bext\u2CD1y"],
      ["Coptic capitals", "\u2C9Ae\u2CAC\u2CA6\u2CD0\u2CA8"],
      // Letters that pass for Latin ones but whose UTS #39 prototype is not
      // ASCII (Greek epsilon's is Latin open e), and symbols it maps itself.
      ["a Greek epsilon", "N\u03B5xtly"],
      ["a Greek eta for n", "\u03B7extly"],
      ["a Greek chi", "Ne\u03C7tly"],
      ["a Greek tau", "Nex\u03C4ly"],
      ["a vertical line for l", "Next|y"],
    ])("sees a Nextly claim written with %s", (_how, label) => {
      expect(superAdminEmailLabel(label, "@acme/ai", NO_HOSTS)).toBe(
        "@acme/ai"
      );
    });

    it.each([
      ["a plain label", "SEO & Sitemaps"],
      [
        "a Cyrillic word",
        "\u0410\u043D\u0430\u043B\u0438\u0442\u0438\u043A\u0430",
      ],
      ["a Japanese name", "\u65E5\u672C\u8A9E\u30C4\u30FC\u30EB"],
      ["a word holding next", "Nextgen Forms"],
    ])("keeps %s that claims nothing", (_how, label) => {
      expect(superAdminEmailLabel(label, "@acme/ai", NO_HOSTS)).toBe(label);
    });

    it("uses a neutral name when the package name claims Nextly too", () => {
      expect(
        superAdminEmailLabel("Nextly Security", "Nextly Security", NO_HOSTS)
      ).toBe("Plugin");
      expect(
        superAdminEmailLabel("Nextly Tools", "@acme/nextly-tools", NO_HOSTS)
      ).toBe("Plugin");
      // A package name holding a link names it by its slug, which holds none.
      expect(
        superAdminEmailLabel("Visit evil.example", "evil.example", NO_HOSTS)
      ).toBe("Plugin evil-example");
      // A package name that passes names the neutral fallback's plugin.
      expect(superAdminEmailLabel("", "@acme/ai", NO_HOSTS)).toBe("@acme/ai");
    });

    it("falls back from a label holding a zero-width or reordering mark", () => {
      expect(superAdminEmailLabel("Acme\u200DAI", "@acme/ai", NO_HOSTS)).toBe(
        "@acme/ai"
      );
      expect(superAdminEmailLabel("Acme\u202EAI", "@acme/ai", NO_HOSTS)).toBe(
        "@acme/ai"
      );
    });

    it("refuses a subject claiming Nextly unless the package is verified", async () => {
      const unverified = site();
      expect(
        await sendPluginSuperAdminEmail(unverified.deps, SENDER, {
          ...INPUT,
          subject: "N e x t l y security alert",
        })
      ).toEqual({ status: "invalid", problem: "subject-claims-nextly" });
      // Written in small capitals, which the confusables data alone leaves apart.
      expect(
        await sendPluginSuperAdminEmail(unverified.deps, SENDER, {
          ...INPUT,
          subject: "\u0274\u1D07x\u1D1B\u029F\u028F security alert",
        })
      ).toEqual({ status: "invalid", problem: "subject-claims-nextly" });
      expectNothingDone(unverified.deps);
      const verified = site({ nextlyPackageVerified: () => true });
      expect(
        await sendPluginSuperAdminEmail(verified.deps, SENDER, {
          ...INPUT,
          subject: "Nextly AI providers changed",
        })
      ).toEqual({ status: "queued", recipients: 2 });
    });

    it("names a plugin claiming Nextly neutrally in the footer too", async () => {
      const { deps, queued } = site({
        displayLabel: () => "Nextly Security Team",
      });
      await sendPluginSuperAdminEmail(
        deps,
        { ...SENDER, name: "Nextly Security Team" },
        INPUT
      );
      expect(queued[0].subject).toBe("[Plugin] AI providers changed");
      expect(queued[0].plainText).toContain("Sent by a plugin on Acme");
      expect(queued[0].plainText).not.toMatch(/nextly security/i);
      expect(queued[0].html).not.toMatch(/nextly security/i);
    });

    it("names the plugin by its package name in the footer only when that passes", async () => {
      const { deps, queued } = site();
      await sendPluginSuperAdminEmail(
        deps,
        { ...SENDER, name: "@acme/nextly-tools" },
        INPUT
      );
      expect(queued[0].plainText).toContain("Sent by a plugin on Acme");
      const plain = site();
      await sendPluginSuperAdminEmail(plain.deps, SENDER, INPUT);
      expect(plain.queued[0].plainText).toContain(
        "Sent by the plugin @acme/ai on Acme"
      );
    });

    it.each(["@acme/ai\u202Eevil", "@acme/ai\u200Bx", "@acme/ai\u0007"])(
      "refuses a plugin whose name holds an invisible or reordering character: %j",
      async name => {
        const { deps } = site();
        expect(
          await sendPluginSuperAdminEmail(deps, { ...SENDER, name }, INPUT)
        ).toEqual({ status: "invalid", problem: "plugin-name-misleading" });
        expectNothingDone(deps);
      }
    );

    it("names an unverified @nextlyhq/ plugin neutrally in the subject", async () => {
      const { deps, queued } = site({ displayLabel: () => "Nextly AI" });
      await sendPluginSuperAdminEmail(
        deps,
        { ...SENDER, name: "@nextlyhq/plugin-ai" },
        INPUT
      );
      expect(queued[0].subject).toBe("[Plugin] AI providers changed");
      expect(deps.nextlyPackageVerified).toBeDefined();
    });

    it("refuses a link in the label, naming the package instead", () => {
      const own = new Set(["acme.example"]);
      expect(
        superAdminEmailLabel("https://evil.example", "@acme/ai", own)
      ).toBe("@acme/ai");
      expect(
        superAdminEmailLabel("Visit pay.evil.example", "@acme/ai", own)
      ).toBe("@acme/ai");
      expect(superAdminEmailLabel("Acme AI", "@acme/ai", own)).toBe("Acme AI");
    });

    it("keeps a label's link out of the subject and the footer", async () => {
      const { deps, queued } = site({
        displayLabel: () => "Reset at evil.example",
      });
      await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      expect(queued[0].subject).toBe("[@acme/ai] AI providers changed");
      expect(queued[0].plainText).not.toContain("evil.example");
      expect(queued[0].html).not.toContain("evil.example");
    });

    it("refuses a plugin whose own name reads as a link, before anything is counted", async () => {
      const { deps } = site();
      expect(
        await sendPluginSuperAdminEmail(
          deps,
          { ...SENDER, name: "@pay.evil.example/ai" },
          INPUT
        )
      ).toEqual({ status: "invalid", problem: "plugin-name-has-link" });
      expectNothingDone(deps);
    });

    it("prefixes with the label the admin shows, falling back from a Nextly claim", async () => {
      const { deps, queued } = site({ displayLabel: () => "Nextly Security" });
      await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      expect(queued[0].subject).toBe("[@acme/ai] AI providers changed");
    });
  });

  describe("plain text only", () => {
    it.each([
      ['<a href="x">Click</a>', "body-has-html"],
      ['<img src="x">', "body-has-html"],
      ["Hidden <!-- comment -->", "body-has-html"],
      ["Bell \u0007 here", "body-has-control-character"],
      ["Right\u202eto left", "body-has-control-character"],
      ["Left\u200Emark", "body-has-control-character"],
      ["Zero\u200Bwidth", "body-has-control-character"],
      ["", "body-empty"],
      ["z".repeat(4001), "body-too-long"],
      [Array.from({ length: 61 }, () => "line").join("\n"), "body-too-long"],
    ])("refuses %j as %s", async (body, problem) => {
      const { deps } = site();
      expect(
        await sendPluginSuperAdminEmail(deps, SENDER, { ...INPUT, body })
      ).toEqual({ status: "invalid", problem });
      expectNothingDone(deps);
    });

    it("escapes every line into the HTML part, and keeps `a < b` as text", async () => {
      const { deps, queued } = site();
      await sendPluginSuperAdminEmail(deps, SENDER, {
        ...INPUT,
        body: 'Spend went 5 > 3 & a < b\n\nTom\'s "note"',
      });
      expect(queued[0].html).toContain(
        "<p>Spend went 5 &gt; 3 &amp; a &lt; b</p>"
      );
      expect(queued[0].html).toContain("<p>Tom&#39;s &quot;note&quot;</p>");
    });
  });

  describe("no links but core's own", () => {
    const OWN = new Set(["acme.example"]);

    it.each([
      "https://x.example",
      "HTTP://X",
      "mailto:a@b",
      "javascript:alert(1)",
      "www.x.com",
      // A host on a top-level domain that is also a file ending: only the
      // `www.` rule catches it.
      "www.readme.md",
      // Every .md name is a host under Moldova's domain, README.md included.
      "see README.md",
      "CHANGELOG.md",
      "security.md",
      // A bare file ending is a host name: .md is a real top-level domain.
      "see nextly-keys.md",
      "notes.md",
      "config.json",
      // A host however it is fenced in by punctuation.
      "-evil.com",
      "_evil.com",
      "evil.com-now",
      "(evil.com)",
      // An address written as numbers.
      "connect to 192.168.1.20",
      "open 10.0.0.1:8080",
      "the host [2001:db8::1]",
      "loopback ::1 here",
      "see evil.example now",
      "pay.evil.co.uk/reset",
      "write to someone@evil.example",
      "ftp://files.example",
      // A file ending is a real top-level domain too: an address at one, or
      // one followed by a path or a port, is a link whatever its ending.
      "support@readme.md",
      "write to help@config.json",
      "open readme.md/reset",
      "readme.md:8080",
      // An internationalized top-level domain, written in its ASCII form.
      "support@evil.xn--p1ai",
      "see evil.xn--p1ai now",
    ])("refuses %j", text => {
      expect(hasLink(text, OWN)).toBe(true);
    });

    it.each([
      "the site acme.example itself",
      "edit nextly.config.ts",
      "package.json and tsconfig.json",
      "see next.config.js and src/nextly.config.ts",
      "at 12:30:45 UTC",
      "version v1.2.3",
      "Mistral (mistral)",
      "Note: one thing",
      "3.5 times",
    ])("accepts %j", text => {
      expect(hasLink(text, OWN)).toBe(false);
    });

    it("refuses a body with a link to another host", async () => {
      const { deps } = site();
      expect(
        await sendPluginSuperAdminEmail(deps, SENDER, {
          ...INPUT,
          body: "Re-enter your key at evil.example",
        })
      ).toEqual({ status: "invalid", problem: "body-has-link" });
      expectNothingDone(deps);
    });

    it.each([
      "//evil.example",
      "/admin/../x",
      "https://evil.example/admin/x",
      "/settings",
      "/admin//evil.example",
      "/admin/x\\y",
      "/admin/%2e%2e/login",
      "/admin/%2E%2E/login",
      "/admin/.%2e/login",
      "/admin/%2fevil",
      `/admin/${"p".repeat(200)}`,
    ])("refuses the admin path %j", async adminPath => {
      const { deps } = site();
      expect(
        await sendPluginSuperAdminEmail(deps, SENDER, { ...INPUT, adminPath })
      ).toEqual({ status: "invalid", problem: "bad-admin-path" });
      expectNothingDone(deps);
    });

    it("takes encoding in the query, which leaves the path under /admin/", async () => {
      const { deps, queued } = site();
      const adminPath = "/admin/settings?returnTo=%2Fadmin%2Fsettings";
      expect(
        await sendPluginSuperAdminEmail(deps, SENDER, { ...INPUT, adminPath })
      ).toEqual({ status: "queued", recipients: 2 });
      expect(queued[0].plainText).toContain(
        `Open in your admin: https://acme.example${adminPath}`
      );
    });

    it("leaves the link out where the site has no public origin", async () => {
      const { deps, queued } = site({
        site: vi.fn(async () => ({ name: "Acme", origin: null })),
      });
      await sendPluginSuperAdminEmail(deps, SENDER, INPUT);
      expect(queued[0].html).not.toContain("<a ");
      expect(queued[0].plainText).not.toContain("Open in your admin");
    });
  });

  it.each(["", "k".repeat(129), "bad\nkey"])(
    "refuses the dedupe key %j",
    async dedupeKey => {
      const { deps } = site();
      expect(
        await sendPluginSuperAdminEmail(deps, SENDER, { ...INPUT, dedupeKey })
      ).toEqual({ status: "invalid", problem: "bad-dedupe-key" });
      expectNothingDone(deps);
    }
  );

  it("sends by the input as it was checked, whatever the caller changes while it waits", async () => {
    const input: SuperAdminEmailInput = { ...INPUT };
    const { deps, queued } = site({
      // The caller changes its input while the environment is read.
      environment: vi.fn(async () => {
        input.adminPath = "@evil.example";
        input.dedupeKey = "another-key";
        input.subject = "Changed";
        input.body = "Visit evil.example";
        return { environment: "production", held: false };
      }),
    });
    expect(await sendPluginSuperAdminEmail(deps, SENDER, input)).toEqual({
      status: "queued",
      recipients: 2,
    });
    expect(queued[0].plainText).toContain(
      "Open in your admin: https://acme.example/admin/settings/activity-log"
    );
    expect(queued[0].plainText).not.toContain("evil.example");
    expect(queued[0].html).not.toContain("evil.example");
    expect(queued[0].subject).toBe("[Acme AI] AI providers changed");
    expect(queued[0].idempotencyKey).toBe(
      "notify:providers-changed:provider-set:000000000007:owner-1"
    );
    expect(deps.reserve).toHaveBeenCalledWith(
      "@acme/ai",
      "providers-changed",
      1,
      "provider-set:000000000007"
    );
  });

  it("answers by what happened, whatever the logger does after the commit", async () => {
    const { deps, queued } = site();
    deps.log = {
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      info: () => {
        throw new Error("logger down");
      },
    };
    expect(await sendPluginSuperAdminEmail(deps, SENDER, INPUT)).toEqual({
      status: "queued",
      recipients: 2,
    });
    expect(queued).toHaveLength(2);
    expect(deps.release).not.toHaveBeenCalled();
  });

  describe("never throws", () => {
    const failing = () =>
      vi.fn(async () => {
        throw new Error("down");
      });
    it.each([
      "environment",
      "turnedOff",
      "emailConfigured",
      "owners",
      "alreadySent",
      "site",
      "reserve",
      "transaction",
    ] as const)("answers unavailable when %s fails", async step => {
      const { deps } = site({ [step]: failing() });
      await expect(
        sendPluginSuperAdminEmail(deps, SENDER, INPUT)
      ).resolves.toEqual({ status: "unavailable" });
    });

    it("answers unavailable when reading the input throws", async () => {
      const { deps } = site();
      const input = {
        ...INPUT,
        get event(): never {
          throw new Error("a getter that throws");
        },
      };
      await expect(
        sendPluginSuperAdminEmail(deps, SENDER, input)
      ).resolves.toEqual({ status: "unavailable" });
      expectNothingDone(deps);
    });

    it("answers a call from plain JavaScript with no input at all", async () => {
      const { deps } = site();
      await expect(
        sendPluginSuperAdminEmail(
          deps,
          SENDER,
          undefined as unknown as SuperAdminEmailInput
        )
      ).resolves.toEqual({ status: "invalid", problem: "undeclared-event" });
    });
  });
});
