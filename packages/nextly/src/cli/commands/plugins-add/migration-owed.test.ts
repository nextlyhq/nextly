/**
 * What a command that added a plugin says is owed to the migrations before a build, over a
 * project's own folder.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import {
  BLANK_FILE_LINE,
  blankLineHeader,
} from "../../../domains/schema/migrate/history-line";
import { createLogger } from "../../utils/logger";

import { CREATE_MIGRATION_STEP, migrationStep } from "./migration-owed";

const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-migration-step-"));
  mkdirSync(join(dir, "migrations", "meta"), { recursive: true });
  vi.stubEnv("DB_DIALECT", "sqlite");
  loaded.config = defineConfig({
    collections: [
      defineCollection({ slug: "ms_posts", fields: [text({ name: "title" })] }),
    ],
    db: { migrationsDir: "./migrations" },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const step = () => migrationStep({ cwd: dir }, createLogger({ quiet: true }));

describe("migrationStep", () => {
  it("asks for a migration file where the configuration holds a change none records", async () => {
    expect(await step()).toBe(CREATE_MIGRATION_STEP);
  });

  it("names the hand-written migrations, and the command that accounts for them, where they keep a change from being told", async () => {
    writeFileSync(
      join(dir, "migrations", "20261130_101500_000_add_posts.sql"),
      [
        "-- Migration: 20261130_101500_000_add_posts",
        blankLineHeader({ parent: null, merges: [] }).trimEnd(),
        BLANK_FILE_LINE,
        "-- UP",
        `CREATE TABLE "dc_ms_posts" ("id" text PRIMARY KEY);`,
        "-- DOWN",
        "",
      ].join("\n")
    );

    const said = await step();

    expect(said).toContain("20261130_101500_000_add_posts.sql");
    expect(said).toContain("are not looked for");
    expect(said).toContain("run `nextly migrations snapshot`");
  });

  it("asks for nothing where the project's files cannot be read", async () => {
    loaded.config = undefined;
    expect(await step()).toBeUndefined();
  });
});
