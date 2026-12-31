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

/** Windows keeps no permission bits: every file reads 0666 there, whatever is set. */
const KEEPS_BITS = process.platform !== "win32";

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

  it.each([
    ["an empty value with a comment", "OPENAI_API_KEY= # paste key here"],
    ["an empty quoted value with a comment", 'OPENAI_API_KEY="" # comment'],
  ])(
    "reads %s as empty, as plugins add's parser does, and fills it",
    (_case, line) => {
      writeFileSync(join(root, ".env"), `A=1\n${line}\n`);
      const written = writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
      expect(written.change).toBe("filled");
      expect(readFileSync(join(root, ".env"), "utf8")).toBe(
        `A=1\nOPENAI_API_KEY=${FAKE_KEY}\n`
      );
    }
  );

  it("fills the last of two empty assignments, the one dotenv reads", () => {
    writeFileSync(
      join(root, ".env"),
      "OPENAI_API_KEY=\nA=1\nOPENAI_API_KEY=\n"
    );
    writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(
      `OPENAI_API_KEY=\nA=1\nOPENAI_API_KEY=${FAKE_KEY}\n`
    );
  });

  it("refuses where the last assignment, the one dotenv reads, holds another value", () => {
    writeFileSync(
      join(root, ".env"),
      "OPENAI_API_KEY=\nOPENAI_API_KEY=other\n"
    );
    const error = (() => {
      try {
        writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect((error as CliError).code).toBe("AI_SETUP_ENV_VALUE_DIFFERS");
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(
      "OPENAI_API_KEY=\nOPENAI_API_KEY=other\n"
    );
  });

  it("writes nothing into a file holding a value over several lines, and gives the line to add", () => {
    const text =
      'CERT="-----BEGIN-----\nOPENAI_API_KEY=\n-----END-----"\nA=1\n';
    writeFileSync(join(root, ".env"), text);
    const error = (() => {
      try {
        writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect((error as CliError).code).toBe("AI_SETUP_ENV_FILE_UNSAFE");
    expect((error as CliError).next).toContain("OPENAI_API_KEY=<your key>");
    expect((error as CliError).next).toContain(".env");
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(text);
  });

  it("writes the .env.test.local the loader reads in test mode, never the .env.local it doesn't", () => {
    writeFileSync(join(root, ".env.local"), "");
    writeFileSync(join(root, ".env.test.local"), "");
    const written = writeKeyLine(
      root,
      "OPENAI_API_KEY",
      FAKE_KEY,
      noGit,
      undefined,
      [".env.test.local", ".env"],
      "test"
    );
    expect(written.file).toBe(".env.test.local");
    expect(readFileSync(join(root, ".env.local"), "utf8")).toBe("");
  });

  it("writes nothing in test mode with no .env.test.local, and gives the line and file to add it to", () => {
    writeFileSync(join(root, ".env.local"), "");
    const error = (() => {
      try {
        writeKeyLine(
          root,
          "OPENAI_API_KEY",
          FAKE_KEY,
          noGit,
          undefined,
          [".env"],
          "test"
        );
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect((error as CliError).code).toBe("AI_SETUP_ENV_FILE_UNSAFE");
    expect((error as CliError).next).toContain(".env.test.local");
    expect(readFileSync(join(root, ".env.local"), "utf8")).toBe("");
  });

  it("finds the loader's colon form of an assignment in a file read first, and fills it there", () => {
    writeFileSync(join(root, ".env.local"), "");
    writeFileSync(join(root, ".env.development.local"), "OPENAI_API_KEY: \n");
    const written = writeKeyLine(
      root,
      "OPENAI_API_KEY",
      FAKE_KEY,
      noGit,
      undefined,
      [".env.development.local", ".env.local"]
    );
    expect(written).toEqual({
      file: ".env.development.local",
      change: "filled",
    });
    expect(readFileSync(join(root, ".env.local"), "utf8")).toBe("");
  });

  it("adds to a CRLF file with CRLF", () => {
    writeFileSync(join(root, ".env"), "A=1\r\n");
    writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(
      `A=1\r\n# Added by nextly ai setup\r\nOPENAI_API_KEY=${FAKE_KEY}\r\n`
    );
  });

  it("fills an empty assignment in a file read before the local one, which would win at every start", () => {
    writeFileSync(join(root, ".env.local"), "A=1\n");
    writeFileSync(join(root, ".env.development.local"), "OPENAI_API_KEY=\n");
    const written = writeKeyLine(
      root,
      "OPENAI_API_KEY",
      FAKE_KEY,
      noGit,
      undefined,
      [".env.development.local", ".env.local", ".env"]
    );
    expect(written).toEqual({
      file: ".env.development.local",
      change: "filled",
    });
    expect(readFileSync(join(root, ".env.development.local"), "utf8")).toBe(
      `OPENAI_API_KEY=${FAKE_KEY}\n`
    );
    expect(readFileSync(join(root, ".env.local"), "utf8")).toBe("A=1\n");
  });

  it("refuses where a file read before the local one holds another value, naming it", () => {
    writeFileSync(join(root, ".env"), "");
    writeFileSync(join(root, ".env.development"), "OPENAI_API_KEY=other\n");
    const error = (() => {
      try {
        writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit, undefined, [
          ".env.development",
          ".env",
        ]);
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect((error as CliError).code).toBe("AI_SETUP_ENV_VALUE_DIFFERS");
    expect((error as CliError).what).toContain(".env.development");
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("");
  });

  it("writes the local file where only a file read after it assigns the variable", () => {
    writeFileSync(join(root, ".env.local"), "");
    writeFileSync(join(root, ".env"), "OPENAI_API_KEY=\n");
    const written = writeKeyLine(
      root,
      "OPENAI_API_KEY",
      FAKE_KEY,
      noGit,
      undefined,
      [".env.local", ".env"]
    );
    expect(written.file).toBe(".env.local");
  });

  it("makes a new file the owner's alone", () => {
    writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
    const file = join(root, ".env");
    expect(readFileSync(file, "utf8")).toContain(`OPENAI_API_KEY=${FAKE_KEY}`);
    if (KEEPS_BITS) expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("names the file beside it so env ignore rules cover it, and removes it when the rename fails", () => {
    writeFileSync(join(root, ".env"), "A=1\n");
    const tried: string[] = [];
    const error = (() => {
      try {
        writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit, {
          rename: from => {
            tried.push(from);
            throw Object.assign(new Error("denied"), { code: "EXDEV" });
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
          throw Object.assign(new Error("busy"), {
            code: refusals === 1 ? "EACCES" : "EBUSY",
          });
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

  it("reads git refusing a folder it calls of dubious ownership as unknown, and writes nothing", () => {
    const bin = mkdtempSync(join(tmpdir(), "nextly-fake-git-"));
    const git = join(bin, "git");
    writeFileSync(
      git,
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "git version 2.0.0"; exit 0; fi',
        "echo \"fatal: detected dubious ownership in repository at '$2'\" >&2",
        "exit 128",
        "",
      ].join("\n"),
      { mode: 0o755 }
    );
    try {
      expect(gitKeepsIn(root, ".env", git)).toBe("unknown");
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("reads a folder outside any repository as kept by no git", () => {
    expect(gitKeepsIn(root, ".env")).toBeNull();
  });

  it("throws the write's own error, removing the file beside it, when that file can't be made", () => {
    writeFileSync(join(root, ".env"), "A=1\n");
    const stale = join(root, `.env.nextly-tmp-${process.pid}.local`);
    writeFileSync(stale, "left over");
    const error = (() => {
      try {
        writeKeyLine(root, "OPENAI_API_KEY", FAKE_KEY, noGit);
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect((error as { code?: string }).code).toBe("EEXIST");
    expect(readdirSync(root)).toEqual([".env"]);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("A=1\n");
  });
});
