/**
 * The spend counters a run counts towards, and how each is spelt as stored:
 * the one spelling a budget's read and a run's write both use.
 */
import { describe, expect, it } from "vitest";

import { counterKeysOf, scopeKey } from "./spend";

describe("a run's spend counters", () => {
  it("are the site's, its person's and its task's, by owner and name", () => {
    expect(
      counterKeysOf({
        personId: "person-1",
        taskOwner: "@acme/seo",
        taskName: "meta",
      })
    ).toEqual(["site", "person:person-1", "task:@acme/seo/meta"]);
  });

  it("leave out a person for trusted server code, which runs for no one", () => {
    expect(
      counterKeysOf({
        personId: null,
        taskOwner: "@acme/seo",
        taskName: "meta",
      })
    ).toEqual(["site", "task:@acme/seo/meta"]);
  });

  it("are spelt as a budget reads them", () => {
    expect(scopeKey({ kind: "site" })).toBe("site");
    expect(scopeKey({ kind: "person", personId: "person-1" })).toBe(
      "person:person-1"
    );
    expect(scopeKey({ kind: "task", owner: "@acme/seo", name: "meta" })).toBe(
      "task:@acme/seo/meta"
    );
  });
});
