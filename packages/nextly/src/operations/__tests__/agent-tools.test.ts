/**
 * Core's one rule for which operations a door serves to agents as tools (`nextly/agent-tools`):
 * an operation marked for agents, run on the door, and with no secret input. `nextly mcp`'s
 * server and `nextly agents setup` both read it; each one's own test holds that it asks this rule.
 *
 * What separates the rule from a plausible broken one: serving an operation not marked for agents,
 * one that doesn't run on the door, or one that reads a secret; or refusing one whose secret-input
 * list is present but empty.
 *
 * And the highest level a run of an operation can reach, which its tool's hints and the coding
 * tools' rules follow. What separates it: a raise rule left out, the last rule taken for the
 * highest, or a rule naming a lower level lowering the answer.
 */
import { describe, expect, it } from "vitest";

import { highestLevel, servedOnDoor } from "../agent-tools";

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

  it("serves one marked for coding tools alone on their doors, and never on the chat apps' one", () => {
    const alone = { ...MARKED, chatExposed: false, codingTools: true };
    expect(servedOnDoor(alone, "local")).toBe(true);
    expect(servedOnDoor(alone, "site")).toBe(true);
    // Not even where its doors name it, which the list's own check refuses.
    expect(
      servedOnDoor<string>({ ...alone, doors: ["local", "chat"] }, "chat")
    ).toBe(false);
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

describe("the highest level a run can reach", () => {
  it("is the declared level where no rule raises it", () => {
    expect(highestLevel({ level: "read" })).toBe("read");
    expect(highestLevel({ level: "change", raise: [] })).toBe("change");
  });

  it("is the highest any raise rule names, in whatever order they stand", () => {
    expect(
      highestLevel({
        level: "read",
        raise: [{ level: "change" }, { level: "draft" }],
      })
    ).toBe("change");
    expect(
      highestLevel({ level: "change", raise: [{ level: "critical" }] })
    ).toBe("critical");
  });

  it("is never lowered by a rule naming a lower level", () => {
    expect(highestLevel({ level: "change", raise: [{ level: "read" }] })).toBe(
      "change"
    );
  });
});
