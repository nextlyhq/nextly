/**
 * The "Missing fields" alert's declaration and how the report's pass follows
 * it: an alert for the people who may edit pages, never emailed by default,
 * telling each reader their own count; recorded while the report holds a
 * broken binding, fixed once it holds none.
 */
import { definePlugin, type PluginRouteIdentity } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

const readers = vi.hoisted(() => ({
  byId: new Map<string, { id: string; role?: string } | null>(),
  asked: [] as string[],
}));

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  noticeReaderFor: async (userId: string) => {
    readers.asked.push(userId);
    const user = readers.byId.get(userId) ?? null;
    return user === null ? null : { user };
  },
}));

import {
  alertFollowsPass,
  BINDINGS_TO_FIX_KIND_KEY,
  BINDINGS_TO_FIX_OCCURRENCE,
  BINDINGS_TO_FIX_SUBJECT,
  bindingsToFixKind,
  bindingsToFixWords,
  reportBindingsToFix,
  withRenamedBindingsAlert,
} from "./alert";
import type { StoredDocumentReport } from "./store";

/** Counts as the report would for each person read as: by id here. */
function countsBy(counts: Record<string, number>) {
  const seen: PluginRouteIdentity["user"][] = [];
  const visible = async (user: PluginRouteIdentity["user"]) => {
    seen.push(user);
    return counts[user.id] ?? 0;
  };
  return { visible, seen };
}

const notice = (id: string) => ({
  id,
  subjectId: BINDINGS_TO_FIX_SUBJECT,
  data: { count: 0 },
});

beforeEach(() => {
  readers.byId = new Map();
  readers.asked = [];
});

describe("the bindings-to-fix kind", () => {
  it("is an alert for the people who may edit pages, never critical, not emailed by default", () => {
    const kind = bindingsToFixKind(countsBy({}).visible);

    expect(kind.key).toBe(BINDINGS_TO_FIX_KIND_KEY);
    expect(kind.key.startsWith("nextlyhq-plugin-page-builder.")).toBe(true);
    expect(kind.intent).toBe("operational");
    expect("critical" in kind && kind.critical).toBeFalsy();
    expect(kind.audience).toEqual({ action: "update", resource: "pages" });
    expect(kind.channels).toEqual({ inApp: true, email: false });
  });

  it("says the reader's own count, and no number for none", () => {
    expect(bindingsToFixWords({ count: 2 }).title).toBe(
      "2 missing fields in the Page Builder"
    );
    expect(bindingsToFixWords({ count: 1 }).title).toBe(
      "1 missing field in the Page Builder"
    );
    expect(bindingsToFixWords({ count: 0 }).title).toBe(
      "Missing fields in the Page Builder"
    );
  });

  it("gives each reader their own count, read as the person core's notices read as", async () => {
    readers.byId.set("ann", { id: "ann", role: "editor" });
    readers.byId.set("gil", { id: "gil", role: "guest" });
    const counts = countsBy({ ann: 2, gil: 0 });
    const kind = bindingsToFixKind(counts.visible);

    const forAnn = await kind.readable!("ann", [notice("n1")]);
    expect([...forAnn]).toEqual([["n1", { count: 2 }]]);
    // The person read as is core's reader's whole answer, claims and all.
    expect(counts.seen[0]).toEqual({ id: "ann", role: "editor" });

    // Nothing of the alert's text for a reader who may see none.
    expect([...(await kind.readable!("gil", [notice("n2")]))]).toEqual([]);
  });

  it("shows only while the reader may see at least one", async () => {
    readers.byId.set("ann", { id: "ann" });
    const counts = { ann: 1 };
    const kind = bindingsToFixKind(countsBy(counts).visible);

    expect(await kind.visible!("ann")).toBe(true);
    // Fixed down to none: hidden at once, before a pass fixes the alert.
    counts.ann = 0;
    expect(await kind.visible!("ann")).toBe(false);
  });

  it("tells an account that is gone nothing, without counting for it", async () => {
    const counts = countsBy({ gone: 5 });
    const kind = bindingsToFixKind(counts.visible);

    expect(await kind.visible!("gone")).toBe(false);
    expect([...(await kind.readable!("gone", [notice("n3")]))]).toEqual([]);
    expect(readers.asked).toEqual(["gone", "gone"]);
    expect(counts.seen).toEqual([]);
  });

  it("is one kind per count and pages collection", () => {
    const { visible } = countsBy({});
    expect(bindingsToFixKind(visible)).toBe(bindingsToFixKind(visible));
    expect(bindingsToFixKind(visible, "site-pages")).not.toBe(
      bindingsToFixKind(visible)
    );
    expect(bindingsToFixKind(visible, "site-pages").audience).toEqual({
      action: "update",
      resource: "site-pages",
    });
  });
});

describe("following the report", () => {
  const stored = (rows: number) =>
    [
      { rows: Array.from({ length: rows }, () => ({})) },
    ] as unknown as readonly StoredDocumentReport[];

  function recorder() {
    const calls: Array<[string, unknown]> = [];
    const notices = {
      record: async (_kind: unknown, input: unknown) => {
        calls.push(["record", input]);
        return { recorded: 1 };
      },
      resolve: async (_kind: unknown, input: unknown) => {
        calls.push(["resolve", input]);
        return 1;
      },
    } as unknown as Parameters<typeof reportBindingsToFix>[0];
    return { calls, notices };
  }

  /** What every record of the alert hands core. */
  const RECORDED = {
    subjectId: BINDINGS_TO_FIX_SUBJECT,
    occurrence: BINDINGS_TO_FIX_OCCURRENCE,
    data: { count: 0 },
    onRepeat: "reopen",
  };

  it("records one occurrence with the same snapshot on every pass, no number stored, opening a fixed alert again", async () => {
    const { calls, notices } = recorder();
    const kind = bindingsToFixKind(countsBy({}).visible);

    await reportBindingsToFix(notices, kind, stored(3));
    await reportBindingsToFix(notices, kind, stored(1));

    expect(calls).toEqual([
      ["record", RECORDED],
      ["record", RECORDED],
    ]);
  });

  it("hands core the same record from two writers in one run, so neither makes the alert unread again", async () => {
    const first = recorder();
    const second = recorder();
    const kind = bindingsToFixKind(countsBy({}).visible);

    // Two server instances, each with its own pass over the shared report.
    await reportBindingsToFix(first.notices, kind, stored(2));
    await reportBindingsToFix(second.notices, kind, stored(2));

    expect(first.calls).toEqual([["record", RECORDED]]);
    expect(second.calls).toEqual(first.calls);
  });

  it("hands core the same record after a restart, nothing having been held in memory", async () => {
    const before = recorder();
    await reportBindingsToFix(
      before.notices,
      bindingsToFixKind(countsBy({}).visible),
      stored(2)
    );

    // A restarted server: the module loaded afresh, with nothing carried over.
    vi.resetModules();
    const restarted = await import("./alert");
    const after = recorder();
    await restarted.reportBindingsToFix(
      after.notices,
      restarted.bindingsToFixKind(countsBy({}).visible),
      stored(2)
    );

    expect(after.calls).toEqual(before.calls);
  });

  it("fixes the alert once the report holds none", async () => {
    const { calls, notices } = recorder();
    const kind = bindingsToFixKind(countsBy({}).visible);

    await reportBindingsToFix(notices, kind, stored(0));
    await reportBindingsToFix(notices, kind, []);

    expect(calls).toEqual([
      ["resolve", { subjectId: BINDINGS_TO_FIX_SUBJECT }],
      ["resolve", { subjectId: BINDINGS_TO_FIX_SUBJECT }],
    ]);
  });
});

describe("which passes the alert follows", () => {
  const deadline = new Date("2026-12-24T10:00:00Z");
  const before = deadline.getTime() - 1;

  it("follows a pass that finished within its time, complete or current", () => {
    expect(alertFollowsPass("complete", deadline, before)).toBe(true);
    expect(alertFollowsPass("current", deadline, before)).toBe(true);
  });

  it("leaves a paused pass, and one that ran to its deadline, to the next pass", () => {
    expect(alertFollowsPass("paused", deadline, before)).toBe(false);
    expect(alertFollowsPass("complete", deadline, deadline.getTime())).toBe(
      false
    );
    expect(alertFollowsPass("current", deadline, deadline.getTime() + 1)).toBe(
      false
    );
  });
});

describe("a renamed pages collection", () => {
  it("addresses the alert by the renamed collection, so a renamed site starts", () => {
    const { visible } = countsBy({});
    const plugin = withRenamedBindingsAlert(
      definePlugin({
        name: "pb-test",
        version: "0.0.0",
        contributes: {
          collections: [{ slug: "pages", fields: [] } as never],
          notices: [bindingsToFixKind(visible)],
        },
      }),
      visible
    );

    const renamed = plugin.rename!({ pages: "site-pages" });

    const kind = renamed.contributes?.notices?.find(
      each => each.key === BINDINGS_TO_FIX_KIND_KEY
    );
    expect(kind?.audience).toEqual({
      action: "update",
      resource: "site-pages",
    });
    // The kind a renamed site's pass records with is the one it declared.
    expect(kind).toBe(bindingsToFixKind(visible, "site-pages"));
  });
});
