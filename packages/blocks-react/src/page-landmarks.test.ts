/**
 * Whether a page draws a `main` of its own, asked before the route draws a
 * second one: found in the composed tree, and, where there is none, in the
 * stored nodes and every component definition they place.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type DefinitionsById,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { holdsOwnMain } from "./page-landmarks";

const doc = (nodes: unknown[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: nodes as BlockDocument["nodes"],
});

describe("a page's own main", () => {
  it("is found inside a component the page places, with no composed tree", () => {
    const page = doc([
      {
        id: "i",
        type: COMPONENT_INSTANCE_TYPE,
        version: 1,
        props: { componentId: "c" },
      },
    ]);
    const definitions = new Map([
      [
        "c",
        {
          formatVersion: DOCUMENT_FORMAT_VERSION,
          kind: "component",
          nodes: [
            {
              id: "m",
              type: "core/section",
              version: 1,
              props: { as: "main" },
            },
          ],
        },
      ],
    ]) as unknown as DefinitionsById;
    expect(holdsOwnMain(page, null, definitions)).toBe(true);
    expect(holdsOwnMain(page, null, new Map() as DefinitionsById)).toBe(false);
  });

  it("is not found inside a collection loop, which draws it once per entry or not at all", () => {
    const page = doc([
      {
        id: "loop",
        type: "core/collection-loop",
        version: 1,
        props: { collection: "posts" },
        slots: {
          children: [
            {
              id: "m",
              type: "core/section",
              version: 1,
              props: { as: "main" },
            },
          ],
        },
      },
    ]);
    expect(holdsOwnMain(page, null)).toBe(false);
  });

  it("is not found in a definition the page never places", () => {
    const page = doc([
      { id: "h", type: "core/heading", version: 1, props: { text: "Hi" } },
    ]);
    const definitions = new Map([
      [
        "unplaced",
        {
          formatVersion: DOCUMENT_FORMAT_VERSION,
          kind: "component",
          nodes: [
            {
              id: "m",
              type: "core/section",
              version: 1,
              props: { as: "main" },
            },
          ],
        },
      ],
    ]) as unknown as DefinitionsById;
    expect(holdsOwnMain(page, null, definitions)).toBe(false);
  });

  it("is found in the page's own nodes", () => {
    const page = doc([
      { id: "m", type: "core/section", version: 1, props: { as: "main" } },
    ]);
    expect(holdsOwnMain(page, null)).toBe(true);
  });
});
