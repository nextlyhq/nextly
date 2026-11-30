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
  it("offers every call the notices namespace has", () => {
    const calls = Object.keys(createNoticesNamespace());
    // The namespace was read: an empty list would pass as a clean one.
    expect(calls).toContain("markRead");
    expect(
      calls.filter(
        name =>
          typeof (nextly.notices as unknown as Record<string, unknown>)[
            name
          ] !== "function"
      )
    ).toEqual([]);
  });
});
