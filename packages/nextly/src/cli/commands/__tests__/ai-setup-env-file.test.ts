/**
 * Writing a key into the project's env file, at the edges a plain write gets wrong:
 *
 * - a CRLF file keeps its line endings, the filled line included;
 * - a new file is the owner's alone (0600);
 * - the file beside it that holds the key for a moment is named so env ignore rules cover it, and
 *   is removed when the rename fails, which a busy file on Windows is tried again for;
 * - where git can't be run, whether the file is ignored is unknown, and nothing is written.
 */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CliError } from "../../errors";
import { gitKeepsIn, writeKeyLine } from "../ai-setup-env-file";

/** An obviously fake key, never a real provider's. */
const FAKE_KEY = "sk-FAKE-q7Zr2xW9mN4pL8vT3bY6cA1d";

let root: string;
const noGit = () => null;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nextly-ai-env-file-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("writing a key into the env file", () => {
  it("keeps a CRLF file's line endings, filling the empty line in place", () => {
    writeFileSync(join(root, ".env"), "A=1\r\nOPENAI_API_KEY=\r\nB=2\r\n");
    writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(
      `A=1\r\nOPENAI_API_KEY=${FAKE_KEY}\r\nB=2\r\n`
    );
  });

  it("adds to a CRLF file with CRLF", () => {
    writeFileSync(join(root, ".env"), "A=1\r\n");
    writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(
      `A=1\r\n# Added by nextly ai setup\r\nOPENAI_API_KEY=${FAKE_KEY}\r\n`
    );
  });

  it("makes a new file the owner's alone", () => {
    writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
    expect(statSync(join(root, ".env")).mode & 0o777).toBe(0o600);
  });

  it("names the file beside it so env ignore rules cover it, and removes it when the rename fails", () => {
    writeFileSync(join(root, ".env"), "A=1\n");
    const tried: string[] = [];
    const error = (() => {
      try {
        writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit, {
          rename: from => {
            tried.push(from);
            throw Object.assign(new Error("denied"), { code: "EACCES" });
          },
        });
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect((error as Error).message).toBe("denied");
    expect(tried).toHaveLength(1);
    expect(tried[0]).toMatch(/[\\/]\.env\.nextly-tmp-\d+\.local$/);
    expect(readdirSync(root)).toEqual([".env"]);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("A=1\n");
  });

  it("tries a rename refused as busy again", () => {
    let refusals = 2;
    writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit, {
      rename: (from, to) => {
        if (refusals > 0) {
          refusals -= 1;
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        writeFileSync(to, readFileSync(from));
        rmSync(from);
      },
    });
    expect(readFileSync(join(root, ".env"), "utf8")).toContain(FAKE_KEY);
    expect(readdirSync(root)).toEqual([".env"]);
  });

  it("writes nothing where git can't be run to tell whether the file is ignored", () => {
    expect(gitKeepsIn(root, ".env", "nextly-no-such-git-command")).toBe(
      "unknown"
    );
    const error = (() => {
      try {
        writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, () => "unknown");
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe("AI_SETUP_ENV_FILE_UNSAFE");
    expect(readdirSync(root)).toEqual([]);
  });
});
