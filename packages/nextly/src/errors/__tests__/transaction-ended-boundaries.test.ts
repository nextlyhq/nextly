/**
 * A transaction the database ended for sitting idle past its bound
 * (PostgreSQL 25P03) is answered as a cancelled save on every boundary that
 * answers a raw failure, not as a 500: the dispatcher behind REST, a server
 * action (`withAction`), and the routes `withErrorHandler` wraps (the media
 * handlers among them), all through `fromUnexpected` and `busyOr`.
 *
 * The error starts as node-postgres throws it, wrapped by Drizzle as a
 * service's query would be.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../nextly-error";

const thrown = vi.hoisted(() => ({ error: undefined as unknown }));

vi.mock("../../dispatcher/helpers/di", () => ({
  getAdapterFromDI: () => ({}),
}));
vi.mock("../../services", () => ({
  ServiceContainer: class {
    readonly hasAdapter = true;
  },
}));
vi.mock("../../dispatcher/handlers/user-dispatcher", () => ({
  dispatchUser: () => Promise.reject(thrown.error),
}));
vi.mock("../../actions/next-runtime", async importOriginal => ({
  ...(await importOriginal<typeof import("../../actions/next-runtime")>()),
  getHeaders: () => async () => new Headers(),
}));

const { ServiceDispatcher } = await import("../../dispatcher/dispatcher");
const { withAction } = await import("../../actions/with-action");
const { withErrorHandler } = await import("../../api/with-error-handler");

const CANCELLED =
  "This save took too long and was cancelled. Nothing was saved. Try again.";

/** What node-postgres throws when the server ends an idle transaction, under Drizzle's wrapper. */
function endedIdle(): Error {
  const driver = Object.assign(
    new Error("terminating connection due to idle-in-transaction timeout"),
    { code: "25P03", severity: "FATAL" }
  );
  return new Error("Failed query: update ...", { cause: driver });
}

describe("a transaction the database ended idle, answered at a boundary", () => {
  it("is a cancelled save from fromUnexpected and busyOr", () => {
    const answered = NextlyError.fromUnexpected(endedIdle());
    expect(answered).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      statusCode: 503,
      publicMessage: CANCELLED,
    });
    const chosen = NextlyError.busyOr(endedIdle(), () =>
      NextlyError.internal()
    );
    expect(chosen.code).toBe("SERVICE_UNAVAILABLE");
  });

  it("is a cancelled save through the dispatcher", async () => {
    thrown.error = endedIdle();
    const result = await new ServiceDispatcher().dispatch({
      service: "users",
      operation: "update",
      method: "updateUser",
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      statusCode: 503,
      publicMessage: CANCELLED,
    });
  });

  it("is a cancelled save from a server action", async () => {
    const action = withAction(async () => {
      throw endedIdle();
    });
    const result = await action();
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      error: { code: "SERVICE_UNAVAILABLE", message: CANCELLED },
    });
  });

  it("is a cancelled save from a route withErrorHandler wraps, as the media routes are", async () => {
    const route = withErrorHandler(async (_request: Request) => {
      throw endedIdle();
    });
    const response = await route(new Request("http://localhost/api/media"));
    expect(response.status).toBe(503);
    const body = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error).toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: CANCELLED,
    });
    // The database's own words stay in the log.
    expect(JSON.stringify(body)).not.toContain("idle-in-transaction");
  });
});
