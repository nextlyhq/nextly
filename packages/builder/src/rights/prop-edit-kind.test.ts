/**
 * The kinds of change writing a block's declared props are, as the server's
 * classifier reads them: a block's own inspector is held by these, so it is
 * never held for a kind none of its props is.
 */
import { clearBlocks, registerBlocks } from "@nextlyhq/blocks-engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { declaredPropKinds } from "./prop-edit-kind";

beforeEach(() => {
  registerBlocks(
    [
      {
        name: "acme/words",
        version: 1,
        description: "Words only.",
        example: { props: {} },
        props: { title: { type: "text", role: "content" } },
        render: () => null,
      },
      {
        name: "acme/sized",
        version: 1,
        description: "A size only.",
        example: { props: {} },
        props: { width: { type: "number", group: "style", section: "size" } },
        render: () => null,
      },
      {
        name: "acme/both",
        version: 1,
        description: "Words and a size.",
        example: { props: {} },
        props: {
          title: { type: "text", role: "content" },
          width: { type: "number", group: "style", section: "size" },
        },
        render: () => null,
      },
    ] as never,
    { source: "prop-edit-kind-test" }
  );
});

afterEach(clearBlocks);

describe("what writing a block's declared props is", () => {
  it("is words for a block declaring only words", () => {
    expect([...declaredPropKinds("acme/words")]).toEqual(["content"]);
  });

  it("is layout for a block declaring only a Style-tab size", () => {
    expect([...declaredPropKinds("acme/sized")]).toEqual(["layout"]);
  });

  it("is both for a block declaring both", () => {
    expect(new Set(declaredPropKinds("acme/both"))).toEqual(
      new Set(["content", "layout"])
    );
  });

  it("is nothing for a block not registered", () => {
    expect(declaredPropKinds("acme/missing").size).toBe(0);
  });
});
