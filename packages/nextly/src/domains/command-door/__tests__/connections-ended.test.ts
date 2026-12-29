/** What the activity row of ended connections says, and how long it may get. */
import { afterEach, describe, expect, it, vi } from "vitest";

import * as settings from "../../audit/record-settings-activity";
import { recordConnectionsEnded } from "../ai-access-activity";

const tx = { getDrizzle: () => ({}) };

/** The facts of every row written for `rows`. */
async function factsFor(
  rows: Array<{ id: string; userId: string; purpose: string }>
) {
  const written = vi
    .spyOn(settings, "recordSettingsActivityIn")
    .mockResolvedValue();
  await recordConnectionsEnded(
    { actor: { type: "user", id: "ada" }, source: "core:sign-ins", rows },
    tx
  );
  return written.mock.calls.map(([, input]) => input.metadata);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the row of ended connections", () => {
  it("is one for each person, naming what of theirs ended", async () => {
    expect(
      await factsFor([
        { id: "a", userId: "ben", purpose: "cli-sign-in" },
        { id: "b", userId: "cy", purpose: "cli-sign-in" },
        { id: "c", userId: "ben", purpose: "agent-pass" },
      ])
    ).toMatchObject([
      {
        person: "ben",
        ended: 2,
        kinds: { "cli-sign-in": 1, "agent-pass": 1 },
        connections: ["a", "c"],
      },
      { person: "cy", ended: 1, connections: ["b"] },
    ]);
  });

  it("names 200 at most, a computer before its agents, and still says how many ended", async () => {
    const [facts] = await factsFor([
      ...Array.from({ length: 229 }, (_, i) => ({
        id: `n${i}`,
        userId: "ben",
        purpose: "agent-pass",
      })),
      { id: "computer", userId: "ben", purpose: "cli-sign-in" },
    ]);
    expect(facts?.connections).toHaveLength(200);
    expect(facts?.connections).toContain("computer");
    expect(facts?.ended).toBe(230);
  });
});
