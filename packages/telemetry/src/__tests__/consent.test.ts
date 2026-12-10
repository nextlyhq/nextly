import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { createConsentStore } from "../consent.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "nextly-telemetry-test-"));
});
afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("createConsentStore", () => {
  it("creates a new state with default enabled=true on first load", () => {
    const store = createConsentStore({ cwd: tempDir });
    const state = store.load();
    expect(state.enabled).toBe(true);
    expect(state.notifiedAt).toBeNull();
    expect(state.anonymousId).toMatch(/^[0-9a-f]{64}$/);
    expect(state.salt).toMatch(/^[0-9a-f]{32}$/);
  });

  it("returns the same anonymousId on subsequent loads", () => {
    const store = createConsentStore({ cwd: tempDir });
    const a = store.load();
    const b = store.load();
    expect(a.anonymousId).toBe(b.anonymousId);
    expect(a.salt).toBe(b.salt);
  });

  it("persists enabled=false after setEnabled(false)", () => {
    const store = createConsentStore({ cwd: tempDir });
    store.load();
    store.setEnabled(false);
    const fresh = createConsentStore({ cwd: tempDir });
    expect(fresh.load().enabled).toBe(false);
  });

  it("persists the notice version shown, and when, after markNoticeShown()", () => {
    const store = createConsentStore({ cwd: tempDir });
    store.load();
    store.markNoticeShown(2);
    const fresh = createConsentStore({ cwd: tempDir }).load();
    expect(fresh.noticeVersion).toBe(2);
    // Read by releases from before notice versions as "the notice was shown".
    expect(typeof fresh.notifiedAt).toBe("number");
  });

  it("never lowers the notice version shown", () => {
    const store = createConsentStore({ cwd: tempDir });
    store.markNoticeShown(3);
    store.markNoticeShown(2);
    expect(store.load().noticeVersion).toBe(3);
  });

  it("reset() clears the notice and rotates anonymousId", () => {
    const store = createConsentStore({ cwd: tempDir });
    const before = store.load();
    store.markNoticeShown(2);
    store.reset();
    const after = store.load();
    expect(after.notifiedAt).toBeNull();
    expect(after.noticeVersion).toBeUndefined();
    expect(after.anonymousId).not.toBe(before.anonymousId);
    expect(after.enabled).toBe(true);
  });

  it("survives a corrupt config file by recreating it", () => {
    const store = createConsentStore({ cwd: tempDir });
    store.load();
    store.writeRaw("{ this is not json");
    const state = store.load();
    expect(state.enabled).toBe(true);
    expect(state.anonymousId).toMatch(/^[0-9a-f]{64}$/);
  });
});
