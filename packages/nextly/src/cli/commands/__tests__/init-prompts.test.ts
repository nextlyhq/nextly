/**
 * `nextly init` asks its two questions through @clack/prompts, as the CLI's
 * other questions are asked. Enter at both takes the defaults, so a person who
 * presses Enter twice gets what `--yes` gives; a folder typed at the first
 * question and a no at the second are kept as answered.
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { createContext } from "../../program";
import { runInit } from "../init";

const asked = vi.hoisted(() => ({ text: vi.fn(), confirm: vi.fn() }));

vi.mock("@clack/prompts", async importOriginal => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  text: asked.text,
  confirm: asked.confirm,
}));

/** Enter on an empty line, as @clack/prompts answers it: `defaultValue`, else "". */
const enterAtText = (options: { defaultValue?: string }) =>
  Promise.resolve(options.defaultValue ?? "");

/** Enter at a yes/no, as @clack/prompts answers it: `initialValue`, read as false when absent. */
const enterAtConfirm = (options: { initialValue?: boolean }) =>
  Promise.resolve(Boolean(options.initialValue));

// A test worker's streams are not terminals and carry no `isTTY` at all, so
// each case sets it, and the original (usually absent) is put back after.
const originalTty = {
  stdin: Object.getOwnPropertyDescriptor(process.stdin, "isTTY"),
  stdout: Object.getOwnPropertyDescriptor(process.stdout, "isTTY"),
};

function restoreTty(
  stream: NodeJS.ReadStream | NodeJS.WriteStream,
  was?: PropertyDescriptor
) {
  if (was) Object.defineProperty(stream, "isTTY", was);
  else delete (stream as { isTTY?: boolean }).isTTY;
}

const made: string[] = [];

beforeEach(() => {
  vi.stubEnv("CI", undefined);
  setNonInteractive(false);
  for (const stream of [process.stdin, process.stdout]) {
    Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  asked.text.mockReset();
  asked.confirm.mockReset();
  restoreTty(process.stdin, originalTty.stdin);
  restoreTty(process.stdout, originalTty.stdout);
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** An empty project folder, removed after the test. */
function project(): string {
  const cwd = mkdtempSync(join(tmpdir(), "nextly-init-prompts-"));
  made.push(cwd);
  return cwd;
}

/** Runs `nextly init` in `cwd`, at the terminal unless `yes` is given. */
async function init(cwd: string, yes = false): Promise<void> {
  await runInit({ cwd, yes, quiet: true }, createContext({ quiet: true, cwd }));
}

/** Every path under `cwd`, sorted, with the config's text. */
function whatInitMade(cwd: string) {
  return {
    paths: readdirSync(cwd, { recursive: true }).map(String).sort(),
    config: readFileSync(join(cwd, "nextly.config.ts"), "utf8"),
  };
}

describe("nextly init's questions", () => {
  it("Enter at both takes the defaults: the project gets what --yes gives", async () => {
    asked.text.mockImplementation(enterAtText);
    asked.confirm.mockImplementation(enterAtConfirm);
    const atTheTerminal = project();
    const withYes = project();

    await init(atTheTerminal);
    await init(withYes, true);

    expect(asked.text).toHaveBeenCalledTimes(1);
    expect(asked.confirm).toHaveBeenCalledTimes(1);
    expect(whatInitMade(atTheTerminal)).toEqual(whatInitMade(withYes));
    expect(existsSync(join(atTheTerminal, "collections", "posts.ts"))).toBe(
      true
    );
  });

  it("keeps a typed folder and a no to the example collection", async () => {
    asked.text.mockResolvedValue("./content");
    asked.confirm.mockResolvedValue(false);
    const cwd = project();

    await init(cwd);

    expect(existsSync(join(cwd, "content"))).toBe(true);
    expect(existsSync(join(cwd, "collections"))).toBe(false);
    expect(existsSync(join(cwd, "content", "posts.ts"))).toBe(false);
    expect(readFileSync(join(cwd, "nextly.config.ts"), "utf8")).not.toContain(
      "import Posts"
    );
  });
});
