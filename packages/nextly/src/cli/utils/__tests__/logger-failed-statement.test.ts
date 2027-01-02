import { DrizzleQueryError } from "drizzle-orm/errors";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "../logger";

const failed = () =>
  new DrizzleQueryError(
    "update pages set title = ?",
    ["words of the page"],
    new Error("disk is full")
  );

afterEach(() => vi.restoreAllMocks());

describe("what a command prints of a failed statement", () => {
  it("names the statement without its values, in every kind of line", () => {
    const written: unknown[][] = [];
    for (const method of ["log", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...line: unknown[]) => {
        written.push(line);
      });
    }
    const logger = createLogger({ verbose: true });
    const said = `It stopped: ${failed().message}`;
    for (const level of [
      "debug",
      "info",
      "warn",
      "error",
      "success",
    ] as const) {
      logger[level](said, failed());
    }
    logger.item(said);
    logger.keyValue("Last error", said);
    logger.table(["Last error"], [[said]]);

    const printed = written
      .flat()
      .map(part => (part instanceof Error ? `${part.stack}` : String(part)))
      .join("\n");
    expect(printed).not.toContain("words of the page");
    expect(
      printed.match(/It stopped: Failed query: update pages set title = \?/g)
        ?.length
    ).toBeGreaterThanOrEqual(8);
  });
});
