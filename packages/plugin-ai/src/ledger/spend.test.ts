/**
 * The spend counters a run counts towards, and how each is spelt as stored:
 * the one spelling a budget's read and a run's write both use.
 */
import { describe, expect, it } from "vitest";

import { counterKeysOf, scopeKey } from "./spend";

/** The task `@acme/seo/meta`'s counter: SHA-256 of ["@acme/seo","meta"]. */
const META =
  "task:050265495f9d03c2a0ffb955c4757fe89964bf8b1613668ce5c56fdee0d8d901";

describe("a run's spend counters", () => {
  it("are the site's, its person's and its task's, by owner and name", () => {
    expect(
      counterKeysOf({
        personId: "person-1",
        taskOwner: "@acme/seo",
        taskName: "meta",
      })
    ).toEqual(["site", "person:person-1", META]);
  });

  it("leave out a person for trusted server code, which runs for no one", () => {
    expect(
      counterKeysOf({
        personId: null,
        taskOwner: "@acme/seo",
        taskName: "meta",
      })
    ).toEqual(["site", META]);
  });

  it("keep tasks apart however a name is spelt: a \"/\" can't make one task's scope another's", () => {
    const first = scopeKey({ kind: "task", owner: "@a/b", name: "c" });
    const second = scopeKey({ kind: "task", owner: "@a", name: "b/c" });
    expect(first).toBe(
      "task:a143100ab35924a6ea752bedcc82489266fc7d9a280fbce950e9fcaacef179ce"
    );
    expect(second).toBe(
      "task:f66a58d38aceb07da26eaacf78fcce2d72b80acfda8ebf1e663d68ee9f8553ec"
    );
  });

  it("are spelt as a budget reads them", () => {
    expect(scopeKey({ kind: "site" })).toBe("site");
    expect(scopeKey({ kind: "person", personId: "person-1" })).toBe(
      "person:person-1"
    );
    expect(scopeKey({ kind: "task", owner: "@acme/seo", name: "meta" })).toBe(
      META
    );
  });
});
