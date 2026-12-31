/**
 * A look at what a blocks field stores, through core's own check of a change.
 *
 * What separates it from a plausible broken one: one that judges the value given for the look refuses
 * an empty page over a locked block; and one that outlives its check would let the next save through
 * unjudged.
 */
import {
  createBlockRegistry,
  type AnyBlockDefinition,
} from "@nextlyhq/blocks-engine";
import type { PluginFieldValidateArgs } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { blocksFieldType } from "./blocksField";
import { storedWhile } from "./stored-look";

const blocks = createBlockRegistry();
blocks.register(
  [
    {
      name: "acme/text",
      version: 1,
      description: "A text",
      example: { props: {} },
      render: () => null,
    } as AnyBlockDefinition,
  ],
  { source: "acme" }
);
const type = blocksFieldType(undefined, undefined, blocks);

const page = (nodes: unknown) => ({ formatVersion: 1, kind: "page", nodes });
const LOCKED = page([
  { id: "a", type: "acme/text", version: 1, props: {}, locked: true },
]);

/** What a save of an emptied page is judged as, with `stored` in its place. */
function save(stored: unknown) {
  const read = { kind: "value" as const, value: stored };
  const targets: unknown[] = [];
  const write = {
    kind: "collection",
    slug: "site_pages",
    id: "p1",
    inTransaction: false,
    caller: { kind: "system", can: () => Promise.resolve(true) },
    readStored: (target: unknown) => {
      targets.push(target);
      return Promise.resolve(read);
    },
    readStoredOf: () => Promise.resolve(new Map()),
  };
  const args = {
    field: { type: "blocks", name: "content", label: "Page Builder" },
    path: "content",
    mode: "update",
    data: {},
    write,
  } as unknown as PluginFieldValidateArgs;
  return { targets, ask: async () => type.validate?.(page([]), args) };
}

describe("a look at what a blocks field stores", () => {
  it("answers with the stored value, whatever it is, and judges nothing", async () => {
    for (const stored of [LOCKED, page("words"), null]) {
      const { ask, targets } = save(stored);
      let verdict: unknown;
      const found = await storedWhile(async () => {
        verdict = await ask();
      });
      expect(found).toEqual({ kind: "value", value: stored });
      expect(verdict).toBe(true);
      expect(targets).toEqual([
        { collection: "site_pages", id: "p1", field: "content", form: "draft" },
      ]);
    }
  });

  it("leaves every save beside it and after it judged", async () => {
    await storedWhile(save(LOCKED).ask);
    expect(await save(LOCKED).ask()).toMatchObject([
      { code: "layers-lock-changed" },
    ]);
  });

  it("has nothing where the type is never told of the field", async () => {
    expect(await storedWhile(() => Promise.resolve())).toBeUndefined();
  });
});
