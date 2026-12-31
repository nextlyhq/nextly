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
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reviewWorkflow } from "../../../domains/workflows/preset";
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

/** What `nextly <command>` ends with in `dir`: its exit status, and its output. */
async function generate(command = "generate:types"): Promise<{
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
      .parseAsync(["node", "nextly", command, "--cwd", dir]);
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

    it("goes on where the names give two types (the control)", async () => {
      exported.config = {
        collections: [named("post"), named("post-draft")],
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

describe.each(["generate:types", "build"])(
  "%s with two addresses that share one snake_case form",
  command => {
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
    const outsideHistory = () =>
      generatedFiles().filter(file => !file.startsWith("migrations/"));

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
      expect(generatedFiles()).toEqual([]);
    });

    it("refuses a new address sharing the form of one the history still records", async () => {
      exported.config = { collections: [named("blog-posts")] };
      recorded(["blog_posts"]);

      const ran = await generate(command);

      expect(ran.status, ran.output).toBe(1);
      expect(ran.output).toContain("SLUG_SAME_SNAKE_CASE");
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
