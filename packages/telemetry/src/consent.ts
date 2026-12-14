import { randomBytes } from "crypto";
import { writeFileSync } from "fs";

import Conf from "conf";

import { nextlySettingsFolder } from "./settings-folder.js";

export interface ConsentState {
  anonymousId: string; // 64 hex chars
  salt: string; // 32 hex chars
  enabled: boolean;
  /** When the first, unversioned notice was shown; null if it never was. */
  notifiedAt: number | null;
  /**
   * The highest notice version shown on this machine. Absent on a machine
   * that has seen at most the first, unversioned notice.
   */
  noticeVersion?: number;
}

interface Schema {
  telemetry: ConsentState;
}

export interface ConsentStore {
  load(): ConsentState;
  setEnabled(enabled: boolean): void;
  /** Records that the notice of `version` was shown on this machine. */
  markNoticeShown(version: number): void;
  reset(): void;
  writeRaw(raw: string): void; // test-only; simulates corruption
}

interface CreateConsentStoreOptions {
  /**
   * Override the config file directory. Production code omits this and the
   * file goes in the person's Nextly settings folder (`nextlySettingsFolder()`).
   * Tests pass a tmp dir so they stay hermetic.
   */
  cwd?: string;
}

function freshState(): ConsentState {
  return {
    anonymousId: randomBytes(32).toString("hex"),
    salt: randomBytes(16).toString("hex"),
    enabled: true,
    notifiedAt: null,
  };
}

function isValidState(value: unknown): value is ConsentState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<ConsentState>;
  return (
    typeof v.anonymousId === "string" &&
    typeof v.salt === "string" &&
    typeof v.enabled === "boolean" &&
    (v.notifiedAt === null || typeof v.notifiedAt === "number") &&
    (v.noticeVersion === undefined ||
      (Number.isInteger(v.noticeVersion) && v.noticeVersion >= 0))
  );
}

export function createConsentStore(
  opts: CreateConsentStoreOptions = {}
): ConsentStore {
  const conf = new Conf<Schema>({
    // The person's Nextly settings folder, which other settings share.
    cwd: opts.cwd || nextlySettingsFolder(),
    // Reset on malformed JSON instead of crashing. Matches Next.js / Astro behavior.
    clearInvalidConfig: true,
    defaults: { telemetry: freshState() },
  });

  function load(): ConsentState {
    const existing = conf.get("telemetry");
    if (!isValidState(existing)) {
      const fresh = freshState();
      conf.set("telemetry", fresh);
      return fresh;
    }
    return existing;
  }

  function setEnabled(enabled: boolean): void {
    const state = load();
    conf.set("telemetry", { ...state, enabled });
  }

  function markNoticeShown(version: number): void {
    const state = load();
    conf.set("telemetry", {
      ...state,
      // Kept beside the version so a release from before notice versions
      // still reads the notice as shown, and does not show its own again.
      notifiedAt: state.notifiedAt ?? Date.now(),
      noticeVersion: Math.max(version, state.noticeVersion ?? 0),
    });
  }

  function reset(): void {
    conf.set("telemetry", freshState());
  }

  function writeRaw(raw: string): void {
    // Test-only: simulates a corrupt config file so we can verify recovery.
    // `conf` exposes the underlying file path on the instance.
    const path = conf.path;
    writeFileSync(path, raw, "utf8");
  }

  return { load, setEnabled, markNoticeShown, reset, writeRaw };
}
