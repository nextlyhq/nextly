/**
 * Detaching a placed component brings its design whole: the blocks it leaves
 * are the ones the stored instance drew, overrides included, so a role that
 * builds and writes words may detach one without the permissions its design
 * would ask of a block authored from nothing.
 */
import {
  applyOps,
  COMPONENT_INSTANCE_TYPE,
  createBlockRegistry,
  planDetach,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import type { PluginFieldWrite } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { roleRightIssues } from "./role-rights-judgement";
import { roleRightSlug } from "./role-rights";

const registry = createBlockRegistry();
registry.register(coreBlocks);

/** A card: a box with typed padding, its words exposed as `words`. */
const card: BlockDocument = {
  formatVersion: 1,
  kind: "component",
  nodes: [
    {
      id: "root",
      type: "core/box",
      version: 1,
      props: {},
      styles: { base: { base: { padding: "13px" } } },
      slots: {
        children: [
          {
            id: "words",
            type: "core/text",
            version: 1,
            props: { text: "Default" },
          },
        ],
      },
    } as BlockNode,
  ],
  exposed: [
    {
      id: "words",
      label: "Words",
      nodeId: "words",
      propPath: "text",
      type: "text",
    },
  ],
} as unknown as BlockDocument;

const placed: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "i1",
      type: COMPONENT_INSTANCE_TYPE,
      version: 1,
      props: { componentId: "card", overrides: { words: "Mine" } },
    },
  ],
};

/** A write by a role holding `held`, whose component store holds the card. */
function writeBy(held: readonly string[]): PluginFieldWrite {
  return {
    kind: "collection",
    slug: "pages",
    id: "p1",
    inTransaction: false,
    caller: {
      kind: "user",
      can: (action: string, resource: string) =>
        Promise.resolve(held.includes(`${action}-${resource}`)),
    },
    readStored: () => Promise.reject(new Error("not read")),
    readStoredOf: ({ ids }: { ids: readonly string[] }) =>
      Promise.resolve(
        new Map(
          ids
            .filter(id => id === "card")
            .map(id => [id, { kind: "value" as const, value: card }])
        )
      ),
  } as unknown as PluginFieldWrite;
}

function issuesFor(written: BlockDocument, held: readonly string[]) {
  return roleRightIssues(
    written,
    { path: "content", write: writeBy(held) } as never,
    "Content",
    () => Promise.resolve({ readable: true, forms: [placed] }),
    {
      definitions: registry,
      library: { components: { collection: "components", field: "content" } },
      detach: {
        nesting: registry.nestingSource(),
        blocks: registry.blockSource(),
      },
    }
  );
}

describe("detaching a placed component", () => {
  const detached = (() => {
    const plan = planDetach(
      placed,
      "i1",
      new Map([["card", card]]),
      registry.nestingSource()
    );
    if (plan.pageOps === undefined) throw new Error(String(plan.problem));
    return applyOps(placed, plan.pageOps).document;
  })();

  it("asks only to build, of a role that builds and writes words", async () => {
    // The detach keeps the instance's own words.
    expect(JSON.stringify(detached)).toContain("Mine");
    expect(
      await issuesFor(detached, [
        roleRightSlug("structure"),
        roleRightSlug("content"),
      ])
    ).toEqual([]);
  });

  it("still asks for layout where the detached blocks are then restyled", async () => {
    const restyled = JSON.parse(
      JSON.stringify(detached).replace('"13px"', '"14px"')
    ) as BlockDocument;
    const issues = await issuesFor(restyled, [
      roleRightSlug("structure"),
      roleRightSlug("content"),
    ]);
    expect(issues).toHaveLength(1);
  });
});
