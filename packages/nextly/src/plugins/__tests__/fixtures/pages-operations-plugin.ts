/**
 * A plugin that defines a `pages` collection and adds two operations beside
 * the commands Nextly makes for it, as a page builder adds its transfer: a
 * read (`pages export`) and a write (`pages import`). Both reach the data only
 * through the handle the door gives, checked as the person the run acts as.
 * Each operation's own code is a spy, so a test can see whether it ran.
 */
import { vi } from "vitest";
import { z } from "zod";

import { defineCollection, text } from "../../../config";
import type {
  OperationContext,
  OperationRunContext,
} from "../../../operations/definition";
import { definePlugin } from "../../define-plugin";
import type { PluginOperationDefinition } from "../../plugin-operations";

export const PAGES_PLUGIN = "@nextly-test/plugin-pages";

/** The plugin's collection, and this suite's own table for it. */
export const PAGES = "pages";

/** The Direct API the run was handed, or a failure naming the door. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("the door gave no site data");
  return context.site.nextly;
}

/** The plugin's two operations, each with spies on its own code. */
export function pagesOperations() {
  const exportPages: PluginOperationDefinition = {
    id: "pages.export",
    version: 1,
    command: [PAGES, "export"],
    aliases: [],
    summary: "Export pages",
    description:
      "Lists every page the person may read, by title. Changes nothing.",
    input: z.object({}),
    output: z.object({ titles: z.array(z.string()) }),
    level: "read",
    effects: {
      destroys: false,
      idempotent: true,
      outside: false,
      spendsAi: false,
    },
    doors: ["local", "site"],
    permission: { kind: "permission", name: `read-${PAGES}` },
    dryRun: false,
    long: false,
    examples: [{ summary: "Every page", input: {} }],
    exitCodes: [],
    stability: "experimental",
    run: vi.fn(async (context: OperationRunContext) => {
      const found = await nextlyOf(context).find({ collection: PAGES });
      return {
        titles: (found.items as { title?: unknown }[])
          .map(page => String(page.title))
          .sort(),
      };
    }),
  };

  const importPages: PluginOperationDefinition = {
    id: "pages.import",
    version: 1,
    command: [PAGES, "import"],
    aliases: [],
    summary: "Import pages",
    description:
      "Creates one page for each title given. Never changes a page that exists.",
    input: z.object({ titles: z.array(z.string()).min(1) }),
    output: z.object({ created: z.number() }),
    level: "draft",
    effects: {
      destroys: false,
      idempotent: false,
      outside: false,
      spendsAi: false,
    },
    doors: ["local", "site"],
    permission: { kind: "permission", name: `create-${PAGES}` },
    dryRun: true,
    long: false,
    examples: [{ summary: "Two pages", input: { titles: ["Home", "About"] } }],
    exitCodes: [],
    stability: "experimental",
    plan: vi.fn((_context: OperationContext, input: unknown) =>
      Promise.resolve({
        steps: (input as { titles: string[] }).titles.map(
          title => `Create the page "${title}"`
        ),
        triggers: [],
        target: {},
      })
    ),
    run: vi.fn(async (context: OperationRunContext, input: unknown) => {
      const { titles } = input as { titles: string[] };
      for (const title of titles) {
        await nextlyOf(context).create({ collection: PAGES, data: { title } });
      }
      return { created: titles.length };
    }),
  };

  return { exportPages, importPages };
}

/** The plugin, with `operations` as its contributed operations. */
export function pagesPlugin(
  operations: readonly PluginOperationDefinition[] = Object.values(
    pagesOperations()
  )
) {
  return definePlugin({
    name: PAGES_PLUGIN,
    version: "1.2.0",
    nextly: ">=0.0.0",
    contributes: {
      collections: [
        defineCollection({
          slug: PAGES,
          dbName: "plop_pages",
          fields: [text({ name: "title" })],
        }),
      ],
      operations: [...operations],
    },
  });
}
