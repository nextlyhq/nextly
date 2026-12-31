/**
 * Every code a run can end with is one of Nextly's released error codes, with
 * its docs page where the message's link points, so the code a person reads
 * in the admin is the one the terminal prints and the page explains.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { AI_RUN_CODES } from "../errors";

const REPO = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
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

describe("a run's error codes", () => {
  it("are each a released Nextly error code with a docs page under its own name", () => {
    const released = JSON.parse(readFileSync(RELEASED, "utf8")) as Record<
      string,
      string
    >;
    for (const code of AI_RUN_CODES) {
      expect(released, code).toHaveProperty(code);
      // The page is the code's own, as the command line links it.
      const page = code.toLowerCase().replace(/_/g, "-");
      expect(
        existsSync(join(REPO, "docs", "cli", "errors", `${page}.mdx`)),
        code
      ).toBe(true);
    }
  });
});
