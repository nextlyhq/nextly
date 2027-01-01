/**
 * `generate:types -o <path>`: the path is the types file's, the Zod schemas
 * go to a `zod` folder beside it, and the plugin import map goes where the
 * admin imports it from, beside the configured types file. The block manifest
 * is not written, which the run says. Every file the run writes or removes is
 * listed, and the list is what is on disk.
 *
 * Driven through `runGenerateTypes` itself, with only the config loader
 * replaced, so the paths the command resolves are part of what is tested.
 */
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PAGE_BUILDER_PLUGIN } from "../../../plugins/codegen/block-manifest";
import {
  COMPONENT_IMPORT_MAP_FILENAME,
  COMPONENT_PATHS_FILENAME,
} from "../../../plugins/codegen/component-import-map";
import { definePlugin } from "../../../plugins/define-plugin";
import {
  DEFAULT_DB_CONFIG,
  DEFAULT_TYPESCRIPT_CONFIG,
} from "../../../shared/types/config";

const loadConfig = vi.hoisted(() => vi.fn());
vi.mock("../../utils/config-loader", () => ({ loadConfig }));

const { runGenerateTypes } = await import("../generate-types");
const { runGenerateManifest } = await import("../generate-manifest");
const { createContext } = await import("../../program");

const dirs: string[] = [];

afterEach(async () => {
  loadConfig.mockReset();
  vi.restoreAllMocks();
  await Promise.all(
    dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

/** A page builder and a plugin that declares one block for it, so the app has a block manifest. */
const blockPlugins = [
  definePlugin({ name: PAGE_BUILDER_PLUGIN, version: "1.0.0", nextly: "*" }),
  definePlugin({
    name: "@acme/blocks",
    version: "1.0.0",
    nextly: "*",
    contributes: {
      declarations: {
        [PAGE_BUILDER_PLUGIN]: {
          blocks: [
            {
              name: "acme/hero",
              version: 1,
              description: "The hero block.",
              example: { props: {} },
              render: () => null,
            },
          ],
        },
      },
    },
  }),
];

/** An app under src/ with one collection, whose config keeps the default paths. */
async function app(plugins: unknown[] = []): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "nextly-types-output-"));
  dirs.push(cwd);
  await mkdir(join(cwd, "src/app"), { recursive: true });
  loadConfig.mockResolvedValue({
    configPath: "nextly.config.ts",
    config: {
      collections: [
        {
          slug: "posts",
          labels: { singular: "Post", plural: "Posts" },
          fields: [{ name: "title", type: "text", required: true }],
        },
      ],
      singles: [],
      fieldGroups: [],
      users: { fields: [] },
      plugins,
      typescript: { ...DEFAULT_TYPESCRIPT_CONFIG },
      db: {
        ...DEFAULT_DB_CONFIG,
        schemasDir: "./src/db/schemas/collections",
      },
    },
  });
  return cwd;
}

/** Every file under `cwd`, relative to it, with forward slashes. */
async function filesUnder(cwd: string): Promise<string[]> {
  const entries = await readdir(cwd, { recursive: true, withFileTypes: true });
  return entries
    .filter(entry => entry.isFile())
    .map(entry =>
      relative(cwd, join(entry.parentPath, entry.name)).replaceAll("\\", "/")
    )
    .sort();
}

/** Run `generate:types -o <output>` in `cwd`, and answer everything it said. */
async function generateTo(
  cwd: string,
  output = "out/types.ts"
): Promise<string> {
  const context = createContext({ quiet: true, cwd });
  const said: string[] = [];
  for (const level of [
    "info",
    "success",
    "warn",
    "item",
    "debug",
    "keyValue",
    "error",
  ] as const) {
    vi.spyOn(context.logger, level).mockImplementation(
      (...parts: unknown[]) => {
        said.push(parts.map(String).join(" "));
      }
    );
  }
  await runGenerateTypes(
    { cwd, quiet: true, zod: true, output: join(cwd, output) },
    context
  );
  return said.join("\n");
}

/** The .ts paths a run's output names, relative to `cwd`. */
function pathsNamed(said: string, cwd: string): string[] {
  const named = said.match(/[^\s'"`→()]+\.ts\b/g) ?? [];
  return [
    ...new Set(
      named.map(path =>
        (isAbsolute(path) ? relative(cwd, path) : path).replaceAll("\\", "/")
      )
    ),
  ].sort();
}

/** The path in the `generate:manifest` command a run names, as it is written there. */
const manifestPathNamed = (said: string) =>
  /`nextly generate:manifest -o ([^`]+)`/.exec(said)?.[1];

describe("generate:types with -o", () => {
  it("-o in a temporary folder: every file written is listed, and in that folder but for the import map", async () => {
    const cwd = await app();

    const said = await generateTo(cwd);

    const written = await filesUnder(cwd);
    expect(written).toContain("out/types.ts");
    expect(written.some(file => file.startsWith("out/zod/"))).toBe(true);
    // Outside the folder -o names, only the map's two files, which the admin imports from beside
    // the configured types file: no types file there, and no schemas folder.
    expect(written.filter(file => !file.startsWith("out/"))).toEqual([
      `src/types/generated/${COMPONENT_PATHS_FILENAME}`,
      `src/types/generated/${COMPONENT_IMPORT_MAP_FILENAME}`,
    ]);
    // Each is named, with where it went.
    for (const file of written) {
      expect(said, file).toContain(file);
    }
  });

  it("names the skipped manifest, and says of nothing else that it was not written", async () => {
    const cwd = await app();

    const said = await generateTo(cwd);

    expect(said.match(/[^\n]*not written/gi)).toEqual([
      "Block manifest not written",
    ]);
  });

  it("names the command that writes the manifest beside that types file", async () => {
    const cwd = await app(blockPlugins);

    const said = await generateTo(cwd);

    const named = manifestPathNamed(said);
    expect(named, said).toBe("out/types.ts");
    expect(existsSync(join(cwd, "out/blocks.manifest.json"))).toBe(false);
    await runGenerateManifest(
      { cwd, quiet: true, output: named },
      createContext({ quiet: true, cwd })
    );
    expect(existsSync(join(cwd, "out/blocks.manifest.json"))).toBe(true);
  });

  it("quotes a path with a space in that command", async () => {
    const cwd = await app(blockPlugins);

    const said = await generateTo(cwd, "my out/types.ts");

    expect(manifestPathNamed(said), said).toBe('"my out/types.ts"');
  });

  it("names the folder of earlier Zod schemas it did not update, where there is one", async () => {
    const cwd = await app();
    expect(await generateTo(cwd)).not.toContain("holds Zod schemas");
    const folder = "src/db/schemas/collections/zod";
    await mkdir(join(cwd, folder), { recursive: true });
    await writeFile(join(cwd, folder, "posts.zod.ts"), "// as it was\n");

    const said = await generateTo(cwd);

    expect(said).toContain(
      `${folder} holds Zod schemas an earlier run wrote, which this run did not update`
    );
    expect(await readFile(join(cwd, folder, "posts.zod.ts"), "utf-8")).toBe(
      "// as it was\n"
    );
  });

  it("the list matches the files on disk", async () => {
    const cwd = await app();

    const said = await generateTo(cwd);

    // Every path the run names is a file it wrote, and every file it wrote
    // is named: the list and the disk agree both ways. The configuration it
    // loaded is named too, as read, not written.
    const named = pathsNamed(said, cwd).filter(
      path => path !== "nextly.config.ts"
    );
    expect(named.filter(path => !existsSync(join(cwd, path)))).toEqual([]);
    expect(named).toEqual(await filesUnder(cwd));
  });
});
