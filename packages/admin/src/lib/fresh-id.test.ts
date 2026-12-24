/**
 * The admin's fresh ids are standard version 4 UUIDs in every context: the server keeps a new
 * field group instance's id only where it is a UUID, so an id of another shape made a site served
 * over plain HTTP, where `crypto.randomUUID` is missing, store each language's text apart.
 *
 * @module lib/fresh-id.test
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { freshId } from "./fresh-id";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const real = globalThis.crypto;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("freshId", () => {
  it("takes crypto.randomUUID where it exists", () => {
    const made = "0b6c6f5e-2f0a-4c43-9d3e-8f1a2b3c4d5e";
    vi.stubGlobal("crypto", {
      randomUUID: () => made,
      getRandomValues: real.getRandomValues.bind(real),
    });
    expect(freshId()).toBe(made);
  });

  it("makes a version 4 UUID from crypto.getRandomValues without a secure context", () => {
    // Outside a secure context a browser offers getRandomValues but not randomUUID.
    vi.stubGlobal("crypto", {
      getRandomValues: real.getRandomValues.bind(real),
    });
    const ids = Array.from({ length: 200 }, () => freshId());
    for (const id of ids) expect(id).toMatch(UUID_V4);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("sets the version and variant bits whatever the random bytes are", () => {
    for (const fill of [0x00, 0xff]) {
      vi.stubGlobal("crypto", {
        getRandomValues: (bytes: Uint8Array) => bytes.fill(fill),
      });
      expect(freshId()).toMatch(UUID_V4);
    }
  });

  it("still makes a version 4 UUID where there is no crypto at all", () => {
    vi.stubGlobal("crypto", undefined);
    expect(freshId()).toMatch(UUID_V4);
  });
});
