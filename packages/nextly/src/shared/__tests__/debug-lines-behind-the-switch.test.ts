/**
 * Debug lines are written only when asked for. A collection read logs what it
 * read at the debug level, and neither logger a service is handed writes that
 * level by default: the command line's shows it with `--verbose`, and the
 * fallback console logger with `DEBUG=1` (or `DEBUG=true`), the switch the
 * command line already reads as `--verbose`. Without either, a `nextly migrate`
 * or a production build prints none of them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "../../cli/utils/logger";
import { CollectionMetadataService } from "../../domains/collections/services/collection-metadata-service";
import { consoleLogger, type Logger } from "../types";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Every console method a logger may write to, spied and silenced. */
function captureConsole() {
  const sinks = (["log", "info", "warn", "error", "debug"] as const).map(
    method => vi.spyOn(console, method).mockImplementation(() => {})
  );
  return () =>
    sinks
      .flatMap(sink => sink.mock.calls)
      .map(call => call.map(String).join(" "))
      .join("\n");
}

/** A metadata service whose registry answers one collection, logging to `logger`. */
function readPosts(logger: Logger) {
  const service = new CollectionMetadataService(
    {
      getCapabilities: () => ({ dialect: "sqlite" }),
      getDrizzle: () => ({}),
    } as never,
    logger,
    {} as never,
    {
      getCollection: vi.fn(async () => ({
        id: "c1",
        slug: "posts",
        labels: '{"singular":"Post","plural":"Posts"}',
        source: "code",
        fields: [{ name: "body", type: "text" }],
      })),
    } as never
  );
  return service.getCollection({ collectionName: "posts" });
}

describe("a collection read's debug lines", () => {
  it("are not written by the command line's logger without --verbose", async () => {
    const printed = captureConsole();

    const result = await readPosts(createLogger({}) as unknown as Logger);

    // POPULATION CONTROL: the read ran and answered.
    expect(result.success).toBe(true);
    expect(printed()).not.toContain("getCollection");
  });

  it("are written by the command line's logger with --verbose", async () => {
    const printed = captureConsole();

    await readPosts(createLogger({ verbose: true }) as unknown as Logger);

    expect(printed()).toContain('getCollection - raw DB record for "posts"');
  });

  it("are not written by the fallback console logger without DEBUG", async () => {
    vi.stubEnv("DEBUG", "");
    const printed = captureConsole();

    const result = await readPosts(consoleLogger);

    expect(result.success).toBe(true);
    expect(printed()).toBe("");
  });

  it.each(["1", "true"])(
    "are written by the fallback console logger with DEBUG=%s",
    async value => {
      vi.stubEnv("DEBUG", value);
      const printed = captureConsole();

      await readPosts(consoleLogger);

      expect(printed()).toContain('getCollection - raw DB record for "posts"');
    }
  );
});

describe("the fallback console logger", () => {
  it("writes no debug line by default", () => {
    vi.stubEnv("DEBUG", "");
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    consoleLogger.debug("Getting collection", { collectionName: "posts" });

    expect(debug).not.toHaveBeenCalled();
  });

  it("takes a DEBUG naming other tools' namespaces as off", () => {
    vi.stubEnv("DEBUG", "express:*");
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    consoleLogger.debug("Getting collection");

    expect(debug).not.toHaveBeenCalled();
  });

  it("writes a debug line with DEBUG=1", () => {
    vi.stubEnv("DEBUG", "1");
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    consoleLogger.debug("Getting collection", { collectionName: "posts" });

    expect(debug).toHaveBeenCalledWith("[DEBUG] Getting collection", {
      collectionName: "posts",
    });
  });

  it("still writes its other levels by default", () => {
    vi.stubEnv("DEBUG", "");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    consoleLogger.info("Collection created");

    expect(info).toHaveBeenCalledWith("[INFO] Collection created");
  });
});
