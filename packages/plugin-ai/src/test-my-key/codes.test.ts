/**
 * Every code a key test's check can carry is one of Nextly's released error
 * codes, with its docs page where the check's link points, so the admin, the
 * terminal and a script name the same code and read the same page.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { AI_TEST_CODES, docsPageOf } from "./codes";

const REPO = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  ".."
);
const RELEASED = join(
  REPO,
  "packages",
  "nextly",
  "src",
  "cli",
  "errors",
  "released-codes.json"
);

describe("a key test's codes", () => {
  it("are each a released Nextly error code whose docs page is where the check links", () => {
    const released = JSON.parse(readFileSync(RELEASED, "utf8")) as Record<
      string,
      string
    >;
    for (const code of AI_TEST_CODES) {
      expect(released, code).toHaveProperty(code);
      const page = docsPageOf(code).replace("https://nextlyhq.com/docs/", "");
      expect(existsSync(join(REPO, "docs", `${page}.mdx`)), code).toBe(true);
    }
    expect(docsPageOf("AI_KEY_REFUSED")).toBe(
      "https://nextlyhq.com/docs/cli/errors/ai-key-refused"
    );
  });
});
