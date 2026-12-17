import { describe, expect, it } from "vitest";

import type { Permission } from "@admin/types/ui/form";

import { withTurnedOn } from "./turns-on-with";

const perm = (
  id: string,
  action: string,
  resource: string,
  turnsOnWith?: string[]
): Permission => ({
  id,
  name: id,
  action,
  resource,
  ...(turnsOnWith ? { turnsOnWith } : {}),
});

const ALL = [
  perm("read", "read", "pages"),
  perm("update", "update", "pages"),
  perm("update-posts", "update", "posts"),
  perm("layout", "edit", "page-builder-layout", [
    "update-pages",
    "update-posts",
  ]),
  perm("code", "edit", "page-builder-code", ["update-pages"]),
];

describe("withTurnedOn", () => {
  it("turns on what turns on with a permission the change gives", () => {
    expect(withTurnedOn(ALL, ["read"], ["read", "update"]).sort()).toEqual(
      ["code", "layout", "read", "update"].sort()
    );
  });

  it("turns nothing on where the change gives nothing", () => {
    expect(withTurnedOn(ALL, ["read", "update"], ["read"])).toEqual(["read"]);
  });

  it("leaves off a switch the admin turned off while other changes are made", () => {
    // `layout` was turned off; giving `update-posts`, which also turns it on,
    // is a new reason; giving an unrelated permission is not.
    expect(
      withTurnedOn(ALL, ["read", "update"], ["read", "update", "code"]).sort()
    ).toEqual(["code", "read", "update"]);
  });

  it("turns on only what the given permission names", () => {
    expect(withTurnedOn(ALL, [], ["update-posts"]).sort()).toEqual([
      "layout",
      "update-posts",
    ]);
  });
});
