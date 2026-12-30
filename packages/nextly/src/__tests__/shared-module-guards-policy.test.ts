/**
 * Which globals the singleton guard watches, and its exemptions stay exactly as
 * wide as their names.
 *
 * `shared-module-guards.ts` puts back every `__nextly*` and
 * `Symbol.for("nextly/…")` singleton after each shared file, and fails a file
 * that changed one, except the loaded-dialect cache and the role version every
 * permission check refreshes, which it restores without failing. Those
 * exemptions are safe only for them, so a change to any other singleton,
 * including one whose name merely starts the same way, must still fail.
 */

import { describe, expect, it } from "vitest";

import {
  RESTORED_QUIETLY,
  failingSingletons,
  singletonKeys,
  singletonName,
} from "./shared-module-guards-policy";

const changed = (singleton: string, label = singleton) => ({
  singleton,
  label,
});

describe("which globals are singletons", () => {
  it("finds the __nextly names and the registered nextly symbols, and nothing else", () => {
    const target: Record<PropertyKey, unknown> = {
      __nextly_hookRegistry: {},
      nextlyNotOne: 1,
      [Symbol.for("nextly/cache-components-off-warned")]: new Set(),
      [Symbol.for("nextly.mediaStorage")]: {},
      [Symbol.for("@next/cache-handlers-map")]: new Map(),
      // Not registered, so no other copy of a module could name it.
      [Symbol("nextly/local")]: 1,
    };
    // Defined to last the process: nothing can remove or replace it.
    Object.defineProperty(
      target,
      Symbol.for("nextly.storage.lastWriteFailure"),
      {
        value: {},
      }
    );
    expect(singletonKeys(target)).toEqual([
      "__nextly_hookRegistry",
      Symbol.for("nextly/cache-components-off-warned"),
      Symbol.for("nextly.mediaStorage"),
    ]);
  });

  it("names a symbol as code names it", () => {
    expect(
      singletonName(Symbol.for("nextly/cache-components-off-warned"))
    ).toBe('Symbol.for("nextly/cache-components-off-warned")');
    expect(singletonName("__nextly_hookRegistry")).toBe(
      "__nextly_hookRegistry"
    );
  });
});

describe("which changed singletons fail a file", () => {
  it("exempts exactly the loaded-dialect cache, the role version and the migration file reads", () => {
    expect([...RESTORED_QUIETLY]).toEqual([
      "__nextly_dialectTables",
      "__nextly_rbacEpoch",
      "__nextly_readUnchanged",
    ]);
  });

  it("does not fail a file for loading another dialect", () => {
    expect(failingSingletons([changed("__nextly_dialectTables")])).toEqual([]);
  });

  it("does not fail a file for refreshing the role version", () => {
    expect(
      failingSingletons([
        changed("__nextly_rbacEpoch"),
        changed("__nextly_rbacEpoch", "__nextly_rbacEpoch.readAt"),
      ])
    ).toEqual([]);
  });

  it("still fails a file for any other singleton it changed", () => {
    expect(
      failingSingletons([
        changed("__nextly_dialectTables"),
        changed("__nextly_isRegistered"),
        changed("__nextly_hookRegistry", "__nextly_hookRegistry.hooks"),
      ])
    ).toEqual(["__nextly_isRegistered", "__nextly_hookRegistry.hooks"]);
  });

  it("matches the exemption by whole name, not by prefix", () => {
    expect(
      failingSingletons([
        changed("__nextly_dialectTablesBackup"),
        changed("__nextly_dialect"),
        changed("__nextly_rbacEpochBackup"),
        changed("__nextly_rbacEpochBackup", "__nextly_rbacEpochBackup.readAt"),
      ])
    ).toEqual([
      "__nextly_dialectTablesBackup",
      "__nextly_dialect",
      "__nextly_rbacEpochBackup",
      "__nextly_rbacEpochBackup.readAt",
    ]);
  });
});
