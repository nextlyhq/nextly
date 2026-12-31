/**
 * `nextly setup token` prints the token only when given `--reveal`, in text and in the `--json`
 * document alike: without it, a run that replaced the install's token or made a value for
 * `NEXTLY_SETUP_TOKEN` says what it made, where it was written and the flag that prints one, and
 * neither standard stream holds the token. The old name `nextly setup-token` runs the same
 * command, saying on standard error what it is called now.
 *
 * Run through the real program. Every token is made from `randomBytes`, held here to one known
 * value, so a run's two streams can be searched for the very token it made, whichever path made
 * it. The install's store is an in-memory `nextly_meta` row, with no administrator.
 *
 * What would separate a correct command from a plausible broken one: a token left out of the text
 * but kept in the document (or the other way round), or printed to standard error instead of
 * standard output; a `--reveal` that prints nothing; a run that, unrevealed, made no token at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readSetupTokenRecord,
  verifySetupToken,
  type SetupTokenMeta,
} from "../../../auth/setup-token/setup-token";
import { runProgram } from "../../../operations/core/__tests__/run-program";
import { createProgram } from "../../program";

/** The bytes every token is made from, and the in-memory store the run reaches. */
const held = vi.hoisted(() => ({
  meta: undefined as unknown,
}));

vi.mock("node:crypto", async original => {
  const crypto = await original<typeof import("node:crypto")>();
  return {
    ...crypto,
    randomBytes: (size: number) => Buffer.alloc(size, 7),
  };
});

vi.mock("../../utils/config-loader", async original => ({
  ...(await original<object>()),
  loadConfig: () => Promise.resolve({ config: {} }),
}));

vi.mock("../../utils/adapter", async original => ({
  ...(await original<object>()),
  withAdapter: <T>(work: (adapter: unknown) => Promise<T>) => work({}),
}));

vi.mock("../setup-token-store", () => ({
  setupTokenStore: () => ({
    meta: held.meta,
    hasAdministrator: () => Promise.resolve(false),
  }),
}));

/** The token every run makes: the base64url of 32 bytes of 7. */
const TOKEN = Buffer.alloc(32, 7).toString("base64url");

function memoryMeta(): SetupTokenMeta {
  const rows = new Map<string, string>();
  return {
    getEntry<T>(key: string) {
      const raw = rows.get(key);
      return Promise.resolve(
        raw === undefined
          ? { present: false as const }
          : { present: true as const, value: JSON.parse(raw) as T }
      );
    },
    insertIfAbsent(key, value) {
      if (!rows.has(key)) rows.set(key, JSON.stringify(value));
      return Promise.resolve();
    },
    compareAndSet(key, expected, next) {
      if (rows.get(key) !== JSON.stringify(expected)) {
        return Promise.resolve(false);
      }
      rows.set(key, JSON.stringify(next));
      return Promise.resolve(true);
    },
    delete(key) {
      rows.delete(key);
      return Promise.resolve();
    },
  };
}

/** Whether the store now accepts `presented` as the setup token. */
async function storeAccepts(presented: string): Promise<boolean> {
  const meta = held.meta as SetupTokenMeta;
  const verdict = await verifySetupToken({
    presented,
    readRecord: () => readSetupTokenRecord(meta),
    env: {},
  });
  return verdict === "valid";
}

beforeEach(() => {
  held.meta = memoryMeta();
  vi.stubEnv("NEXTLY_SETUP_TOKEN", undefined);
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
  vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The one JSON document a run wrote to standard output. */
function documentIn(stdout: string): Record<string, unknown> {
  const lines = stdout.split("\n").filter(line => line !== "");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? "") as Record<string, unknown>;
}

describe("nextly setup token, replacing the install's token", () => {
  it("replaces it and prints no token without --reveal, naming the flag that does", async () => {
    const run = await runProgram(["setup", "token"]);
    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).not.toContain(TOKEN);
    expect(run.stderr).not.toContain(TOKEN);
    expect(run.stdout).toContain(
      "Replaced this install's setup token in its database"
    );
    expect(run.stdout).toContain("nextly setup token --reveal");
    // It did replace it: the token it made, unseen, is the one setup accepts.
    expect(await storeAccepts(TOKEN)).toBe(true);
  });

  it("prints the token with --reveal", async () => {
    const run = await runProgram(["setup", "token", "--reveal"]);
    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).toContain(`[nextly] SETUP TOKEN ${TOKEN} `);
    expect(await storeAccepts(TOKEN)).toBe(true);
  });

  it("leaves the token out of the --json document, and out of standard error, without --reveal", async () => {
    const run = await runProgram(["setup", "token", "--json"]);
    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).not.toContain(TOKEN);
    expect(run.stderr).not.toContain(TOKEN);
    expect(documentIn(run.stdout)).toMatchObject({
      schema: "nextly.setup.token/1",
      command: "setup token",
      ok: true,
      result: {
        made: "replaced",
        writtenTo: "database",
        token: null,
        revealWith: "nextly setup token --reveal",
      },
    });
  });

  it("carries the token in the --json document with --reveal, and only there", async () => {
    const run = await runProgram(["setup", "token", "--json", "--reveal"]);
    expect(run.code, run.stderr).toBe(0);
    expect(run.stderr).not.toContain(TOKEN);
    expect(documentIn(run.stdout)).toMatchObject({
      ok: true,
      result: { made: "replaced", token: TOKEN },
    });
  });
});

describe("nextly setup token --generate", () => {
  it("makes a value and prints none without --reveal, in text and in --json", async () => {
    const text = await runProgram(["setup", "token", "--generate"]);
    expect(text.code, text.stderr).toBe(0);
    expect(text.stdout + text.stderr).not.toContain(TOKEN);
    expect(text.stdout).toContain("nextly setup token --generate --reveal");

    const json = await runProgram(["setup", "token", "--generate", "--json"]);
    expect(json.code, json.stderr).toBe(0);
    expect(json.stdout + json.stderr).not.toContain(TOKEN);
    expect(documentIn(json.stdout)).toMatchObject({
      result: { made: "generated", writtenTo: "nowhere", token: null },
    });
  });

  it("prints the value with --reveal, in text and in --json", async () => {
    const text = await runProgram(["setup", "token", "--generate", "--reveal"]);
    expect(text.stdout).toContain(`NEXTLY_SETUP_TOKEN=${TOKEN}`);

    const json = await runProgram([
      "setup",
      "token",
      "--generate",
      "--reveal",
      "--json",
    ]);
    expect(documentIn(json.stdout)).toMatchObject({
      result: { made: "generated", token: TOKEN },
    });
  });
});

describe("the old name, nextly setup-token", () => {
  it("runs the same command with the same flags, saying its new name on standard error", async () => {
    const run = await runProgram(["setup-token", "--generate", "--json"]);
    expect(run.code, run.stderr).toBe(0);
    expect(run.stderr).toContain(
      '"nextly setup-token" is now "nextly setup token".'
    );
    expect(run.stdout + run.stderr).not.toContain(TOKEN);
    // The new command's document, under the new words, and nothing else on standard output.
    expect(documentIn(run.stdout)).toMatchObject({
      command: "setup token",
      result: { made: "generated", token: null },
    });
  });

  it("is not shown in help, while the new command is", () => {
    const help = createProgram().helpInformation();
    expect(help).not.toMatch(/^\s+setup-token\b/m);
    expect(help).toMatch(/^\s+setup\b/m);
  });
});
