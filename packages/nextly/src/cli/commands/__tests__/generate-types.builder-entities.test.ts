/**
 * What `generate:types` and `build` write for a site whose schema is made, in
 * part or whole, in the Schema Builder, and how each honours
 * `typescript.declare`.
 *
 * The Builder keeps its collections, Singles and field groups in
 * `db.uiSchemaFile`, beside the code-first ones in the config. The running site
 * serves both, so the generated `Config` names both: a Direct API call naming a
 * Builder slug compiles, and a slug neither declares does not. A code-first
 * entity shadows a Builder one of its kind and slug, as `migrate:create` reads
 * them. Driven through the commands themselves, with only the config loader
 * replaced, so the definition file is read from the project as a run reads it.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { compile } from "../../../../../../scripts/tsc-cli.mjs";

import {
  DEFAULT_DB_CONFIG,
  DEFAULT_TYPESCRIPT_CONFIG,
} from "../../../shared/types/config";

const loadConfig = vi.hoisted(() => vi.fn());
vi.mock("../../utils/config-loader", () => ({ loadConfig }));

const { runGenerateTypes, writeConfiguredTypes } = await import(
  "../generate-types"
);
const { runBuild } = await import("../build");
const { createContext } = await import("../../program");

/** The real slug types, which the compile check reads through a stand-in `nextly`. */
const SHARED_TYPES = resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../direct-api/types/shared"
);

const TYPES_FILE = "src/types/nextly-types.ts";
const DECLARATION = 'declare module "nextly"';

const dirs: string[] = [];

afterEach(async () => {
  loadConfig.mockReset();
  vi.restoreAllMocks();
  await Promise.all(
    dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

/**
 * A site with one code-first collection, `posts`, and a definition file
 * declaring a Builder collection `open_positions`, a Builder Single `blog`,
 * and a Builder collection `posts` that the code-first one shadows. With
 * `builderOnly`, the config declares nothing and the Builder's entities are
 * the whole schema.
 */
async function site(
  typescript: { declare?: boolean } = {},
  { builderOnly = false }: { builderOnly?: boolean } = {}
): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "nextly-types-builder-"));
  dirs.push(cwd);
  await mkdir(join(cwd, "src/app"), { recursive: true });
  await writeFile(
    join(cwd, "ui-schema.json"),
    JSON.stringify({
      version: 1,
      collections: [
        {
          slug: "open_positions",
          fields: [
            { name: "role", type: "text" },
            { name: "posted_on", type: "date" },
            // A many-to-many as the Builder stores it: its target and how it
            // relates in `options`, with no `relationTo` or `hasMany`.
            {
              name: "related_roles",
              type: "relationship",
              options: { target: "open_positions", relationType: "manyToMany" },
            },
            // An upload as the Builder stores it: no target, since it always
            // points at media.
            { name: "cover", type: "upload" },
            // A bound as the Builder stores it, under `validation`.
            { name: "summary", type: "text", validation: { minLength: 3 } },
            // A group with no name, which only lays its field out: `location`
            // is stored on the entry itself.
            { type: "group", fields: [{ name: "location", type: "text" }] },
          ],
        },
        {
          slug: "posts",
          fields: [{ name: "builder_only_body", type: "text" }],
        },
      ],
      singles: [{ slug: "blog", fields: [{ name: "heading", type: "text" }] }],
      components: [],
    })
  );
  loadConfig.mockResolvedValue({
    configPath: join(cwd, "nextly.config.ts"),
    projectRoot: cwd,
    dependencies: [],
    config: {
      collections: builderOnly
        ? []
        : [{ slug: "posts", fields: [{ name: "title", type: "text" }] }],
      singles: [],
      fieldGroups: [],
      users: { fields: [] },
      plugins: [],
      typescript: {
        ...DEFAULT_TYPESCRIPT_CONFIG,
        outputFile: TYPES_FILE,
        ...typescript,
      },
      db: { ...DEFAULT_DB_CONFIG },
    },
  });
  return cwd;
}

/** Runs `generate:types` in `cwd`, answering what it warned. */
async function generate(
  cwd: string,
  options: { declare?: boolean; zod?: boolean } = {}
): Promise<string[]> {
  const context = createContext({ cwd });
  for (const quiet of [
    "info",
    "success",
    "header",
    "keyValue",
    "newline",
    "divider",
    "item",
  ] as const) {
    vi.spyOn(context.logger, quiet).mockImplementation(() => {});
  }
  const warn = vi.spyOn(context.logger, "warn").mockImplementation(() => {});
  await runGenerateTypes({ cwd, ...options }, context);
  return warn.mock.calls.map(call => String(call[0]));
}

/** Runs `build` in `cwd`, skipping only the migration check, which needs a database. */
async function build(
  cwd: string,
  options: { declare?: boolean } = {}
): Promise<string[]> {
  const context = createContext({ cwd });
  for (const quiet of [
    "info",
    "success",
    "header",
    "keyValue",
    "newline",
    "divider",
    "item",
  ] as const) {
    vi.spyOn(context.logger, quiet).mockImplementation(() => {});
  }
  const warn = vi.spyOn(context.logger, "warn").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  await runBuild({ cwd, skipMigrationsCheck: true, ...options }, context);
  return warn.mock.calls.map(call => String(call[0]));
}

const typesOf = (cwd: string) => readFile(join(cwd, TYPES_FILE), "utf8");

/** The generated Zod schema file whose name starts with `prefix`. */
async function zodOf(cwd: string, prefix: string): Promise<string> {
  const dir = join(cwd, "src/db/schemas/collections/zod");
  const name = (await readdir(dir)).find(file => file.startsWith(prefix));
  if (name === undefined) throw new Error(`no Zod schema starting ${prefix}`);
  return readFile(join(dir, name), "utf8");
}

/**
 * Compiles `source` against the generated types, with `nextly` resolving to a
 * module that re-exports the real `GeneratedTypes` and slug types, so the
 * generated `declare module "nextly"` block augments what `nextly` ships.
 * Answers the diagnostics, each as `line: message`.
 */
async function compileAgainstTypes(
  cwd: string,
  source: string
): Promise<string[]> {
  await writeFile(
    join(cwd, "nextly-stand-in.ts"),
    `export type { GeneratedTypes, CollectionSlug, SingleSlug } from ${JSON.stringify(SHARED_TYPES)};\n`
  );
  await writeFile(join(cwd, "src/uses.ts"), source);
  await writeFile(
    join(cwd, "tsconfig.uses.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        skipLibCheck: true,
        types: [],
        module: "esnext",
        moduleResolution: "bundler",
        paths: { nextly: ["./nextly-stand-in.ts"] },
      },
      files: ["src/uses.ts", TYPES_FILE],
    })
  );
  return compile(["-p", "tsconfig.uses.json"], cwd)
    .filter(diagnostic => diagnostic.file?.endsWith("src/uses.ts"))
    .map(diagnostic => `${diagnostic.line}: ${diagnostic.message}`);
}

describe("generate:types with Schema Builder entities", () => {
  it("names the Builder's collections and Singles in Config beside the code-first ones", async () => {
    const cwd = await site();

    await generate(cwd);
    const types = await typesOf(cwd);

    expect(types).toMatch(/"open_positions":/);
    expect(types).toMatch(/"blog":/);
    expect(types).toMatch(/"posts":/);
    // A Builder date field is a timestamp on reads, as a code-first one is.
    expect(types).toMatch(/posted_on/);
  });

  it("types a Builder many-to-many as the list it is read as", async () => {
    const cwd = await site();

    await generate(cwd);
    const types = await typesOf(cwd);

    // The id or the populated row, many of them: not a single string.
    expect(types).toMatch(/related_roles\??: \(string \| [A-Za-z]+\)\[\]/);
  });

  it("types a Builder upload, which names no target, as a media reference", async () => {
    const cwd = await site();

    await generate(cwd);
    const types = await typesOf(cwd);

    expect(types).toMatch(/cover\??: string \| MediaFile\b/);
  });

  it("types the fields of a group with no name where the group sits", async () => {
    const cwd = await site();

    await generate(cwd, { zod: true });
    const types = await typesOf(cwd);
    const zod = await zodOf(cwd, "open");

    expect(types).toMatch(/\blocation\??: /);
    expect(zod).toMatch(/\blocation: z\./);
  });

  it("carries a Builder field's bounds under validation into its Zod schema", async () => {
    const cwd = await site();

    await generate(cwd, { zod: true });
    const zod = await zodOf(cwd, "open");

    expect(zod).toMatch(/summary: z\.string\(\)\.min\(3\)/);
  });

  it("names the Builder collection's events and permissions in EventName and PermissionSlug", async () => {
    const cwd = await site();

    await generate(cwd);
    const types = await typesOf(cwd);

    expect(types).toContain('"collection.open_positions.created"');
    expect(types).toContain('"read-open_positions"');
    expect(types).toContain('"collection.posts.created"');
  });

  it("lets the code-first collection shadow the Builder one of its slug, and says so", async () => {
    const cwd = await site();

    const warned = await generate(cwd);
    const types = await typesOf(cwd);

    expect(types).toMatch(/title/);
    expect(types).not.toMatch(/builder_only_body/);
    expect(warned.join("\n")).toMatch(
      /declares a collection 'posts' that a code-first collection of the same slug shadows/
    );
  });

  it("compiles a Builder slug and refuses one nothing declares", async () => {
    const cwd = await site();
    await generate(cwd);

    const diagnostics = await compileAgainstTypes(
      cwd,
      [
        'import type { CollectionSlug, SingleSlug } from "nextly";',
        'export const single: SingleSlug = "blog";',
        'export const collection: CollectionSlug = "open_positions";',
        'export const codeFirst: CollectionSlug = "posts";',
        'export const unknown: CollectionSlug = "nope";',
        "",
      ].join("\n")
    );

    // Only the fifth line, the slug nothing declares, is refused.
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatch(/^5: .*"nope".*not assignable/);
  });
});

describe("writeConfiguredTypes (db:sync --types)", () => {
  it("writes the file generate:types writes, Builder entities and the declaration included", async () => {
    const cwd = await site();
    const context = createContext({ cwd });
    vi.spyOn(context.logger, "warn").mockImplementation(() => {});

    const written = await writeConfiguredTypes(
      await loadConfig(),
      cwd,
      context.logger
    );
    const synced = await typesOf(cwd);
    await generate(cwd);

    expect(written).toBe(join(cwd, TYPES_FILE));
    expect(synced).toMatch(/"open_positions":/);
    expect(synced).toMatch(/"blog":/);
    expect(synced).toContain(DECLARATION);
    expect(await typesOf(cwd)).toBe(synced);
  });
});

describe("typescript.declare", () => {
  it("leaves the module declaration out of generate:types where it is false", async () => {
    const cwd = await site({ declare: false });

    await generate(cwd);

    expect(await typesOf(cwd)).not.toContain(DECLARATION);
  });

  it("gives way to --declare and --no-declare in generate:types", async () => {
    const off = await site({ declare: false });
    await generate(off, { declare: true });
    expect(await typesOf(off)).toContain(DECLARATION);

    const on = await site({ declare: true });
    await generate(on, { declare: false });
    expect(await typesOf(on)).not.toContain(DECLARATION);
  });

  it("writes the declaration by default", async () => {
    const cwd = await site();

    await generate(cwd);

    expect(await typesOf(cwd)).toContain(DECLARATION);
  });

  it("says in build where Zod schemas an earlier run wrote are, when it writes none", async () => {
    const cwd = await site();
    await mkdir(join(cwd, "src/db/schemas/collections/zod"), {
      recursive: true,
    });

    const warned = await build(cwd);

    expect(warned.join("\n")).toMatch(
      /src\/db\/schemas\/collections\/zod holds Zod schemas an earlier run wrote/
    );
  });

  it("builds the types of a site whose whole schema is made in the Builder", async () => {
    const cwd = await site({}, { builderOnly: true });

    await build(cwd);
    const built = await typesOf(cwd);

    expect(built).toMatch(/"open_positions":/);
    expect(built).toMatch(/"blog":/);
  });

  it("leaves the module declaration out of build where it is false, and --declare wins", async () => {
    const off = await site({ declare: false });
    await build(off);
    const built = await typesOf(off);
    expect(built).not.toContain(DECLARATION);
    // The build types the Builder's entities too, from the same records.
    expect(built).toMatch(/"open_positions":/);

    const asked = await site({ declare: false });
    await build(asked, { declare: true });
    expect(await typesOf(asked)).toContain(DECLARATION);
  });
});
