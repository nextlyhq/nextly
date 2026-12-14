/**
 * How a job keeps who retried or cancelled it: the newest ten actions, a
 * malformed history read as none (and so replaced by the next write), and a
 * deleted person erased from the entries that name them while a key's
 * entries stay.
 */
import { describe, expect, it } from "vitest";

import {
  erasedPersonActions,
  readPersonActions,
  withPersonAction,
  type JobPersonAction,
} from "../job-person-action-record";

const AT = new Date("2026-01-01T00:00:00.000Z");

/** `n` actions by distinct people, oldest first, as stored text. */
function history(n: number): string | null {
  let stored: string | null = null;
  for (let i = 0; i < n; i += 1) {
    stored = withPersonAction(
      stored,
      i % 2 === 0 ? "retry" : "cancel",
      { type: "user", id: `u${i}`, name: `Person ${i}` },
      new Date(AT.getTime() + i * 1000)
    );
  }
  return stored;
}

describe("a job's person actions", () => {
  it("keeps the newest ten, dropping the oldest first", () => {
    const kept = readPersonActions(history(12));
    expect(kept).toHaveLength(10);
    // u0 and u1 are the two oldest; u2 to u11 remain, in order.
    expect(kept.map(entry => entry.by?.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `u${i + 2}`)
    );
  });

  it("keeps all of a history at the cap", () => {
    // The control: a cap one too low would satisfy the case above too.
    expect(readPersonActions(history(10))).toHaveLength(10);
  });

  it("reads a malformed history as none, so the next write replaces it", () => {
    for (const stored of ["{not json", '{"action":"retry"}', '[{"by":3}]']) {
      expect(readPersonActions(stored)).toEqual([]);
      const next = readPersonActions(
        withPersonAction(stored, "cancel", null, AT)
      );
      expect(next).toEqual([
        { action: "cancel", at: AT.toISOString(), by: null },
      ]);
    }
  });
});

describe("erasing a deleted person", () => {
  const stored = JSON.stringify([
    {
      action: "retry",
      at: AT.toISOString(),
      by: { type: "user", id: "gone", name: "Ada" },
    },
    {
      action: "cancel",
      at: AT.toISOString(),
      by: { type: "apiKey", id: "gone", name: "Deploy key" },
    },
    {
      action: "retry",
      at: AT.toISOString(),
      by: { type: "user", id: "kept", name: "Bo" },
    },
  ] satisfies JobPersonAction[]);

  it("erases only the entries naming that person, keeping the action and time", () => {
    const erased = readPersonActions(erasedPersonActions(stored, "gone"));
    expect(erased).toEqual([
      {
        action: "retry",
        at: AT.toISOString(),
        by: { type: "user", id: null, name: null, erased: true },
      },
      // A key is not a person, even one whose id happens to match.
      {
        action: "cancel",
        at: AT.toISOString(),
        by: { type: "apiKey", id: "gone", name: "Deploy key" },
      },
      {
        action: "retry",
        at: AT.toISOString(),
        by: { type: "user", id: "kept", name: "Bo" },
      },
    ]);
  });

  it("asks for no write when nothing names them", () => {
    expect(erasedPersonActions(stored, "someone-else")).toBeNull();
    expect(erasedPersonActions(null, "gone")).toBeNull();
  });
});
