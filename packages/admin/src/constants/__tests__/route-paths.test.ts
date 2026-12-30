/**
 * `ROUTES` is the namespace of `route-paths`, so an address added there is one
 * of `ROUTES` and a name that isn't there is a type error where it is read.
 * What no type says is held here: that each export is an address of the admin
 * and nothing else, and that no address has two names.
 */
import { describe, expect, it } from "vitest";

import * as paths from "../route-paths";
import { ROUTES } from "../routes";

const declared = Object.entries<string>(paths);

describe("the admin's addresses", () => {
  it("are all read as ROUTES, by the names they are declared under", () => {
    expect(declared.length).toBeGreaterThan(0);
    expect(Object.entries(ROUTES)).toEqual(declared);
  });

  it.each(declared)("%s is an address under /admin", (name, path) => {
    expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
    // Segments of plain characters, or a parameter in brackets, which at the
    // end of an address may stand for all that follows.
    expect(path).toMatch(
      /^\/admin(\/([a-z0-9-]+|\[\w+\]))*(\/\[\.\.\.\w+\])?$/
    );
  });

  it("have one name each", () => {
    const named = declared.map(([, path]) => path);
    expect(named).toEqual([...new Set(named)]);
  });
});
