/**
 * `nextly build --dry-run` plans the files a real build writes, the Zod
 * schemas, their index and the types file, and writes none of them. Where the
 * real build would fail, the dry run names the failure and still exits 0.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { getCoreVersion } from "../../../plugins/core-version";
import { folderSnapshot } from "../../__tests__/helpers/folder-snapshot";
import type { CommandContext } from "../../program";
import type { LoadConfigResult } from "../../utils/config-loader";
import type { Logger } from "../../utils/logger";
import { runBuild } from "../build";
import {
  DEFAULT_DB_CONFIG,
  DEFAULT_TYPESCRIPT_CONFIG,
} from "../../../shared/types/config";

const loadConfig = vi.hoisted(() => vi.fn());
vi.mock("../../utils/config-loader", () => ({ loadConfig }));

/** Records every line the build prints, the ending error included. */
function captureLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const record = (message: string): void => {
    lines.push(message);
  };
  vi.spyOn(console, "error").mockImplementation((message: unknown) => {
    lines.push(String(message));
  });
  const logger: Logger = {
    debug: () => undefined,
    info: record,
    warn: record,
    error: record,
    success: record,
    newline: () => undefined,
    divider: () => undefined,
    header: record,
    item: record,
    keyValue: () => undefined,
    table: () => undefined,
    spinner: () => ({ stop: () => undefined }),
    setOptions: () => undefined,
    getOptions: () => ({}),
  };
  return { logger, lines };
}

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  loadConfig.mockReset();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

/**
 * A project folder whose config `loadConfig` answers with `collections`, and
 * `typescript` over the default `typescript` settings.
 */
function project(
  collections: unknown[],
  typescript: { zod?: boolean } = {}
): string {
  const dir = mkdtempSync(join(tmpdir(), "nextly-build-dry-run-"));
  dirs.push(dir);
  loadConfig.mockResolvedValue({
    config: {
      collections,
      singles: [],
      fieldGroups: [],
      plugins: [],
      typescript: {
        ...DEFAULT_TYPESCRIPT_CONFIG,
        outputFile: "./src/types/nextly-types.ts",
        ...typescript,
      },
      // What the config loader fills in when a project names no folder.
      db: { ...DEFAULT_DB_CONFIG, schemasDir: "./src/db/schemas" },
    },
    configPath: join(dir, "nextly.config.ts"),
    dependencies: [],
  } as unknown as LoadConfigResult);
  return dir;
}

const posts = { slug: "posts", fields: [{ name: "title", type: "text" }] };

/** The process exit, thrown so the test keeps running past it. */
function stubExit() {
  return vi.spyOn(process, "exit").mockImplementation(code => {
    throw NextlyError.internal({ logContext: { exitCode: code } });
  });
}

describe("nextly build and the coding tools' Nextly server", () => {
  it("says when the server is set to another version than core's, and nothing where it matches or none was set up", async () => {
    const dir = project([posts]);
    stubExit();
    const record = (version: string) =>
      writeFileSync(
        join(dir, ".nextly-agents.json"),
        JSON.stringify({
          version: 1,
          pinned: { ".mcp.json": version },
          files: { ".mcp.json": { mcpServers: ["nextly"] } },
        })
      );
    const build = async (): Promise<string[]> => {
      const { logger, lines } = captureLogger();
      const context: CommandContext = { logger, options: {}, cwd: dir };
      await runBuild(
        { cwd: dir, skipMigrationsCheck: true, dryRun: true },
        context
      );
      return lines.filter(line => line.includes("coding tools"));
    };

    expect(await build()).toEqual([]);
    record("0.0.0-older");
    expect(await build()).toEqual([
      `Your coding tools' Nextly server is set to 0.0.0-older, but this project has ${getCoreVersion()}. Run \`npx --no nextly agents setup --refresh\`.`,
    ]);
    record(getCoreVersion());
    expect(await build()).toEqual([]);
  });
});

describe("nextly build --dry-run", () => {
  it("names every file the build writes and writes none of them", async () => {
    const dir = project([posts]);
    const before = folderSnapshot(dir);
    const { logger, lines } = captureLogger();
    const exit = stubExit();
    const context: CommandContext = { logger, options: {}, cwd: dir };

    await runBuild(
      { cwd: dir, skipMigrationsCheck: true, dryRun: true, zod: true },
      context
    );

    expect(folderSnapshot(dir)).toEqual(before);
    expect(exit).not.toHaveBeenCalled();
    expect(lines).toContain("Would write src/types/nextly-types.ts");
    expect(lines.some(line => /^Would write .*zod.*posts/.test(line))).toBe(
      true
    );
    expect(lines.some(line => /^Would write .*zod.*index/.test(line))).toBe(
      true
    );
    expect(lines.at(-1)).toBe("Dry run: nothing was changed.");
    expect(lines.some(line => line.startsWith("Generated"))).toBe(false);
  });

  it("is the same build as a real one, which does write those files", async () => {
    const dir = project([posts]);
    const { logger } = captureLogger();
    stubExit();
    const context: CommandContext = { logger, options: {}, cwd: dir };

    await runBuild({ cwd: dir, skipMigrationsCheck: true, zod: true }, context);

    const written = Object.keys(folderSnapshot(dir));
    expect(written).toContain("src/types/nextly-types.ts");
    expect(written.some(path => /zod.*posts/.test(path))).toBe(true);
  });

  it("leaves out what --no-types and --no-zod leave out", async () => {
    const dir = project([posts]);
    const { logger, lines } = captureLogger();
    stubExit();
    const context: CommandContext = { logger, options: {}, cwd: dir };

    await runBuild(
      { cwd: dir, skipMigrationsCheck: true, dryRun: true, zod: false },
      context
    );

    expect(lines).toContain("Would write src/types/nextly-types.ts");
    expect(lines.some(line => /zod/.test(line))).toBe(false);

    // And the other way round: no types file, the Zod files still named.
    lines.length = 0;
    await runBuild(
      {
        cwd: dir,
        skipMigrationsCheck: true,
        dryRun: true,
        types: false,
        zod: true,
      },
      context
    );
    expect(lines.some(line => line.includes("nextly-types.ts"))).toBe(false);
    expect(lines.some(line => /^Would write .*zod.*posts/.test(line))).toBe(
      true
    );
  });

  // Zod schemas are opt-in, as in `generate:types`: a plain build writes none,
  // `typescript.zod: true` writes them, and `--no-zod` wins over the config.
  it("writes Zod schemas only where typescript.zod or --zod asks", async () => {
    const zodLines = (lines: string[]) =>
      lines.filter(line => /^Would write .*zod/.test(line));

    const plain = project([posts]);
    const first = captureLogger();
    stubExit();
    await runBuild(
      { cwd: plain, skipMigrationsCheck: true, dryRun: true },
      { logger: first.logger, options: {}, cwd: plain }
    );
    expect(first.lines).toContain("Would write src/types/nextly-types.ts");
    expect(zodLines(first.lines)).toEqual([]);

    const asked = project([posts], { zod: true });
    const second = captureLogger();
    await runBuild(
      { cwd: asked, skipMigrationsCheck: true, dryRun: true },
      { logger: second.logger, options: {}, cwd: asked }
    );
    expect(zodLines(second.lines)).toHaveLength(2);

    const third = captureLogger();
    await runBuild(
      { cwd: asked, skipMigrationsCheck: true, dryRun: true, zod: false },
      { logger: third.logger, options: {}, cwd: asked }
    );
    expect(zodLines(third.lines)).toEqual([]);
  });

  it("ends a project with no schema as every dry run ends", async () => {
    const dir = project([]);
    const { logger, lines } = captureLogger();
    const exit = stubExit();
    const context: CommandContext = { logger, options: {}, cwd: dir };

    await runBuild(
      { cwd: dir, skipMigrationsCheck: true, dryRun: true },
      context
    );

    expect(exit).not.toHaveBeenCalled();
    expect(lines.slice(-2)).toEqual([
      "Nothing would change.",
      "Dry run: nothing was changed.",
    ]);
  });

  it.each([
    {
      name: "a field type no plugin offers",
      collection: {
        slug: "posts",
        fields: [{ name: "body", type: "no-such-type" }],
      },
    },
    {
      name: "a workflow that did not come from defineWorkflow",
      collection: {
        ...posts,
        workflow: { kind: "something-else" },
      },
    },
  ])(
    "names the refusal of $name before planning, and exits 0",
    async ({ collection }) => {
      const dir = project([collection]);
      const before = folderSnapshot(dir);
      const { logger, lines } = captureLogger();
      const exit = stubExit();
      const context: CommandContext = { logger, options: {}, cwd: dir };

      await runBuild(
        { cwd: dir, skipMigrationsCheck: true, dryRun: true },
        context
      );

      expect(exit).not.toHaveBeenCalled();
      expect(
        lines.some(line => line.startsWith("A real run would refuse: "))
      ).toBe(true);
      expect(lines.at(-1)).toBe("Dry run: nothing was changed.");
      expect(folderSnapshot(dir)).toEqual(before);
    }
  );

  it("names the failure a real build would end with, and exits 0", async () => {
    // Two collections with one slug: the build's own validation refuses it.
    const dir = project([posts, posts]);
    const before = folderSnapshot(dir);
    const { logger, lines } = captureLogger();
    const exit = stubExit();
    const context: CommandContext = { logger, options: {}, cwd: dir };

    await runBuild(
      { cwd: dir, skipMigrationsCheck: true, dryRun: true },
      context
    );

    expect(exit).not.toHaveBeenCalled();
    expect(folderSnapshot(dir)).toEqual(before);
    expect(
      lines.some(line => line.startsWith("A real run would refuse: "))
    ).toBe(true);
    expect(lines.at(-1)).toBe("Dry run: nothing was changed.");
  });
});
