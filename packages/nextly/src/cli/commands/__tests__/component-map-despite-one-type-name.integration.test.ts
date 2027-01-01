/**
 * A site with two names that give one generated type, whose plugin import map has fallen behind:
 * `generate:types` refuses and leaves the map as it is, and the development server, which starts
 * with such a pair, brings the map up to date when an admin page is drawn.
 *
 * The start, the development push and the map's writer are the real ones, on a SQLite file of the
 * test's own; only the configuration file is not read.
 */

// Set before Nextly starts (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadConfig = vi.hoisted(() => vi.fn());
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig,
}));

import { defineCollection, defineConfig, text } from "../../../config";
import { shutdownServices } from "../../../di/register";
import { checkAdminComponents } from "../../../domains/widgets/declaration/component-map-check";
import { shutdownNextly, startSettled } from "../../../init";
import { COMPONENT_IMPORT_MAP_FILENAME } from "../../../plugins/codegen/component-import-map";
import { writeComponentMapFiles } from "../../../plugins/codegen/write-component-map";
import { definePlugin } from "../../../plugins/define-plugin";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import { createContext } from "../../program";
import { runGenerateTypes } from "../generate-types";

const COMPONENT = "@acme/shop/admin#Reports";
const TYPES_FILE = "src/types/generated/nextly-types.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-map-one-type-"));
  mkdirSync(join(dir, "src/app"), { recursive: true });
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", `file:${join(dir, "site.db")}`);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  vi.stubEnv("NODE_ENV", "development");
  _resetEnvCache();
  vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(async () => {
  // What a start goes on with after it answers, which would meet a closed database.
  await startSettled();
  await shutdownNextly();
  await shutdownServices();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

const collection = (slug: string) =>
  defineCollection({ slug, fields: [text({ name: "title" })] });

const map = () =>
  readFileSync(
    join(dir, "src/types/generated", COMPONENT_IMPORT_MAP_FILENAME),
    "utf-8"
  );

describe("the plugin import map of a site with two names that give one type", () => {
  it("is left alone by the refusal, and brought up to date by the development server", async () => {
    const config = sanitizeConfig(
      defineConfig({
        collections: [collection("post"), collection("post-create-input")],
        plugins: [
          definePlugin({
            name: "@acme/shop",
            version: "1.0.0",
            nextly: "*",
            contributes: {
              admin: { pages: [{ path: "reports", component: COMPONENT }] },
            },
          }),
        ],
        typescript: { outputFile: `./${TYPES_FILE}` },
      } as never)
    );
    loadConfig.mockResolvedValue({ config, dependencies: [] });
    // The map as it was before the plugin was added.
    await writeComponentMapFiles([], join(dir, TYPES_FILE), dir);
    const before = map();
    expect(before).not.toContain(COMPONENT);

    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`exit ${String(code)}`);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      runGenerateTypes(
        { cwd: dir, quiet: true },
        createContext({ quiet: true, cwd: dir })
      )
    ).rejects.toThrow("exit 1");
    exit.mockRestore();
    expect(map()).toBe(before);

    await checkAdminComponents({
      config: config as never,
      registeredComponentPaths: [],
    });

    expect(map()).toContain(`"${COMPONENT}"`);
  }, 120_000);
});
