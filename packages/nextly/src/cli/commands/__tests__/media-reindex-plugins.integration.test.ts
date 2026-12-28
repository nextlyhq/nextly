/**
 * `nextly media reindex-usage` at exactly the code a site was deployed from is never told that it
 * differs, however much of the site's definitions come from plugins: fields one adds to a
 * collection, a Single and a field group of the app's, to every content type at once, and in its
 * `setup`. Asked of both ways a site's definitions are written: `nextly db:sync`, and migrations
 * run as a deployment runs them.
 *
 * The configuration is a real file and each command a process of its own, so what is compared is
 * what the loader folds the plugins' parts into, not a list a test made.
 *
 * What would separate a correct command from a plausible broken one: a comparison with the app's
 * configuration as written, or with the plugins' own collections folded in alone, names each added
 * field as one only the database has, and no such site could rebuild its record.
 *
 * @module cli/commands/__tests__/media-reindex-plugins.integration.test
 */
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

/** This package's root, whose dependencies the project's file resolves its own from. */
const PACKAGE = fileURLToPath(new URL("../../../../", import.meta.url));

/** The site, with `posts` holding `field` beside what every version of its code has. */
const configOf = (field: string) => `
import { defineCollection, defineConfig, defineFieldGroup, defineSingle, fieldGroup, text, upload } from ${JSON.stringify(join(PACKAGE, "src", "config.ts"))};
import { definePlugin } from ${JSON.stringify(join(PACKAGE, "src", "plugins", "plugin-context.ts"))};

const extending = definePlugin({
  name: "extending",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [defineCollection({ slug: "plugin_notes", fields: [text({ name: "title" })] })],
    extend: [
      { target: ["posts", "site"], fields: [upload({ name: "share_image", relationTo: "media" })] },
      { target: "hero", fields: [text({ name: "caption" })] },
    ],
  },
  setup: config => ({
    ...config,
    collections: (config.collections ?? []).map(each =>
      each.slug === "posts"
        ? { ...each, fields: [...each.fields, text({ name: "from_setup" })] }
        : each
    ),
  }),
});

export default defineConfig({
  plugins: [extending],
  collections: [
    defineCollection({
      slug: "posts",
      fields: [
        text({ name: "title", label: "Heading", maxLength: 80, required: true }),
        text({ name: ${JSON.stringify(field)} }),
        fieldGroup({ name: "hero", fieldGroup: "hero" }),
      ],
    }),
  ],
  singles: [defineSingle({ slug: "site", fields: [text({ name: "name" })] })],
  fieldGroups: [
    defineFieldGroup({ slug: "hero", fields: [upload({ name: "image", relationTo: "media" })] }),
  ],
});
`;

describeEachDialect("a site whose plugins add fields to others", dialect => {
  let project: string;
  let url: string;
  let drop: () => Promise<void>;

  beforeEach(async () => {
    const parent = join(PACKAGE, "node_modules", ".cache");
    mkdirSync(parent, { recursive: true });
    project = realpathSync(mkdtempSync(join(parent, "reindex-plugins-")));
    writeFileSync(join(project, "nextly.config.ts"), configOf("summary"));
    url = `file:${join(project, "site.db")}`;
    drop = async () => {};
    if (dialect !== "sqlite") {
      const scratch = await createScratchDatabase(dialect, "nextly_rxplugins");
      url = scratch.url;
      drop = scratch.drop;
    }
  });

  afterEach(async () => {
    try {
      await drop();
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  /** `nextly <args>` on the site, which must end with `status`; what it printed. */
  async function nextly(status: number, ...args: string[]): Promise<string> {
    const run = await runNextly(args, project, {
      DB_DIALECT: dialect,
      DATABASE_URL: url,
      NEXTLY_SECRET: "test-secret-must-be-at-least-32-characters-long!!",
      NEXTLY_ADMIN_PASSWORD: "A-Good-Enough-Pass-1",
      // The record of who the command line acts as, in a folder of the test's own.
      HOME: project,
      XDG_CONFIG_HOME: project,
      NODE_ENV: undefined,
      CI: undefined,
    });
    const printed = `${run.stdout}\n${run.stderr}`;
    expect(run.status, `nextly ${args.join(" ")}\n${printed}`).toBe(status);
    return printed;
  }

  it.each([
    ["`nextly db:sync`", [["db:sync"]]],
    [
      "its migrations, as a deployment runs them",
      [
        ["migrate:create", "--name", "init"],
        ["--mode", "production", "migrate"],
      ],
    ],
  ])(
    "rebuilds at its own code, its definitions written by %s, and not at other code",
    async (_how, commands) => {
      for (const command of commands) await nextly(0, ...command);
      await nextly(
        0,
        "users:create-admin",
        "--email",
        "ada@example.test",
        "--name",
        "Ada"
      );

      const rebuilt = await nextly(0, "media", "reindex-usage");
      expect(rebuilt).toContain("the record holds 0 use(s)");
      expect(rebuilt).not.toContain("Only in the database");

      // The control: the same site told apart from code with one other field.
      writeFileSync(join(project, "nextly.config.ts"), configOf("subtitle"));
      const refused = await nextly(1, "media", "reindex-usage");
      expect(refused).toContain("(CODE_DIFFERS_FROM_DATABASE)");
      expect(refused).toContain(
        "collection `posts`: only in the code: `subtitle`; only in the database: `summary`"
      );
      expect(refused).not.toContain("share_image");
      expect(refused).not.toContain("from_setup");
    },
    8 * NEXTLY_RUN_TIMEOUT
  );
});
