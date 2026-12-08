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

import { describe, expect, it } from "vitest";

import {
  accessOptions,
  CALLER_OPTION_KEYS,
  ownCallerOption,
  suppliedByCall,
} from "../namespaces/helpers";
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
    // The control: the scan reads the file, and finds the shared reader.
    expect(source).toContain('ownCallerOption(args, "userId")');
    const direct = CALLER_OPTION_KEYS.flatMap(key => [
      ...source.matchAll(
        new RegExp(`\\bargs\\??\\.${key}\\b|["']${key}["']\\s+in\\s+args`, "g")
      ),
    ]).map(match => match[0]);
    expect(direct).toEqual([]);
  });
});
