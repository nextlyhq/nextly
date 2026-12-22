/**
 * Whether a failure means Nextly is unavailable, and the render policy that
 * follows from it.
 *
 * What each case pins:
 * - a failed start, a busy database, a service unavailable and a database
 *   that could not be reached or did not answer in time are unavailable,
 *   each as it is thrown: the adapters' own errors, core's converted ones,
 *   and either wrapped by a service as a cause;
 * - a refusal, an answer of the wrong shape or a bug is not, nor a read that
 *   found nothing to start;
 * - the render fails only for production, `next build` included, only for
 *   an unavailable Nextly, and only where Next.js may keep the render (not
 *   one it draws for one visit); it fails with the error itself where that
 *   already says so, and as SERVICE_UNAVAILABLE carrying it otherwise;
 * - a kept render's own failure (`failKeptRender`) reads no wall clock.
 */
import {
  createDatabaseError,
  poolWaitTimeoutError,
} from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRequire } from "node:module";

import { DbError } from "../../database/errors";
import { markStartFailure } from "../../init/start-failure";
import { NextlyError } from "../nextly-error";
import {
  failKeptRender,
  failRenderWhenUnavailable,
  isNextlyUnavailable,
  markedUnavailable,
} from "../unavailable";

/** Next.js's record of the render under way, as its server code sets it. */
const { workUnitAsyncStorage } = createRequire(import.meta.url)(
  "next/dist/server/app-render/work-unit-async-storage.external.js"
) as { workUnitAsyncStorage: { run<T>(store: unknown, run: () => T): T } };

/** `run` inside a render Next.js records as `type`. */
const inRender = <T>(type: string, run: () => T): T =>
  workUnitAsyncStorage.run({ type }, run);

afterEach(() => {
  vi.unstubAllEnvs();
});

/** `error` as a service wraps what it caught, as a generic database error. */
const wrapped = (error: Error): NextlyError =>
  new NextlyError({
    code: "DATABASE_ERROR",
    publicMessage: "A temporary database error occurred.",
    cause: error,
  });

/** An error as it comes out of a `"use cache"` function in production. */
const maskedCopy = (digest: string | undefined): Error =>
  Object.assign(
    new Error("An error occurred in the Server Components render."),
    { digest }
  );

/** What `failRenderWhenUnavailable` threw, or undefined when it returned. */
function thrownBy(error: unknown): unknown {
  try {
    failRenderWhenUnavailable(error);
    return undefined;
  } catch (thrown) {
    return thrown;
  }
}

describe("isNextlyUnavailable", () => {
  it("is true for an error Nextly's start rejected with, whatever its shape", () => {
    const failure = new Error("getaddrinfo ENOTFOUND db.internal");
    expect(isNextlyUnavailable(failure)).toBe(false);
    markStartFailure(failure);
    expect(isNextlyUnavailable(failure)).toBe(true);
  });

  it("is false for a Next.js control-flow signal a start threw, which is never recorded as a failed start", () => {
    const signal = Object.assign(new Error("Dynamic server usage: headers"), {
      digest: "DYNAMIC_SERVER_USAGE",
    });
    markStartFailure(signal);
    expect(isNextlyUnavailable(signal)).toBe(false);
  });

  it.each([
    ["DATABASE_BUSY", NextlyError.databaseBusy()],
    ["SERVICE_UNAVAILABLE", NextlyError.serviceUnavailable()],
    [
      "RULE_COULD_NOT_RUN",
      new NextlyError({
        code: "RULE_COULD_NOT_RUN",
        publicMessage: "A rule could not run.",
      }),
    ],
  ])("is true for %s", (_code, error) => {
    expect(isNextlyUnavailable(error)).toBe(true);
  });

  it.each([
    [
      "an adapter's connection error",
      createDatabaseError({ kind: "connection", message: "ECONNREFUSED" }),
    ],
    [
      "an adapter's timeout",
      createDatabaseError({ kind: "timeout", message: "statement timeout" }),
    ],
    ["an adapter's pool wait", poolWaitTimeoutError(5000)],
    [
      "core's lost connection",
      new DbError({
        message: "Connection terminated",
        kind: "connection-lost",
        dialect: "postgresql",
      }),
    ],
    [
      "core's timeout",
      new DbError({ message: "timeout", kind: "timeout", dialect: "mysql" }),
    ],
    [
      "a raw SQLite busy file",
      Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }),
    ],
    // A read that goes through Drizzle directly reaches its caller as the
    // driver threw it, under Drizzle's own query error.
    [
      "a raw PostgreSQL connection failure under Drizzle's query error",
      new Error("Failed query: select 1", {
        cause: Object.assign(new Error("connection failure"), {
          code: "08006",
          severity: "FATAL",
        }),
      }),
    ],
    [
      "a raw PostgreSQL shutdown",
      Object.assign(new Error("terminating connection"), { code: "57P01" }),
    ],
    [
      "a raw PostgreSQL statement timeout",
      Object.assign(new Error("canceling statement"), { code: "57014" }),
    ],
    [
      "a raw connection reset",
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    ],
    [
      "a raw refused connection",
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
        code: "ECONNREFUSED",
      }),
    ],
    [
      "a raw MySQL lost connection",
      Object.assign(new Error("Connection lost"), {
        code: "PROTOCOL_CONNECTION_LOST",
      }),
    ],
  ])("is true for %s, thrown or wrapped by a service", (_name, error) => {
    expect(isNextlyUnavailable(error)).toBe(true);
    expect(isNextlyUnavailable(wrapped(error))).toBe(true);
  });

  it.each([
    ["a refusal", NextlyError.forbidden()],
    ["a missing entry", NextlyError.notFound()],
    ["a generic database error with no cause", wrapped(new Error("syntax"))],
    [
      "an adapter's constraint violation",
      createDatabaseError({ kind: "unique_violation", message: "duplicate" }),
    ],
    [
      "core's unique violation",
      new DbError({
        message: "duplicate",
        kind: "unique-violation",
        dialect: "sqlite",
      }),
    ],
    [
      "a raw PostgreSQL unique violation under Drizzle's query error",
      new Error("Failed query: insert", {
        cause: Object.assign(new Error("duplicate key"), { code: "23505" }),
      }),
    ],
    [
      "a raw MySQL syntax error",
      Object.assign(new Error("syntax"), { code: "ER_PARSE_ERROR" }),
    ],
    ["a plugin's bug", new TypeError("cannot read properties of undefined")],
    [
      "a read that found nothing to start",
      NextlyError.configuration({ logMessage: "called before initialization" }),
    ],
    ["a thrown string", "the database is unreachable"],
    ["nothing", undefined],
  ])("is false for %s", (_name, error) => {
    expect(isNextlyUnavailable(error)).toBe(false);
  });

  it("is true for an adapter's error of another kind whose driver code says the connection was lost", () => {
    // The adapters keep the driver's code on an error they could not
    // classify, and a service may rebuild it without its cause.
    const reset = createDatabaseError({
      kind: "unknown",
      message: "read ECONNRESET",
      code: "ECONNRESET",
    });
    expect(isNextlyUnavailable(reset)).toBe(true);
    expect(isNextlyUnavailable(NextlyError.internal({ cause: reset }))).toBe(
      true
    );
  });

  it("is true for a service's internal error over a connection the server ended", () => {
    // The chain a read of a Single throws when PostgreSQL ends its connection.
    const ended = createDatabaseError({
      kind: "connection",
      message: "terminating connection due to administrator command",
      code: "57P01",
    });
    expect(isNextlyUnavailable(NextlyError.internal({ cause: ended }))).toBe(
      true
    );
  });

  // As measured on a site: what each outage looked like where a page caught it.
  it.each([
    [
      "PostgreSQL ending the connection, one cause down",
      NextlyError.internal({
        cause: Object.assign(
          new Error("terminating connection due to administrator command"),
          { code: "57P01" }
        ),
      }),
    ],
    [
      "PostgreSQL out of connections, two causes down",
      wrapped(
        wrapped(
          Object.assign(new Error("too many clients already"), {
            code: "53300",
          })
        )
      ),
    ],
    [
      "a refused connection, three causes down",
      NextlyError.internal({
        cause: NextlyError.internal({
          cause: new Error("Failed query: select", {
            cause: Object.assign(new Error("connect ECONNREFUSED"), {
              code: "ECONNREFUSED",
            }),
          }),
        }),
      }),
    ],
  ])("is true for %s", (_name, error) => {
    expect(isNextlyUnavailable(error)).toBe(true);
  });

  it("is false for a service's internal error over an ordinary bug", () => {
    const bug = NextlyError.internal({
      cause: new TypeError("cannot read properties of undefined"),
    });
    expect(isNextlyUnavailable(bug)).toBe(false);
  });

  it("is true for the copy of a marked error, which carries its digest and nothing else", () => {
    const marked = markedUnavailable(
      createDatabaseError({ kind: "connection", message: "lost" })
    ) as {
      digest?: string;
    };
    const copy = maskedCopy(marked.digest);
    expect(isNextlyUnavailable(copy)).toBe(true);
    expect(isNextlyUnavailable(wrapped(copy))).toBe(true);
    expect(isNextlyUnavailable(maskedCopy("2320114632"))).toBe(false);
  });

  it("ends on a cause chain that loops", () => {
    const first = new Error("first");
    const second = new Error("second", { cause: first });
    Object.assign(first, { cause: second });
    expect(isNextlyUnavailable(first)).toBe(false);
  });
});

describe("markedUnavailable", () => {
  const lost = () =>
    createDatabaseError({ kind: "connection", message: "lost" });

  it("is a new error over an outage, whatever digest the outage already had, and leaves it untouched", () => {
    const outage = Object.freeze(Object.assign(lost(), { digest: "42" }));
    const marked = markedUnavailable(outage) as Error & { digest: string };
    expect(marked).not.toBe(outage);
    expect(marked.cause).toBe(outage);
    expect(marked.digest).toMatch(/^NEXTLY_UNAVAILABLE;./);
    expect(outage.digest).toBe("42");
  });

  it("passes on an error that already carries the mark", () => {
    const marked = markedUnavailable(lost());
    expect(markedUnavailable(marked)).toBe(marked);
  });

  it("tells two different outages apart by their digest", () => {
    const digest = (message: string) =>
      (
        markedUnavailable(
          createDatabaseError({ kind: "connection", message })
        ) as { digest?: string }
      ).digest;
    expect(digest("lost")).not.toBe(digest("too many clients"));
  });

  it("passes on every other failure as it is", () => {
    const bug = new TypeError("bug");
    expect(markedUnavailable(bug)).toBe(bug);
    expect(markedUnavailable("a string")).toBe("a string");
  });
});

describe("failRenderWhenUnavailable", () => {
  const busy = NextlyError.databaseBusy();
  const lost = createDatabaseError({ kind: "connection", message: "lost" });

  it("throws in production the error itself where it already says Nextly is unavailable", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(thrownBy(busy)).toBe(busy);
  });

  it("throws in production SERVICE_UNAVAILABLE carrying anything else that means it", () => {
    vi.stubEnv("NODE_ENV", "production");
    const thrown = thrownBy(wrapped(lost));
    expect(NextlyError.isCode(thrown, "SERVICE_UNAVAILABLE")).toBe(true);
    expect((thrown as Error).cause).toBeInstanceOf(NextlyError);
  });

  it("throws while `next build` prerenders, whatever NODE_ENV the build kept", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    expect(thrownBy(busy)).toBe(busy);
  });

  it("returns in production for a failure that is not Nextly's availability", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(thrownBy(new TypeError("bug"))).toBeUndefined();
    expect(thrownBy(NextlyError.forbidden())).toBeUndefined();
  });

  it.each(["development", "test"])(
    "returns in %s, for the caller's fallback",
    nodeEnv => {
      vi.stubEnv("NODE_ENV", nodeEnv);
      vi.stubEnv("NEXT_PHASE", "phase-development-server");
      expect(thrownBy(busy)).toBeUndefined();
      expect(thrownBy(lost)).toBeUndefined();
    }
  );

  // Nothing of a render drawn for one visit is kept: that visit alone is shown the fallback.
  it("returns in production in a render drawn for one visit", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(inRender("request", () => thrownBy(busy))).toBeUndefined();
    expect(inRender("request", () => thrownBy(wrapped(lost)))).toBeUndefined();
  });

  // A kind of render Next.js adds later is taken as one that may be kept.
  it.each(["prerender", "prerender-runtime", "cache", "unstable-cache", "new"])(
    "throws in production in a render Next.js names %s, which may be kept",
    type => {
      vi.stubEnv("NODE_ENV", "production");
      expect(inRender(type, () => thrownBy(busy))).toBe(busy);
      const thrown = inRender(type, () => thrownBy(wrapped(lost)));
      expect(NextlyError.isCode(thrown, "SERVICE_UNAVAILABLE")).toBe(true);
    }
  );
});

describe("failKeptRender", () => {
  const late = new Error("The read did not answer in time.");
  const thrownBy = (run: () => void): unknown => {
    try {
      run();
      return undefined;
    } catch (thrown) {
      return thrown;
    }
  };

  it("fails a production render that may be kept, saying why, over the failure", () => {
    vi.stubEnv("NODE_ENV", "production");
    const thrown = inRender("prerender", () =>
      thrownBy(() => failKeptRender(late, "The list could not be read."))
    );
    expect(NextlyError.isCode(thrown, "SERVICE_UNAVAILABLE")).toBe(true);
    expect((thrown as NextlyError).logMessage).toBe(
      "The list could not be read."
    );
    expect((thrown as Error).cause).toBe(late);
  });

  it("fails while `next build` prerenders, whatever NODE_ENV the build kept", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    expect(
      inRender("prerender", () => thrownBy(() => failKeptRender(late, "why")))
    ).toBeInstanceOf(NextlyError);
  });

  it("returns in a render drawn for one visit, and outside production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(
      inRender("request", () => thrownBy(() => failKeptRender(late, "why")))
    ).toBeUndefined();
    vi.stubEnv("NODE_ENV", "development");
    expect(
      inRender("prerender", () => thrownBy(() => failKeptRender(late, "why")))
    ).toBeUndefined();
  });

  // Next.js reads `new Date()` in a prerender as the page using the current time, and fails the
  // render naming that instead of the error being made.
  it("makes its error without reading the wall clock", () => {
    vi.stubEnv("NODE_ENV", "production");
    const RealDate = globalThis.Date;
    const asked: string[] = [];
    globalThis.Date = new Proxy(RealDate, {
      construct(target, args: unknown[]) {
        if (args.length === 0) asked.push("new Date()");
        return Reflect.construct(target, args) as object;
      },
      get(target, name, receiver) {
        if (name === "now") asked.push("Date.now()");
        return Reflect.get(target, name, receiver) as unknown;
      },
    });
    try {
      inRender("prerender", () => thrownBy(() => failKeptRender(late, "why")));
    } finally {
      globalThis.Date = RealDate;
    }
    expect(asked).toEqual([]);
  });
});
