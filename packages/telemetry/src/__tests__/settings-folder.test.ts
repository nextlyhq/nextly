import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// The `settings-folder` entry exists so a caller can learn the folder without
// loading the usage-data client; `subpath-entries-built.test.ts` holds its
// built import graph to that.

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the settings-folder entry", () => {
  it("exports nothing but nextlySettingsFolder", async () => {
    const entry = await import("../settings-folder.js");
    expect(Object.keys(entry)).toEqual(["nextlySettingsFolder"]);
  });

  it("names the platform's config folder for nextly-nodejs", async () => {
    const { nextlySettingsFolder } = await import("../settings-folder.js");
    const base = join(homedir(), "nextly-settings-folder-test");
    // Read at each call, the home directory included, so the answer follows them.
    vi.stubEnv("HOME", join(base, "home"));
    vi.stubEnv("XDG_CONFIG_HOME", join(base, "xdg"));
    vi.stubEnv("APPDATA", join(base, "appdata"));

    const expected: Record<string, string> = {
      darwin: join(homedir(), "Library", "Preferences", "nextly-nodejs"),
      win32: join(base, "appdata", "nextly-nodejs", "Config"),
    };
    expect(nextlySettingsFolder()).toBe(
      expected[process.platform] ?? join(base, "xdg", "nextly-nodejs")
    );
  });

  // Every platform's base is moved, the home directory included, so the
  // store written here is the test's own wherever it runs.
  it("is the folder the consent store keeps its file in", async () => {
    const { nextlySettingsFolder } = await import("../settings-folder.js");
    const { createConsentStore } = await import("../consent.js");
    const base = mkdtempSync(join(tmpdir(), "nextly-settings-folder-"));
    try {
      vi.stubEnv("HOME", join(base, "home"));
      vi.stubEnv("USERPROFILE", join(base, "home"));
      vi.stubEnv("XDG_CONFIG_HOME", join(base, "xdg"));
      vi.stubEnv("APPDATA", join(base, "appdata"));

      createConsentStore().setEnabled(false);

      expect(readdirSync(nextlySettingsFolder())).toEqual(["config.json"]);
      expect(nextlySettingsFolder().startsWith(base)).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("answers an absolute folder when the environment names a relative one", async () => {
    const { nextlySettingsFolder } = await import("../settings-folder.js");
    // conf resolves its folder against the working directory; so does this.
    vi.stubEnv("XDG_CONFIG_HOME", join("relative", "xdg"));
    vi.stubEnv("APPDATA", join("relative", "appdata"));

    expect(isAbsolute(nextlySettingsFolder())).toBe(true);
  });
});
