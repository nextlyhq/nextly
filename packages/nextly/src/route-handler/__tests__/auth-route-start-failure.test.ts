/**
 * An auth route whose start fails answers with the start's error envelope when
 * that error is a `NextlyError`, so the admin's session read learns why Nextly
 * could not start rather than meeting the framework's bare 500. Anything else
 * the start throws escapes as before.
 *
 * The start is a real request-path start (`getNextly`) whose registration is
 * replaced by one that throws, as a SQLite driver that cannot be loaded makes
 * it throw.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import { NextlyError } from "../../errors/nextly-error";
import { shutdownNextly } from "../../init";
import { consoleLogger } from "../../shared/types";

let failure: unknown = null;

vi.mock("../../di/register", () => ({
  // Nothing is held for a development apply here, so nothing waits to run.
  readyPluginsAfterBootApply: vi.fn(async () => {}),
  registerServices: vi.fn(() => Promise.reject(failure)),
  shutdownServices: vi.fn(async () => {}),
}));
vi.mock("../../di/service-access", () => ({
  isServicesRegistered: () => false,
  getService: () => undefined,
}));
vi.mock("../../runtime/hmr-listener", () => ({ ensureHmrListener: vi.fn() }));
vi.mock("../../storage/image-processor", () => ({
  getImageProcessor: () => undefined,
}));

const { handleAuthRequest, setHandlerConfig } = await import("../auth-handler");

function sessionRead(): Promise<Response> {
  return handleAuthRequest(
    new Request("http://localhost/admin/api/auth/session"),
    ["auth", "session"],
    "GET"
  );
}

beforeEach(() => {
  vi.spyOn(consoleLogger, "error").mockImplementation(() => {});
  vi.spyOn(consoleLogger, "warn").mockImplementation(() => {});
  setHandlerConfig({ plugins: [] } as unknown as SanitizedNextlyConfig);
});

afterEach(async () => {
  await shutdownNextly();
  vi.restoreAllMocks();
});

describe("an auth route whose start fails", () => {
  it("answers with the start's NextlyError envelope", async () => {
    failure = new NextlyError({
      code: "SERVICE_UNAVAILABLE",
      publicMessage: "Nextly could not open the SQLite database.",
      publicData: { startFailure: "sqlite-driver-not-built" },
      logMessage: "Nextly could not open the SQLite database.",
    });

    const response = await sessionRead();

    expect(response.status).toBe(503);
    const body = (await response.json()) as {
      error: { code: string; message: string; data?: unknown };
    };
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(body.error.message).toBe(
      "Nextly could not open the SQLite database."
    );
    expect(body.error.data).toEqual({
      startFailure: "sqlite-driver-not-built",
    });
  });

  it("lets any other failure escape as it did", async () => {
    failure = new Error("the database refused the connection");

    await expect(sessionRead()).rejects.toThrow(
      "the database refused the connection"
    );
  });
});
