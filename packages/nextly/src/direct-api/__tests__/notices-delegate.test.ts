/**
 * The exported `nextly` object reaches each notices call through its own
 * hand-listed `notices` delegate, so a call added to the namespace is missing
 * from `import { nextly } from "nextly"` until it is delegated too. This holds
 * the delegate to every call the namespace makes.
 */
import { describe, expect, it } from "vitest";

import { createNoticesNamespace } from "../namespaces/notices";
import { nextly } from "../nextly";

describe("the exported nextly.notices delegate", () => {
  it("offers every call the notices namespace has, nested ones included", () => {
    /** Every call's path, `settings.get` for one in a group. */
    const callsOf = (value: object, prefix = ""): string[] =>
      Object.entries(value).flatMap(([name, entry]) =>
        typeof entry === "function"
          ? [`${prefix}${name}`]
          : typeof entry === "object" && entry !== null
            ? callsOf(entry, `${prefix}${name}.`)
            : []
      );
    const calls = callsOf(createNoticesNamespace());
    // The namespace was read, groups included: an empty list would pass as a
    // clean one.
    expect(calls).toContain("markRead");
    expect(calls).toContain("settings.update");
    expect(callsOf(nextly.notices).sort()).toEqual([...calls].sort());
  });
});
