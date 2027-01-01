/**
 * `generate:types` given a configuration it cannot generate from: it writes
 * nothing and reports every problem, whether the problem is in one entity
 * (a slug with a space, a field named twice, a type nothing offers) or
 * between two whose names would give one generated type. `build`, which writes
 * the same types, refuses such a pair the same way.
 *
 * Run in-process through the program the `nextly` binary runs, with the
 * configuration's bundle stubbed, as the command-wide validation test does:
 * everything under test runs after it.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REFUSED_ADDRESS_NEXT_STEP } from "../../../domains/schema/migrate-create/addresses";
import { reviewWorkflow } from "../../../domains/workflows/preset";
import { definePlugin } from "../../../plugins/define-plugin";
import { clearConfigCache } from "../../utils/config-loader";

const exported = vi.hoisted(() => ({ config: {} as unknown }));

vi.mock("../../utils/config-bundler", () => ({
  bundleAndRequire: async () => ({
    mod: { default: exported.config },
    dependencies: [],
  }),
}));

vi.mock("../../../route-handler/auth-handler", () => ({
  setBootedConfig: () => undefined,
}));

const { createProgram } = await import("../../program");

/** Thrown in place of `process.exit`, so the command's end can be observed in-process. */
class Exited extends Error {
  constructor(readonly status: number | undefined) {
    super(`exited ${String(status)}`);
  }
}

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "nextly-types-invalid-")));
  clearConfigCache();
  vi.stubEnv("CI", "");
  vi.stubEnv("NO_COLOR", "1");
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", `file:${join(dir, "site.db")}`);
  writeFileSync(join(dir, "nextly.config.ts"), "export default {};\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearConfigCache();
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** What `nextly <command> <flags>` ends with in `dir`: its exit status, and its output. */
async function generate(
  command = "generate:types",
  flags: string[] = []
): Promise<{
  status: number | undefined;
  output: string;
}> {
  const written: string[] = [];
  clearConfigCache();
  const home = process.cwd();
  const keep = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stderr, "write").mockImplementation(keep);
  vi.spyOn(process.stdout, "write").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    written.push(`${parts.map(String).join(" ")}\n`);
  });
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    written.push(`${parts.map(String).join(" ")}\n`);
  });
  let firstExit: number | undefined;
  let exited = false;
  vi.spyOn(process, "exit").mockImplementation(code => {
    const status = typeof code === "number" ? code : undefined;
    if (!exited) {
      exited = true;
      firstExit = status;
    }
    throw new Exited(status);
  });
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  process.exitCode = undefined;
  let status: number | undefined;
  try {
    await createProgram()
      .exitOverride()
      .parseAsync(["node", "nextly", command, "--cwd", dir, ...flags]);
    status = typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    status = error.status;
  } finally {
    vi.restoreAllMocks();
    process.chdir(home);
  }
  return { status: exited ? firstExit : status, output: written.join("") };
}

/** Every file left in the project besides its configuration, at any depth. */
function writtenFiles(): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry =>
      join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .replaceAll("\\", "/")
    )
    .filter(file => file !== "nextly.config.ts");
}

describe("generate:types with an invalid configuration", () => {
  it("reports every problem of a slug with a space, a field named twice and an unknown type, and writes nothing", async () => {
    exported.config = {
      collections: [
        { slug: "Blog Posts", fields: [{ name: "title", type: "text" }] },
        {
          slug: "notes",
          fields: [
            { name: "body", type: "text" },
            { name: "body", type: "text" },
            { name: "score", type: "acme-rating" },
          ],
        },
      ],
    };

    const ran = await generate();

    expect(ran.status).toBe(1);
    expect(ran.output).toContain("CONFIG_INVALID");
    expect(ran.output).toMatch(/3 problems/);
    expect(ran.output).toContain("Blog Posts");
    expect(ran.output).toContain("acme-rating");
    // The identifier that slug would have made is never written.
    expect(ran.output).not.toContain("Blog postsSchema");
    expect(writtenFiles()).toEqual([]);
  });

  it("writes nothing where two plugins' field types import one name from two modules", async () => {
    /** A plugin whose field type `type` is typed as the `Rating` that `from` exports. */
    const ratingPlugin = (name: string, type: string, from: string) =>
      definePlugin({
        name,
        version: "1.0.0",
        nextly: "*",
        contributes: {
          fieldTypes: [
            {
              type,
              storage: "number",
              component: `${name}/admin#Rating`,
              codegen: {
                tsImports: [{ names: ["Rating"], from }],
                tsType: () => "Rating",
              },
            },
          ],
        },
      });
    exported.config = {
      plugins: [
        ratingPlugin("@acme/stars", "star-rating", "@acme/stars/types"),
        ratingPlugin("@acme/hearts", "heart-rating", "@acme/hearts/types"),
      ],
      collections: [
        {
          slug: "reviews",
          fields: [
            { name: "stars", type: "star-rating" },
            { name: "hearts", type: "heart-rating" },
          ],
        },
      ],
    };

    const ran = await generate();

    expect(ran.status, ran.output).toBe(1);
    expect(ran.output).toContain("@acme/stars/types");
    expect(ran.output).toContain("@acme/hearts/types");
    expect(writtenFiles()).toEqual([]);
  });
});

/** A collection named `slug` with one text field, and what `more` gives it. */
const named = (slug: string, more: Record<string, unknown> = {}) => ({
  slug,
  fields: [{ name: "title", type: "text" }],
  ...more,
});

/** The Builder's definition file, holding `collections`. */
function builderDefines(collections: unknown[]): void {
  writeFileSync(
    join(dir, "ui-schema.json"),
    JSON.stringify({ version: 1, collections, singles: [], components: [] })
  );
}

/** Files besides the configuration and the Builder's definitions, which the project came with. */
const generatedFiles = () =>
  writtenFiles().filter(file => file !== "ui-schema.json");

describe.each(["generate:types", "build"])(
  "%s with two names that give one generated type",
  command => {
    /** Each pair: what declares it, the two names, and the type both give. */
    const pairs: Array<{
      pair: string;
      declare: () => void;
      names: [string, string];
      type: string;
    }> = [
      {
        // Distinct slugs, distinct tables: a field group's type ends in `FieldGroup`.
        pair: "a collection and a field group",
        declare: () => {
          exported.config = {
            collections: [named("seo-field-group")],
            fieldGroups: [named("seo")],
          };
        },
        names: ["'seo-field-group'", "'seo'"],
        type: "SeoFieldGroup",
      },
      {
        // A collection with drafts also has a type for its drafts.
        pair: "a collection and another's drafts",
        declare: () => {
          exported.config = {
            collections: [named("post", { status: true }), named("post-draft")],
          };
        },
        names: ["'post'", "'post-draft'"],
        type: "PostDraft",
      },
      {
        // One with a workflow has a type for its stages and one for its steps.
        pair: "a collection and another's workflow",
        declare: () => {
          exported.config = {
            collections: [
              named("post", {
                status: true,
                versions: { drafts: true },
                workflow: reviewWorkflow(),
              }),
              named("post-workflow-stage"),
            ],
          };
        },
        names: ["'post'", "'post-workflow-stage'"],
        type: "PostWorkflowStage",
      },
      {
        // The types file has a type for what each collection is created with.
        pair: "a collection and another's create input",
        declare: () => {
          exported.config = {
            collections: [named("post"), named("post-create-input")],
          };
        },
        names: ["'post'", "'post-create-input'"],
        type: "PostCreateInput",
      },
      {
        // And one for what each collection and Single is updated with.
        pair: "a collection and a Single's update input",
        declare: () => {
          exported.config = {
            collections: [named("home-update-input")],
            singles: [named("home")],
          };
        },
        names: ["'home'", "'home-update-input'"],
        type: "HomeUpdateInput",
      },
      {
        pair: "a configuration collection and a Builder definition",
        declare: () => {
          exported.config = { fieldGroups: [named("seo")] };
          builderDefines([named("seo-field-group")]);
        },
        names: ["'seo-field-group'", "'seo'"],
        type: "SeoFieldGroup",
      },
    ];

    it.each(pairs)(
      "refuses $pair, naming both and the type, and writes nothing",
      async ({ declare, names, type }) => {
        declare();

        const ran = await generate(command);

        expect(ran.status, ran.output).toBe(1);
        expect(ran.output).toContain("CONFIG_INVALID");
        for (const name of names) expect(ran.output).toContain(name);
        expect(ran.output).toContain(`'${type}'`);
        // Neither is renamed: no file is written at all.
        expect(generatedFiles()).toEqual([]);
      }
    );

    it("says what a rename costs, and goes on once one of the two is renamed", async () => {
      exported.config = {
        collections: [named("post"), named("post-create-input")],
      };
      const refused = await generate(command);
      expect(refused.status, refused.output).toBe(1);
      // Which one, what it costs, and how: for the two by their kind and address.
      expect(refused.output).toContain(
        "Change the address of the one that holds no content, then run the command again: its new table starts empty, and the old one is dropped with its content."
      );
      expect(refused.output).toContain(
        "For collection 'post-create-input' or collection 'post', set another `slug` in its definition, or use `.rename()` on the plugin that brings it."
      );
      expect(refused.output).not.toContain("Schema Builder");
      exported.config = {
        collections: [named("post"), named("post-entry")],
      };

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(0);
    });

    it("says of one made in the Schema Builder that its address is fixed, and what to do there", async () => {
      exported.config = { fieldGroups: [named("seo")] };
      builderDefines([named("seo-field-group")]);

      const refused = await generate(command);

      expect(refused.status, refused.output).toBe(1);
      expect(refused.output).toContain(
        "For field group 'seo', set another `slug` in its definition"
      );
      expect(refused.output).toContain(
        "The Schema Builder fixes a saved address: delete collection 'seo-field-group' there and create it again under another one."
      );
    });

    it("goes on once a plugin's entity is renamed with `.rename()`", async () => {
      const notes = definePlugin({
        name: "@acme/notes",
        version: "1.0.0",
        nextly: "*",
        contributes: { collections: [named("post-create-input") as never] },
      });
      exported.config = { collections: [named("post")], plugins: [notes] };
      const refused = await generate(command);
      expect(refused.status, refused.output).toBe(1);
      expect(refused.output).toContain("collection 'post-create-input'");
      exported.config = {
        collections: [named("post")],
        plugins: [notes.rename!({ "post-create-input": "post-note" })],
      };

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(0);
    });

    it("goes on where the names give two types (the control)", async () => {
      exported.config = {
        collections: [named("post"), named("post-draft")],
      };

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(0);
      expect(generatedFiles().length).toBeGreaterThan(0);
    });

    it("goes on with a Single named as a type Nextly declares itself", async () => {
      // One entity, not two: `Config` is the file's own, so there is no pair to refuse.
      exported.config = {
        collections: [named("post")],
        singles: [named("config")],
      };

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(0);
      expect(generatedFiles().length).toBeGreaterThan(0);
    });
  }
);

/** A migration snapshot recording the collections `slugs`, as `migrate:create` records them. */
const snapshotOf = (slugs: string[]) => ({
  version: 1,
  migrationHash: "0".repeat(64),
  snapshot: { tables: [] },
  entities: {
    collections: Object.fromEntries(
      slugs.map(slug => [slug, { source: "code", settings: {} }])
    ),
    singles: {},
    fieldGroups: {},
  },
});

/**
 * A migration of the history, its snapshot recording the collections `slugs`. The SQL file is
 * what says it was written: a snapshot without one is not read.
 */
function recorded(slugs: string[]): void {
  mkdirSync(join(dir, "migrations/meta"), { recursive: true });
  writeFileSync(
    join(dir, "migrations/meta/20260101_000000_000_base.snapshot.json"),
    JSON.stringify(snapshotOf(slugs))
  );
  writeFileSync(
    join(dir, "migrations/20260101_000000_000_base.sql"),
    "-- UP\nSELECT 1;\n"
  );
  exported.config = {
    ...(exported.config as object),
    db: { migrationsDir: "./migrations" },
  };
}

/** The generated files, without the history's own. */
const outsideHistory = () =>
  generatedFiles().filter(file => !file.startsWith("migrations/"));

describe("two entities that give one type and both hold content", () => {
  const both = { collections: [named("post"), named("post-create-input")] };
  const typesFile = () =>
    readFileSync(join(dir, "types/generated/nextly-types.ts"), "utf-8");

  it("build names the build that keeps both, and that one leaves the types file as it is", async () => {
    exported.config = { collections: [named("post")] };
    const first = await generate("build");
    expect(first.status, first.output).toBe(0);
    const before = typesFile();
    exported.config = both;

    const refused = await generate("build");
    const kept = await generate("build", ["--no-types"]);

    expect(refused.status, refused.output).toBe(1);
    expect(refused.output).toContain("`nextly build --no-types`");
    expect(kept.status, kept.output).toBe(0);
    expect(typesFile()).toBe(before);
  });

  // `build` never writes the map, so only `generate:types` has something to say about it. What it
  // names is run in `component-map-despite-one-type-name.integration.test.ts`.
  it("generate:types says what still updates the plugin import map", async () => {
    exported.config = both;

    const types = await generate("generate:types");
    const build = await generate("build");

    expect(types.status, types.output).toBe(1);
    expect(types.output).toContain(
      "The plugin import map was not written either: the development server brings an existing one up to date when you open the admin."
    );
    expect(build.output).not.toContain("import map");
  });

  it("generate:types writes nothing under -o either, the import map included", async () => {
    exported.config = both;

    const refused = await generate("generate:types", ["-o", "out/types.ts"]);

    expect(refused.status, refused.output).toBe(1);
    expect(generatedFiles()).toEqual([]);
  });

  it("generate:types, which only writes types, does not name it", async () => {
    exported.config = both;

    const refused = await generate("generate:types");

    expect(refused.status, refused.output).toBe(1);
    expect(refused.output).not.toContain("--no-types");
  });
});

describe("build that writes the Zod schemas and no types", () => {
  const ZOD_ALONE = ["--no-types", "--zod"];

  it("goes on with two names that give one type, since it writes neither", async () => {
    exported.config = {
      collections: [named("seo-field-group")],
      fieldGroups: [named("seo")],
    };

    const ran = await generate("build", ZOD_ALONE);

    expect(ran.status, ran.output).toBe(0);
    const files = generatedFiles();
    expect(files.some(file => file.endsWith("seo-field-group.zod.ts"))).toBe(
      true
    );
    expect(files.some(file => file.endsWith("nextly-types.ts"))).toBe(false);
  });

  it("refuses a new address beside one the history records, without speaking of types", async () => {
    exported.config = {
      collections: [named("blog_posts"), named("blog-posts")],
    };
    recorded(["blog_posts"]);

    const ran = await generate("build", ZOD_ALONE);

    expect(ran.status, ran.output).toBe(1);
    expect(ran.output).toContain("SLUG_SAME_SNAKE_CASE");
    expect(ran.output).not.toContain("No types were written");
    expect(outsideHistory()).toEqual([]);
  });

  it("judges no address where no migration says which exist, and says so", async () => {
    // Made through development, neither can be told from a new one.
    exported.config = {
      collections: [named("blog_posts"), named("blog-posts")],
    };

    const ran = await generate("build", ZOD_ALONE);

    expect(ran.status, ran.output).toBe(0);
    expect(ran.output).toContain(
      "'blog_posts' and 'blog-posts' differ only by `-` and `_` and were not checked: no migration snapshot says which addresses already exist, so a new one can't be told from an existing one."
    );
    expect(
      generatedFiles().filter(file => /blog.posts\.zod\.ts$/.test(file))
    ).toHaveLength(2);
  });

  it("says nothing of addresses where no migration says which exist and no two are alike", async () => {
    exported.config = { collections: [named("blog-posts"), named("pages")] };

    const ran = await generate("build", ZOD_ALONE);

    expect(ran.status, ran.output).toBe(0);
    expect(ran.output).not.toContain("not checked");
  });
});

describe.each(["generate:types", "build"])(
  "%s with two addresses that share one snake_case form",
  command => {
    it("refuses a new pair by the address rule alone, as migrate:check does, and writes nothing", async () => {
      exported.config = {
        collections: [named("blog-posts"), named("blog_posts")],
      };

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(1);
      expect(ran.output).toContain("SLUG_SAME_SNAKE_CASE");
      expect(ran.output).toContain("'blog-posts'");
      expect(ran.output).toContain("'blog_posts'");
      expect(ran.output).not.toContain("BlogPosts'");
      // Both are in the configuration, so neither comes from a migration.
      expect(ran.output).not.toContain("the newest migration still records");
      expect(generatedFiles()).toEqual([]);
    });

    // Without a snapshot every address counts as new, so either may already hold content.
    it.each([
      {
        origin: "from the configuration",
        declare: () => {
          exported.config = {
            collections: [named("blog-posts"), named("blog_posts")],
          };
        },
        how: "For collection 'blog-posts' or collection 'blog_posts', set another `slug` in its definition",
      },
      {
        origin: "made in the Schema Builder",
        declare: () => {
          exported.config = {};
          builderDefines([named("blog-posts"), named("blog_posts")]);
        },
        how: "delete collection 'blog-posts' or collection 'blog_posts' there and create it again",
      },
    ])(
      "says that another address costs the content before it says how, for two $origin",
      async ({ declare, how }) => {
        declare();

        const refused = await generate(command);

        expect(refused.status, refused.output).toBe(1);
        expect(refused.output).toContain("SLUG_SAME_SNAKE_CASE");
        const cost = refused.output.indexOf(
          "An entity that gets another address loses its content: its new table starts empty, and the old one is dropped with its content."
        );
        expect(cost, refused.output).toBeGreaterThan(-1);
        // Before every step that removes one: the migrate commands' own, and how to do it.
        for (const step of [REFUSED_ADDRESS_NEXT_STEP, how]) {
          expect(refused.output.indexOf(step), step).toBeGreaterThan(cost);
        }
      }
    );

    it("refuses a new address sharing the form of one the history still records", async () => {
      exported.config = { collections: [named("blog-posts")] };
      recorded(["blog_posts"]);

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(1);
      expect(ran.output).toContain("SLUG_SAME_SNAKE_CASE");
      // The configuration holds no such address, so the run says where it comes from.
      expect(ran.output).toContain(
        "'blog_posts' is no longer in the configuration, but the newest migration still records it."
      );
      // The way on for an entity that already exists, in the migrate commands' own words.
      expect(ran.output).toContain(REFUSED_ADDRESS_NEXT_STEP);
      expect(ran.output).toContain(
        "For collection 'blog-posts', set another `slug` in its definition"
      );
      expect(outsideHistory()).toEqual([]);
    });

    it("goes on where the newest snapshot cannot be read, saying the addresses were not checked", async () => {
      exported.config = { collections: [named("blog-posts")] };
      recorded(["blog_posts"]);
      writeFileSync(
        join(dir, "migrations/meta/20260101_000000_000_base.snapshot.json"),
        JSON.stringify({ version: "a format of another release" })
      );

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(0);
      expect(ran.output).toMatch(/not checked: the newest migration snapshot/);
      expect(outsideHistory().length).toBeGreaterThan(0);
    });

    it("does not judge the address of an entity the history records (the control)", async () => {
      exported.config = { collections: [named("blog-posts")] };
      recorded(["blog-posts"]);

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(0);
      // Judged against the history and let through, not left unjudged.
      expect(ran.output).not.toContain("were not checked");
      expect(outsideHistory().length).toBeGreaterThan(0);
    });
  }
);
