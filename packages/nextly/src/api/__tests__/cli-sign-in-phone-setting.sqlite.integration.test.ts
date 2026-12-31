/**
 * The config's `agents: { phoneSignIn: false }` reaches the running site:
 * written with `defineConfig`, started with `getNextly` as an app starts,
 * it makes the command line's phone sign-in route refuse, and saying
 * nothing leaves phone sign-in on.
 *
 * The setting passes through the sanitizer, the service config the start
 * builds and the container the route reads; one of them leaving it behind
 * would let the config validate and phone sign-in stay on, so the whole
 * road is what each case starts. SQLite only: the setting is read from the
 * config, never from the database, so another dialect adds nothing.
 */
// Set before the start (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../config";
import { createAdapter } from "../../database/factory";
import { shutdownServices } from "../../di/register";
import { getNextly, startSettled } from "../../init";
import { createTestNextly } from "../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../route-handler/auth-handler";
import { _resetEnvCache } from "../../shared/lib/env";
import { sanitizeConfig } from "../../shared/types/config";
import { handleCliSignInRequest } from "../cli-sign-in-wiring";

describe("the config's phone sign-in setting on a started site (sqlite)", () => {
  let url: string;
  let dir: string;

  const adapterFor = (): Promise<DrizzleAdapter> =>
    createAdapter({ type: "sqlite", url } as Parameters<
      typeof createAdapter
    >[0]) as Promise<DrizzleAdapter>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-phone-sign-in-"));
    url = `file:${join(dir, "start.db")}`;
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
    // Migrated, as a deployment that ran `nextly migrate`.
    await createTestNextly({ adapter: (await adapterFor()) as never });
    await shutdownServices();
  }, 180_000);

  afterEach(async () => {
    await shutdownServices();
    resetDispatcherForTests();
    vi.unstubAllEnvs();
    _resetEnvCache();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Start the site from `config` and ask it to start a phone sign-in. */
  async function phoneStartOn(config: Parameters<typeof defineConfig>[0]) {
    const nextly = await getNextly({
      config: sanitizeConfig(defineConfig(config)) as never,
      adapter: await adapterFor(),
    });
    await startSettled();
    try {
      const response = await handleCliSignInRequest(
        new Request("https://site.example/admin/api/cli-sign-in/phone", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ machine: "server", system: "Linux" }),
        }),
        "startPhoneSignIn",
        {}
      );
      return {
        status: response.status,
        body: (await response.json()) as {
          userCode?: string;
          error?: { message?: string };
        },
      };
    } finally {
      await nextly.shutdown();
    }
  }

  it("refuses phone sign-in, and says so, when the config turns it off", async () => {
    const answer = await phoneStartOn({ agents: { phoneSignIn: false } });
    expect(answer.status).toBe(409);
    expect(answer.body.error?.message).toMatch(/phone sign-in is turned off/i);
  }, 180_000);

  it("starts a phone sign-in when the config says nothing about it", async () => {
    // The control: the same start without the setting, so the refusal above
    // is the setting's and not something every start does.
    const answer = await phoneStartOn({});
    expect(answer.status).toBe(201);
    expect(answer.body.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
  }, 180_000);
});
