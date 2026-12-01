/**
 * The admin and the server agree on which plugins' person's-menu items move
 * to Help. The admin draws the first ones in the menu and the rest in Help and
 * the command palette (`splitPluginUserMenuItems`); the server names the rest
 * once at start-up in development (`reportUserMenuOverflow`). Each keeps its
 * own count, since the admin cannot import the server's module, so each list
 * below goes through both: a change to either count fails here instead of the
 * note naming items the admin still draws in the menu.
 *
 * The server module is loaded at run time, by a path the type checker doesn't
 * follow: its own imports use the server package's path aliases, which the
 * admin's compiler settings don't resolve.
 */
import { fileURLToPath } from "node:url";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { PluginMetadata } from "@admin/types/branding";

import {
  pluginUserMenuItems,
  splitPluginUserMenuItems,
} from "./header-visibility";

const SERVER_HEADER_ITEM = fileURLToPath(
  new URL("../../../../../nextly/src/plugins/header-item.ts", import.meta.url)
);

type ReportOverflow = (
  plugins: readonly unknown[],
  overrides: undefined,
  logger: { warn: (message: string) => void }
) => void;

let reportUserMenuOverflow: ReportOverflow;
beforeAll(async () => {
  const server = (await import(/* @vite-ignore */ SERVER_HEADER_ITEM)) as {
    reportUserMenuOverflow: ReportOverflow;
  };
  reportUserMenuOverflow = server.reportUserMenuOverflow;
}, 60_000);

afterEach(() => {
  vi.unstubAllEnvs();
});

/** `count` plugins that each place a link in the person's menu, in order. */
function placed(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    name: `@acme/p${index + 1}`,
    label: `Item ${index + 1}`,
  }));
}

/** What the server says it moved, by label, from its development note. */
function serverMoved(items: ReturnType<typeof placed>): string[] {
  vi.stubEnv("NODE_ENV", "development");
  const notes: string[] = [];
  reportUserMenuOverflow(
    items.map(({ name, label }) => ({
      name,
      version: "1.0.0",
      nextly: "*",
      contributes: {
        admin: {
          header: { place: "menu", item: { label, icon: "Puzzle", to: "/x" } },
        },
      },
    })),
    undefined,
    { warn: message => notes.push(message) }
  );
  return items
    .map(item => item.label)
    .filter(label => notes.some(note => note.includes(`"${label}"`)));
}

/** What the admin draws in Help, by label. */
function adminMoved(items: ReturnType<typeof placed>): string[] {
  const plugins = items.map(
    ({ name, label }) =>
      ({
        name,
        collections: [],
        header: {
          place: "menu",
          item: { id: `${name}.user-menu`, label, icon: "Puzzle", to: "/x" },
        },
      }) as PluginMetadata
  );
  return splitPluginUserMenuItems(pluginUserMenuItems(plugins)).help.map(
    item => item.label
  );
}

describe("which plugins' menu items move to Help", () => {
  it("is the same answer on the server and in the admin, for one to five items", () => {
    for (let count = 1; count <= 5; count += 1) {
      const items = placed(count);
      expect(serverMoved(items), `${count} items`).toEqual(adminMoved(items));
    }
    // POSITIVE CONTROL: some lists do move items, so agreement is not two
    // empty answers.
    expect(adminMoved(placed(5)).length).toBeGreaterThan(0);
  });
});
