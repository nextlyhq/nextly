/**
 * `CALLER_OPTION_KEYS` is the one list of a Direct API call's options that
 * say who is calling, under which key, or with what trust. A handle that must
 * never let a call name its own caller refuses exactly this list, so a key
 * the Direct API reads for the caller and the list leaves out is a way past
 * that handle.
 *
 * What separates a complete list from a plausible short one: the test does
 * not restate which keys exist. It hands the functions that read a call's
 * access (`accessOptions`, `suppliedByCall`) a call that records every key
 * they read, and requires each one in the list.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../di/container";
import type { NextlyContext } from "../namespaces/context";
import { CALLER_OPTION_KEYS } from "../caller-option-keys";
import {
  accessOptions,
  ownCallerOption,
  suppliedByCall,
} from "../namespaces/helpers";
import { createReleasesNamespace } from "../namespaces/releases";
import type { DirectAPIConfig } from "../types/shared";

/** A call's options that record each key read from them. */
function recording(): { read: Set<string>; config: DirectAPIConfig } {
  const read = new Set<string>();
  const config = new Proxy({} as DirectAPIConfig, {
    get(target, key) {
      if (typeof key === "string") read.add(key);
      return Reflect.get(target, key);
    },
    has(target, key) {
      if (typeof key === "string") read.add(key);
      return Reflect.has(target, key);
    },
    ownKeys() {
      // A spread reads every key there is: these are the ones it could find.
      return [];
    },
  });
  return { read, config };
}

describe("the keys that name a caller", () => {
  it("hold every key the Direct API reads for a call's access", () => {
    const { read, config } = recording();
    accessOptions(config);
    suppliedByCall(config);
    // The population read: the reads themselves were seen.
    expect(read.size).toBeGreaterThan(0);
    expect(read).toContain("user");
    for (const key of read) {
      expect(CALLER_OPTION_KEYS, key).toContain(key);
    }
  });

  it("hold the keys namespaces read for the account they act for", () => {
    for (const key of [
      "principal",
      "userId",
      "userRoles",
      "apiKeyId",
      "authenticatedScope",
    ]) {
      expect(CALLER_OPTION_KEYS, key).toContain(key);
    }
  });
});

describe("a namespace reading its caller off a call", () => {
  it("takes only the call's own keys as the caller (ownCallerOption)", () => {
    const inherited = Object.create({ userId: "ada" }) as { userId?: string };
    expect(ownCallerOption(inherited, "userId")).toEqual({
      given: false,
      value: undefined,
    });
    expect(ownCallerOption({ userId: null }, "userId")).toEqual({
      given: true,
      value: null,
    });
  });

  /**
   * Each read of a caller option straight off a call's arguments in `source`:
   * `args.userId`, `args?.userId`, `"userId" in args`, or an index by the
   * key's name on anything (`args["userId"]`, `(args as Caller)["userId"]`).
   * (A destructuring is left alone: the namespace destructures these keys
   * only to keep them out of what it passes on, and discards them.)
   */
  function directReads(source: string): string[] {
    return CALLER_OPTION_KEYS.flatMap(key => [
      ...source.matchAll(
        new RegExp(
          [
            `\\bargs\\??\\.${key}\\b`,
            `\\[\\s*["'\`]${key}["'\`]\\s*\\]`,
            `["']${key}["']\\s+in\\s+args\\b`,
          ].join("|"),
          "g"
        )
      ),
    ]).map(match => match[0]);
  }

  it("finds a caller option read off the arguments however it is written, and not one read through the shared reader (control)", () => {
    for (const read of [
      "const id = args.userId;",
      "const trusted = args?.overrideAccess;",
      'const trusted = args["overrideAccess"];',
      "const trusted = args?.['overrideAccess'];",
      'const trusted = (args as Record<string, unknown>)["overrideAccess"];',
      'if ("userRoles" in args) {}',
    ]) {
      expect(directReads(read), read).not.toEqual([]);
    }
    expect(
      directReads('const userId = ownCallerOption(args, "userId");')
    ).toEqual([]);
  });

  it("is the only way the releases namespace reads one: no identity option is read off its arguments directly", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "namespaces",
        "releases.ts"
      ),
      "utf8"
    )
      // Comments say what the code does; only the code is judged.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    // The scan reads the file: it finds the shared reader there.
    expect(source).toContain('ownCallerOption(args, "userId")');
    expect(directReads(source)).toEqual([]);
  });
});

describe("the actor the releases namespace hands its service", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * The actor `findByID` hands the service for a call with `args`. The
   * service is answered by spies on the shared container, restored after
   * each case, so no registration of another test is touched.
   */
  async function actorFor(args: object): Promise<Record<string, unknown>> {
    const handed: Record<string, unknown>[] = [];
    const service = {
      findByID: (_id: string, actor: Record<string, unknown>) => {
        handed.push(actor);
        return Promise.resolve(null);
      },
    };
    vi.spyOn(container, "has").mockReturnValue(true);
    vi.spyOn(container, "get").mockReturnValue(service);
    const releases = createReleasesNamespace({
      defaultConfig: { overrideAccess: false },
    } as unknown as NextlyContext);
    await releases.findByID(args as never);
    return handed[0] ?? {};
  }

  /** Every option `actorOf` reads a caller from, with a value of its own. */
  const CALLER = {
    overrideAccess: true,
    userId: "ada",
    userRoles: ["editor"],
    authenticatedScope: { kind: "api-key", permissions: ["read-posts"] },
    apiKeyId: "key_1",
  };

  it("takes each caller option from the call's own options", async () => {
    const actor = await actorFor({ id: "r1", ...CALLER });
    expect(actor).toMatchObject(CALLER);
  });

  it("takes none from options the call inherits from a prototype", async () => {
    const inherited = Object.assign(Object.create(CALLER) as object, {
      id: "r1",
    });
    const actor = await actorFor(inherited);
    expect(actor).toEqual({
      userId: null,
      overrideAccess: false,
      authenticatedScope: undefined,
      userRoles: undefined,
      apiKeyId: undefined,
    });
  });
});
