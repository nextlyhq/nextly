/**
 * The startup check on the emails plugins declare to the site's owners: each
 * fault refuses the start and names the plugin and the place in its list,
 * and what passes is kept as frozen copies by event, so a list a plugin
 * changes after its start changes nothing.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../errors/nextly-error";

import type { PluginDefinition } from "./plugin-context";
import {
  collectSuperAdminEmails,
  publishedSuperAdminEmails,
  publishSuperAdminEmails,
  stageSuperAdminEmails,
  SUPER_ADMIN_EMAILS_MAX,
} from "./validate-super-admin-emails";

const PLUGIN = "@acme/ai";

/** A valid declaration, with `overrides` laid over it. */
function email(overrides: Record<string, unknown> = {}): unknown {
  return {
    event: "providers-changed",
    label: "AI providers changed in the config",
    why: "Content may now be sent to a new AI provider or address.",
    ...overrides,
  };
}

/** A plugin declaring `superAdminEmails` as given. */
function plugin(
  superAdminEmails: unknown,
  enabled?: boolean
): PluginDefinition {
  return {
    name: PLUGIN,
    version: "1.0.0",
    nextly: "*",
    ...(enabled === undefined ? {} : { enabled }),
    contributes: { superAdminEmails } as PluginDefinition["contributes"],
  };
}

/** The refusal's reason and index, or a failure when the start isn't refused. */
function refusal(superAdminEmails: unknown): {
  reason: unknown;
  index: unknown;
  plugin: unknown;
} {
  try {
    collectSuperAdminEmails([plugin(superAdminEmails)]);
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    return {
      reason: error.logContext?.reason,
      index: error.logContext?.index,
      plugin: error.logContext?.plugin,
    };
  }
  throw new Error("the start was not refused");
}

describe("the startup check on a plugin's emails to the owners", () => {
  it("keeps what passes, by boot name and event, frozen, with perDay 1 by default", () => {
    const declared = collectSuperAdminEmails([
      plugin([email(), email({ event: "key-rotated", perDay: 3 })]),
    ]);
    const mine = declared.get(PLUGIN);
    expect([...(mine?.keys() ?? [])]).toEqual([
      "providers-changed",
      "key-rotated",
    ]);
    expect(mine?.get("providers-changed")?.perDay).toBe(1);
    expect(mine?.get("key-rotated")?.perDay).toBe(3);
    expect(Object.isFrozen(mine?.get("providers-changed"))).toBe(true);
  });

  it("keeps a copy, so a list changed after the start changes nothing", () => {
    const list = [email()] as Array<Record<string, unknown>>;
    const declared = collectSuperAdminEmails([plugin(list)]);
    list[0].label = "Something else";
    list.push(email({ event: "added-later" }) as Record<string, unknown>);
    const mine = declared.get(PLUGIN);
    expect(mine?.get("providers-changed")?.label).toBe(
      "AI providers changed in the config"
    );
    expect(mine?.has("added-later")).toBe(false);
  });

  it("skips a plugin turned off and one that declares none", () => {
    expect(
      collectSuperAdminEmails([plugin([email()], false), plugin(undefined)])
        .size
    ).toBe(0);
  });

  it.each([
    [
      "a list that isn't one",
      { not: "a list" },
      "plugin-super-admin-emails-invalid",
      undefined,
    ],
    [
      "an entry that isn't a declaration",
      [null],
      "plugin-super-admin-email-invalid",
      0,
    ],
    [
      "an event with capitals",
      [email({ event: "Providers" })],
      "plugin-super-admin-email-event-invalid",
      0,
    ],
    [
      "an event with a dot",
      [email({ event: "a.b" })],
      "plugin-super-admin-email-event-invalid",
      0,
    ],
    [
      "an event of 49 characters",
      [email({ event: "e".repeat(49) })],
      "plugin-super-admin-email-event-invalid",
      0,
    ],
    [
      "an event declared twice",
      [email(), email()],
      "plugin-super-admin-email-duplicate",
      1,
    ],
    [
      "no label",
      [email({ label: undefined })],
      "plugin-super-admin-email-words-invalid",
      0,
    ],
    [
      "a label on two lines",
      [email({ label: "One\nTwo" })],
      "plugin-super-admin-email-words-invalid",
      0,
    ],
    [
      "no reason",
      [email({ why: "  " })],
      "plugin-super-admin-email-words-invalid",
      0,
    ],
    [
      "perDay 0",
      [email({ perDay: 0 })],
      "plugin-super-admin-email-per-day-invalid",
      0,
    ],
    [
      "perDay 4",
      [email({ perDay: 4 })],
      "plugin-super-admin-email-per-day-invalid",
      0,
    ],
    [
      "perDay 1.5",
      [email({ perDay: 1.5 })],
      "plugin-super-admin-email-per-day-invalid",
      0,
    ],
    [
      "one more than the most",
      Array.from({ length: SUPER_ADMIN_EMAILS_MAX + 1 }, (_, at) =>
        email({ event: `event-${at}` })
      ),
      "plugin-super-admin-emails-too-many",
      SUPER_ADMIN_EMAILS_MAX,
    ],
  ])(
    "refuses %s, naming the plugin and the place",
    (_case, declared, reason, index) => {
      expect(refusal(declared)).toEqual({ reason, index, plugin: PLUGIN });
    }
  );

  it("takes as many as the most", () => {
    const declared = collectSuperAdminEmails([
      plugin(
        Array.from({ length: SUPER_ADMIN_EMAILS_MAX }, (_, at) =>
          email({ event: `event-${at}` })
        )
      ),
    ]);
    expect(declared.get(PLUGIN)?.size).toBe(SUPER_ADMIN_EMAILS_MAX);
  });
});

describe("the declarations a start publishes", () => {
  it("are read by a copy of the module loaded apart, as a request in another server module graph reads them", async () => {
    // Next.js can evaluate this module in more than one server module graph:
    // the start publishes in one, and Settings' request may read in another.
    publishSuperAdminEmails(collectSuperAdminEmails([plugin([email()])]));
    vi.resetModules();
    const apart = await import("./validate-super-admin-emails");
    expect(apart.publishedSuperAdminEmails).not.toBe(publishedSuperAdminEmails);
    expect([
      ...(apart.publishedSuperAdminEmails().get(PLUGIN)?.keys() ?? []),
    ]).toEqual(["providers-changed"]);
    publishSuperAdminEmails(new Map());
  });
});

describe("the declarations a dev reload publishes", () => {
  const before = () => collectSuperAdminEmails([plugin([email()])]);
  const after = () =>
    collectSuperAdminEmails([plugin([email({ event: "key-rotated" })])]);
  const events = () => [
    ...(publishedSuperAdminEmails().get(PLUGIN)?.keys() ?? []),
  ];

  it("are held until the reload commits, then installed", () => {
    publishSuperAdminEmails(before());
    const stage = stageSuperAdminEmails();
    publishSuperAdminEmails(after());
    expect(events()).toEqual(["providers-changed"]);
    stage.commit();
    expect(events()).toEqual(["key-rotated"]);
    publishSuperAdminEmails(new Map());
  });

  it("are dropped when the reload is refused, keeping what ran before", () => {
    publishSuperAdminEmails(before());
    const stage = stageSuperAdminEmails();
    publishSuperAdminEmails(after());
    stage.abandon();
    expect(events()).toEqual(["providers-changed"]);
    // Settled once: a commit after the abandon installs nothing.
    stage.commit();
    expect(events()).toEqual(["providers-changed"]);
    // And publishing is direct again once the stage is settled.
    publishSuperAdminEmails(after());
    expect(events()).toEqual(["key-rotated"]);
    publishSuperAdminEmails(new Map());
  });
});
