/**
 * What the editor offers in a blocks field that names the blocks it accepts:
 * exactly what its save accepts, so nothing offered is refused on save.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import type { SavedPattern } from "@nextlyhq/builder";
import { describe, expect, it } from "vitest";

import {
  admitsComponents,
  allowedPalette,
  patternsAdmitted,
} from "./field-allow";

const block = (name: string) => ({ name }) as unknown as AnyBlockDefinition;
const palette = [block("core/heading"), block("acme/pricing")];

const pattern = (id: string, types: string[]): SavedPattern => ({
  id,
  title: id,
  document: {
    formatVersion: 1,
    kind: "pattern",
    nodes: types.map((type, at) => ({
      id: `${id}-${String(at)}`,
      type,
      version: 1,
      props: {},
      ...(at === 0 && types.length > 1 ? {} : {}),
    })),
  } as unknown as BlockDocument,
});

describe("a field's allow-list in the editor", () => {
  it("offers every block, component and pattern where the field names none", () => {
    expect(allowedPalette(undefined, palette)).toBeUndefined();
    expect(admitsComponents(undefined)).toBe(true);
    const patterns = [pattern("p", ["acme/pricing"])];
    expect(patternsAdmitted(undefined, patterns)).toBe(patterns);
  });

  it("offers only the blocks core/* admits, and no placed component", () => {
    expect(
      allowedPalette(["core/*"], palette)?.map(definition => definition.name)
    ).toEqual(["core/heading"]);
    expect(admitsComponents(["core/*"])).toBe(false);
  });

  it("offers placed components where the field names their type", () => {
    expect(admitsComponents(["core/*", COMPONENT_INSTANCE_TYPE])).toBe(true);
  });

  it("offers a pattern only when the field accepts every block in it, nested ones included", () => {
    const nested: SavedPattern = {
      id: "nested",
      title: "nested",
      document: {
        formatVersion: 1,
        kind: "pattern",
        nodes: [
          {
            id: "n1",
            type: "core/section",
            version: 1,
            props: {},
            slots: {
              default: [
                { id: "n2", type: "acme/pricing", version: 1, props: {} },
              ],
            },
          },
        ],
      } as unknown as BlockDocument,
    };
    const kept = patternsAdmitted(
      ["core/*"],
      [
        pattern("ok", ["core/heading"]),
        nested,
        pattern("placing", [COMPONENT_INSTANCE_TYPE]),
      ]
    );
    expect(kept.map(row => row.id)).toEqual(["ok"]);
  });

  it("offers nothing where the field accepts nothing", () => {
    expect(allowedPalette([], palette)).toEqual([]);
    expect(admitsComponents([])).toBe(false);
  });
});
