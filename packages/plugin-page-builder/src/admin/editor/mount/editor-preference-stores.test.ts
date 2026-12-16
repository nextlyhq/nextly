// @vitest-environment jsdom
/**
 * Everything the editor keeps of an author's choices in the browser is kept
 * through the admin's preference store, never in the browser's storage
 * directly: the admin's store is what holds the site's off switch and forgets
 * the person on sign-out, so a store beside it would go on writing where the
 * site keeps nothing and keep the last author's choices after they left.
 *
 * The admin's store is stood in for by one held in memory that records the
 * keys it is opened under. Each case asserts both sides: the write reaches
 * that store, under the author's own key and the right lifetime, and nothing
 * reaches the browser's storage, which is where a store that bypassed the
 * admin's would write. The recent icons are held the same way in
 * `recent-icons-store.test.ts`.
 */
import { CHECKLIST_STORAGE_KEY } from "@nextlyhq/builder/shell";
import { beforeEach, describe, expect, it, vi } from "vitest";

const port = vi.hoisted(() => ({
  held: new Map<string, string>(),
  opened: [] as { key: string; lifetime: string }[],
}));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  devicePreferenceStore: (
    key: string,
    options: { lifetime?: "device" | "tab" } = {}
  ) => {
    port.opened.push({ key, lifetime: options.lifetime ?? "device" });
    return {
      read: () => port.held.get(key) ?? null,
      write: (value: string) => {
        port.held.set(key, value);
      },
      remove: () => {
        port.held.delete(key);
      },
    };
  },
}));

import {
  checklistStoreFor,
  designFoldsStoreFor,
  fontPreviewsStoreFor,
  insertCountsStoreFor,
  pagesFoldsStoreFor,
  repeatedTextHintStoreFor,
  shellPreferenceStore,
  twoRegionsStoreFor,
} from "./editor-preference-stores";
import { recentPagesStore } from "../top-bar/recent-pages";
import { templatePreviewStore } from "../templates/template-preview-memory";

/** Every key in the browser's storage, both kinds. */
function browserKeys(): string[] {
  return [
    ...Object.keys(window.localStorage),
    ...Object.keys(window.sessionStorage),
  ];
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  port.held.clear();
  port.opened.length = 0;
});

describe("the editor's kept choices", () => {
  it("keeps the recent pages through the admin's store, per author", () => {
    recentPagesStore("u1").write("[]");
    expect(port.held.get("nextly:page-builder:recent-pages:u1")).toBe("[]");
    expect(port.opened).toEqual([
      { key: "nextly:page-builder:recent-pages:u1", lifetime: "device" },
    ]);
    expect(browserKeys()).toEqual([]);
  });

  it("keeps the template previews for the tab, through the admin's store", () => {
    templatePreviewStore("u1").write("[]");
    expect(port.opened).toEqual([
      { key: "nextly:page-builder:template-preview:u1", lifetime: "tab" },
    ]);
    expect(port.held.get("nextly:page-builder:template-preview:u1")).toBe("[]");
    expect(browserKeys()).toEqual([]);
  });

  it("keeps the shell's panels through the admin's store, per author", () => {
    shellPreferenceStore("u1").write("{}");
    expect(port.held.get("nextly.builder.shell:u1")).toBe("{}");
    expect(browserKeys()).toEqual([]);
  });

  it("keeps the getting-started card's dismissal through the admin's store", () => {
    checklistStoreFor("u1")?.write("1");
    expect(port.held.get(`${CHECKLIST_STORAGE_KEY}:u1`)).toBe("1");
    expect(browserKeys()).toEqual([]);
  });

  it("keeps the author's choice to show font previews through the admin's store, per author", () => {
    fontPreviewsStoreFor("u1")?.write("shown");
    expect(port.held.get("nextly:page-builder:font-previews:u1")).toBe("shown");
    expect(port.opened).toContainEqual({
      key: "nextly:page-builder:font-previews:u1",
      lifetime: "device",
    });
    expect(browserKeys()).toEqual([]);
    // Nobody known, nothing kept: the author is asked on every visit.
    expect(fontPreviewsStoreFor(null)).toBeUndefined();
  });

  it("keeps that the author has seen the repeated-text hint on this device, per author", () => {
    repeatedTextHintStoreFor("u1")?.write("seen");
    expect(port.held.get("nextly:page-builder:repeated-text-hint:u1")).toBe(
      "seen"
    );
    expect(port.opened).toContainEqual({
      key: "nextly:page-builder:repeated-text-hint:u1",
      lifetime: "device",
    });
    expect(browserKeys()).toEqual([]);
    // Another author of this browser has not seen it.
    expect(repeatedTextHintStoreFor("u2")?.read()).toBeNull();
    // Nobody known, nothing kept: the hint is not shown.
    expect(repeatedTextHintStoreFor(null)).toBeUndefined();
  });

  it("keeps nothing for nobody where the store is per author", () => {
    recentPagesStore(null).write("[]");
    templatePreviewStore(null).write("[]");
    shellPreferenceStore(null).write("{}");
    // No author, no card: the editor turns it off rather than keep it for
    // nobody.
    expect(checklistStoreFor(null)).toBeUndefined();
    expect(port.held.size).toBe(0);
    expect(browserKeys()).toEqual([]);
  });
});

/**
 * The six choices the builder kept under `nx-pb-<name>:<id>`, a spelling
 * the admin's sign-out does not clear on a page that never opened the
 * editor, by the store that opens each.
 */
const MOVED = [
  ["design-folds", designFoldsStoreFor],
  ["font-previews", fontPreviewsStoreFor],
  ["pages-folds", pagesFoldsStoreFor],
  ["two-regions", twoRegionsStoreFor],
  ["insert-counts", insertCountsStoreFor],
  ["repeated-text-hint", repeatedTextHintStoreFor],
] as const;

describe("the builder's choices kept under the admin's prefix", () => {
  it.each(MOVED)(
    "keeps %s under nextly:page-builder:, which sign-out clears",
    (name, storeFor) => {
      storeFor("u1")?.write("kept");
      expect([...port.held.keys()]).toEqual([`nextly:page-builder:${name}:u1`]);
      expect(storeFor(null)).toBeUndefined();
    }
  );

  it.each(MOVED)(
    "reads %s saved under the old key, then moves it and removes the old key",
    (name, storeFor) => {
      port.held.set(`nx-pb-${name}:u1`, "chosen before");
      expect(storeFor("u1")?.read()).toBe("chosen before");
      expect([...port.held.entries()]).toEqual([
        [`nextly:page-builder:${name}:u1`, "chosen before"],
      ]);
      // Opened again, it reads the moved value and moves nothing more.
      expect(storeFor("u1")?.read()).toBe("chosen before");
      // Another author's old value is theirs, moved only for them.
      port.held.set(`nx-pb-${name}:u2`, "theirs");
      expect(storeFor("u1")?.read()).toBe("chosen before");
      expect(port.held.get(`nx-pb-${name}:u2`)).toBe("theirs");
    }
  );

  it("moves every old choice as the editor mounts, before the screen that reads it is drawn", () => {
    for (const [name] of MOVED) port.held.set(`nx-pb-${name}:u1`, name);
    shellPreferenceStore("u1");
    expect(
      [...port.held.keys()].filter(key => key.startsWith("nx-pb-"))
    ).toEqual([]);
    for (const [name] of MOVED) {
      expect(port.held.get(`nextly:page-builder:${name}:u1`)).toBe(name);
    }
  });

  it.each(MOVED)(
    "keeps the %s value already under the new key over an old one",
    (name, storeFor) => {
      port.held.set(`nextly:page-builder:${name}:u1`, "newer");
      port.held.set(`nx-pb-${name}:u1`, "older");
      expect(storeFor("u1")?.read()).toBe("newer");
      expect(port.held.has(`nx-pb-${name}:u1`)).toBe(false);
    }
  );
});
