/**
 * Core's one rule for which operations a door serves to agents as tools (`nextly/agent-tools`):
 * an operation marked for agents, run on the door, and with no secret input. `nextly mcp`'s
 * server and `nextly agents setup` both read it; each one's own test holds that it asks this rule.
 *
 * What separates the rule from a plausible broken one: serving an operation not marked for agents,
 * one that doesn't run on the door, or one that reads a secret; or refusing one whose secret-input
 * list is present but empty.
 */
import { describe, expect, it } from "vitest";

import { servedOnDoor } from "../agent-tools";

/** Marked for agents, on this machine's door and a site's, with no secret input. */
const MARKED = {
  chatExposed: true,
  doors: ["local", "site"] as const,
};

describe("which operations a door serves to agents", () => {
  it("serves an operation marked for agents on each door it runs on", () => {
    expect(servedOnDoor(MARKED, "local")).toBe(true);
    expect(servedOnDoor(MARKED, "site")).toBe(true);
    expect(servedOnDoor({ ...MARKED, secretInputs: [] }, "local")).toBe(true);
  });

  it("serves none not marked for agents, none on a door it doesn't run on, and none that reads a secret", () => {
    expect(servedOnDoor({ ...MARKED, chatExposed: false }, "local")).toBe(
      false
    );
    expect(servedOnDoor<string>(MARKED, "chat")).toBe(false);
    expect(
      servedOnDoor({ ...MARKED, secretInputs: [{ field: "key" }] }, "local")
    ).toBe(false);
  });
});
