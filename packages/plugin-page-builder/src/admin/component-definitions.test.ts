/**
 * The components a page's publish question draws the page with: those the
 * field on screen has read where they are all the page places, else the
 * site's, read for the question. A field open on other blocks has read none
 * of the ones a closed tab's blocks place.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { beforeEach, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  readPluginRoute: async ({ path }: { path: string }) => {
    read.paths.push(path);
    return {
      items: [
        { id: "card", document: CARD },
        { id: "empty", document: null },
      ],
      meta: { truncated: false },
    };
  },
}));

import { definitionsFor } from "./component-definitions";

const placing = (...ids: string[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: ids.map(componentId => ({
    id: `at-${componentId}`,
    type: COMPONENT_INSTANCE_TYPE,
    version: 1,
    props: { componentId },
  })),
});
const CARD: BlockDocument = { ...placing(), kind: "component" };
const HELD = new Map([["badge", CARD]]);
const EN = { maxNodes: 100, locale: "en" };

beforeEach(() => {
  read.paths = [];
});

it("takes what the field on screen read where it holds every component placed", async () => {
  expect(await definitionsFor([placing("badge"), placing()], HELD, EN)).toBe(
    HELD
  );
  expect(read.paths).toEqual([]);
});

it("reads the site's, in the page's language, where another field places one it lacks", async () => {
  const definitions = await definitionsFor(
    [placing("badge"), placing("card")],
    HELD,
    EN
  );
  expect(read.paths).toEqual(["/library/components?locale=en"]);
  expect([...(definitions as Map<string, unknown>).keys()]).toEqual(["card"]);
});

it("reads them for a document too long to have been read whole", async () => {
  await definitionsFor([placing("badge", "badge")], HELD, {
    ...EN,
    maxNodes: 1,
  });
  expect(read.paths).toHaveLength(1);
});
