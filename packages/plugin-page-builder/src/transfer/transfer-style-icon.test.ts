/**
 * A block style's icon travels in a transfer file: written with the style,
 * read back by the file's parse, and kept by the import that adds the style
 * here. An older file, whose styles carry no icon, imports as before.
 */
import {
  createBlockRegistry,
  type BlockNode,
  type NamedClass,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { planImport, type ImportSite } from "./import-plan";
import { rewriteClass, type ReferenceMaps } from "./import-rewrite";
import type { TransferFile } from "./transfer-contract";
import { readTransferFile } from "./transfer-file-schema";
import { registryMediaProps } from "./transfer-references";

const blocks = createBlockRegistry();

function site(classes: readonly NamedClass[] = []): ImportSite {
  const none = { bySlug: new Map(), taken: new Set<string>() };
  return {
    items: { component: none, pattern: none, layout: none },
    classes,
    tokens: [],
    tokenPrefix: "--site-",
    breakpoints: { viewport: [], container: [] },
    media: new Map(),
    isRegistered: () => true,
    mediaProps: type => registryMediaProps(blocks, type),
    mayAddBreakpoints: true,
  };
}

const withArrow: NamedClass = {
  id: "look-arrow",
  slug: "button-primary-with-arrow",
  label: "Primary with arrow",
  orderIndex: 3,
  blockType: "core/button",
  styles: { base: { base: { color: "white" } } } as NamedClass["styles"],
  icon: "lucide:arrow-right",
  iconPlace: "before",
};

const button: BlockNode = {
  id: "b1",
  type: "core/button",
  version: 1,
  props: { label: "Shop" },
  classes: [withArrow.id],
};

/** A component's file, as the export writes it, with these styles. */
function exported(classes: readonly NamedClass[]): unknown {
  const file: TransferFile = {
    format: "nextly-page-builder-transfer",
    formatVersion: 1,
    exportedAt: "2026-12-01T00:00:00.000Z",
    root: { kind: "component", id: "a" },
    components: [
      {
        id: "a",
        title: "Hero",
        slug: "hero",
        status: "published",
        content: { formatVersion: 1, kind: "component", nodes: [button] },
      },
    ],
    patterns: [],
    layouts: [],
    classes,
    tokens: [],
    breakpoints: [],
    media: [],
    blockTypes: ["core/button"],
  };
  // Through JSON, as the file is downloaded and uploaded.
  return JSON.parse(JSON.stringify(file)) as unknown;
}

const maps: ReferenceMaps = {
  components: new Map(),
  classes: new Map(),
  media: new Map(),
  tokens: { ids: new Map(), identities: [], from: "--site-", to: "--site-" },
  breakpoints: new Map(),
};

/** The styles an import of this file adds here, as it writes them. */
function imported(raw: unknown, here: readonly NamedClass[] = []) {
  const read = readTransferFile(raw);
  if (!("file" in read)) throw new Error(JSON.stringify(read.issues));
  const plan = planImport(read.file, site(here));
  return plan.classes.create.map((entry, at) =>
    rewriteClass(entry.from, entry.id, entry.slug, 10 + at, maps)
  );
}

describe("a block style's icon in a transfer file", () => {
  it("is kept, with its place, from a file as downloaded to the import's write", () => {
    expect(imported(exported([withArrow]))).toEqual([
      {
        id: withArrow.id,
        slug: withArrow.slug,
        orderIndex: 10,
        blockType: "core/button",
        styles: withArrow.styles,
        icon: "lucide:arrow-right",
        iconPlace: "before",
      },
    ]);
  });

  it("imports an older file, whose styles carry no icon, as before", () => {
    const { icon: _icon, iconPlace: _place, ...older } = withArrow;
    const [written] = imported(exported([older]));
    expect(written).not.toHaveProperty("icon");
    expect(written).not.toHaveProperty("iconPlace");
    expect(written?.styles).toEqual(older.styles);
  });

  it("leaves out an icon the site couldn't store, and keeps the style", () => {
    const [written] = imported(
      exported([{ ...withArrow, icon: "<svg onload=x>" } as NamedClass])
    );
    expect(written).not.toHaveProperty("icon");
    expect(written).not.toHaveProperty("iconPlace");
    expect(written?.blockType).toBe("core/button");
  });

  it("is not taken for a style here with the same values but another icon", () => {
    const { icon: _icon, iconPlace: _place, ...here } = withArrow;
    const read = readTransferFile(exported([withArrow]));
    if (!("file" in read)) throw new Error("unread");
    const plan = planImport(read.file, site([here]));
    expect(plan.preview.reused.filter(entry => entry.kind === "class")).toEqual(
      []
    );
  });

  it("is taken for the same style here, icon and all", () => {
    const read = readTransferFile(exported([withArrow]));
    if (!("file" in read)) throw new Error("unread");
    const plan = planImport(read.file, site([withArrow]));
    expect(plan.classes.map.get(withArrow.id)).toBe(withArrow.id);
    expect(plan.classes.create).toEqual([]);
  });
});
