/**
 * Changing the test inbox, with the site's `nextly_meta` stood in by a fake
 * that keeps the order of every call:
 *
 * - the address is read under the change's transaction, locked, after a row
 *   to lock is made where none is set yet: a missing row locks nothing, so
 *   two changes racing from no address would each read "none" and one could
 *   undo the other unrecorded;
 * - a change records its activity row in the same transaction; setting what
 *   is already there records nothing.
 */
import { describe, expect, it, vi } from "vitest";

import { fakeMeta } from "../../usage-data/__tests__/fake-meta";
import {
  changeTestInbox,
  testInboxChangeMessage,
} from "../settings/test-inbox";

const ACTOR = { type: "user" as const, id: "user-sara" };

/** The fake, with `upsert`, and every call kept in order. */
function inboxMeta() {
  const meta = fakeMeta();
  const calls: string[] = [];
  const { getEntry, insertIfAbsent, delete: remove } = meta;
  return {
    calls,
    meta: Object.assign(meta, {
      upsert: vi.fn(async (key: string, value: unknown) => {
        calls.push("upsert");
        meta.rows.set(key, JSON.stringify(value));
      }),
      getEntry: vi.fn(
        async (
          key: string,
          executor?: unknown,
          options?: { lock?: boolean }
        ) => {
          calls.push(options?.lock ? "read-locked" : "read");
          return getEntry(key, executor, options);
        }
      ),
      insertIfAbsent: vi.fn(
        async (key: string, value: unknown, executor?: unknown) => {
          calls.push(`make-row:${String(executor)}`);
          return insertIfAbsent(key, value, executor);
        }
      ),
      delete: vi.fn(async (key: string) => {
        calls.push("delete");
        return remove(key);
      }),
    }),
  };
}

/** One transaction, its handle named so the calls can say which they ran on. */
const transaction = async <T>(work: (tx: unknown) => Promise<T>) =>
  work("the-transaction");

describe("changing the test inbox", () => {
  it("makes a row to lock where none is set, then reads it locked, all on the change's transaction", async () => {
    const { meta, calls } = inboxMeta();
    const recorded: unknown[] = [];

    const result = await changeTestInbox(
      {
        meta,
        transaction,
        recordChange: async (_actor, tx) => {
          recorded.push(tx);
        },
      },
      { address: "qa@harborcafe.com", actor: ACTOR }
    );

    expect(result).toEqual({ changed: true, address: "qa@harborcafe.com" });
    expect(calls.slice(0, 2)).toEqual([
      "make-row:the-transaction",
      "read-locked",
    ]);
    expect(recorded).toEqual(["the-transaction"]);
  });

  it("keeps the row on removal, holding nothing, so every later change locks a row that is there", async () => {
    const { meta, calls } = inboxMeta();
    const deps = { meta, transaction, recordChange: async () => undefined };
    await changeTestInbox(deps, { address: "qa@harborcafe.com", actor: ACTOR });

    expect(
      await changeTestInbox(deps, { address: null, actor: ACTOR })
    ).toEqual({ changed: true, address: null });

    // A removal that deleted the row would leave the next change nothing to
    // lock between its insert and its read: a third change could slip in.
    expect(calls).not.toContain("delete");
    expect(meta.rows.has("site.catch-all-address")).toBe(true);
    const entry = await meta.getEntry("site.catch-all-address");
    expect(entry).toEqual({ present: true, value: null });
  });

  it("records nothing where the address is already the one asked for", async () => {
    const { meta } = inboxMeta();
    const recorded: unknown[] = [];
    const deps = {
      meta,
      transaction,
      recordChange: async (_actor: unknown, tx: unknown) => {
        recorded.push(tx);
      },
    };
    await changeTestInbox(deps, { address: "qa@harborcafe.com", actor: ACTOR });

    expect(
      await changeTestInbox(deps, {
        address: " qa@harborcafe.com ",
        actor: ACTOR,
      })
    ).toEqual({ changed: false, address: "qa@harborcafe.com" });
    expect(recorded).toHaveLength(1);
  });
});

describe("what a change says", () => {
  it("promises the log only where the site's email rule falls back to it", () => {
    expect(
      testInboxChangeMessage({ changed: true, address: null }, "catch-all")
    ).toBe("Test inbox removed: email is written to the log.");
    // A config that sends email normally, or a site that writes it to the
    // log anyway, never reads the inbox: its removal changes no delivery.
    for (const email of ["normal", "log"] as const) {
      expect(
        testInboxChangeMessage({ changed: true, address: null }, email)
      ).toBe("Test inbox removed.");
    }
    expect(
      testInboxChangeMessage(
        { changed: true, address: "qa@example.com" },
        "catch-all"
      )
    ).toBe("Test inbox saved.");
    expect(
      testInboxChangeMessage(
        { changed: false, address: "qa@example.com" },
        "normal"
      )
    ).toBe("The test inbox is already set to that.");
  });
});
