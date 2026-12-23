/**
 * The media storage a request reaches is the one the boot set up, whichever
 * copy of the storage module the request runs in.
 *
 * A bundler can load `storage.ts` more than once in one process: an app's
 * instrumentation and its routes are separate entries, and a workspace that
 * compiles Nextly's source beside its built output holds two copies more.
 * The boot initializes storage in one copy. A route served by another found
 * the services already registered, so it never initialized its own, and its
 * `getMediaStorage()` answered an empty storage that knew no private
 * collection: every private file route refused with a configuration error.
 * Each copy here comes from `vi.resetModules()`, which evaluates the module
 * again as a second bundle entry would.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../di/container";

type StorageModule = typeof import("../storage");

async function freshCopy(): Promise<StorageModule> {
  vi.resetModules();
  return import("../storage");
}

/** The flag `registerServices()` sets on `globalThis` once it has finished. */
const registration = globalThis as { __nextly_isRegistered?: boolean };

afterEach(async () => {
  (await freshCopy()).resetMediaStorage();
  container.clear();
  delete registration.__nextly_isRegistered;
  vi.restoreAllMocks();
});

describe("the media storage another copy of the module reaches", () => {
  it("is the storage the boot initialized, with its private collections", async () => {
    const booted = await freshCopy();
    const storage = booted.initializeMediaStorage({
      privateCollections: ["contracts"],
    });
    const other = await freshCopy();

    // Two copies really: a check that ran in one copy would prove nothing.
    expect(other.getMediaStorage).not.toBe(booted.getMediaStorage);
    expect(other.getMediaStorage()).toBe(storage);
    expect(other.getMediaStorage().isPrivateCollection("contracts")).toBe(true);
  });

  it("is the storage a later initialization set up, from every copy", async () => {
    const booted = await freshCopy();
    booted.initializeMediaStorage({ privateCollections: ["contracts"] });
    const other = await freshCopy();
    const replaced = other.initializeMediaStorage({
      privateCollections: ["invoices"],
    });

    expect(booted.getMediaStorage()).toBe(replaced);
    expect(booted.getMediaStorage().isPrivateCollection("invoices")).toBe(true);
    expect(booted.getMediaStorage().isPrivateCollection("contracts")).toBe(
      false
    );
  });

  it("follows a reset and a new initialization after the boot registered its storage", async () => {
    const booted = await freshCopy();
    const first = booted.initializeMediaStorage({
      privateCollections: ["contracts"],
    });
    // As the boot does: the instance it initialized, registered for plugins.
    container.registerSingleton("mediaStorage", () => first);
    const other = await freshCopy();
    other.resetMediaStorage();
    const second = other.initializeMediaStorage({
      privateCollections: ["invoices"],
    });

    expect(booted.getMediaStorage()).toBe(second);
    expect(other.getMediaStorage()).toBe(second);
  });

  it("forgets the storage once reset, from every copy", async () => {
    const booted = await freshCopy();
    const storage = booted.initializeMediaStorage({
      privateCollections: ["contracts"],
    });
    const other = await freshCopy();
    other.resetMediaStorage();

    expect(booted.getMediaStorage()).not.toBe(storage);
    expect(booted.getMediaStorage().isPrivateCollection("contracts")).toBe(
      false
    );
  });
});

describe("a storage asked for after the boot registered none", () => {
  it("is still answered, and the log says the boot set no storage up", async () => {
    registration.__nextly_isRegistered = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const copy = await freshCopy();

    expect(copy.getMediaStorage()).toBeInstanceOf(copy.MediaStorage);
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining("no media storage was set up")
    );
  });

  it("logs nothing before the boot, when an empty storage is the expected answer", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const copy = await freshCopy();

    copy.getMediaStorage();
    expect(errors).not.toHaveBeenCalled();
  });
});
