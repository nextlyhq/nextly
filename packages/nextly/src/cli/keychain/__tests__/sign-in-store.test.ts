/**
 * Where the command line keeps a sign-in: the system keychain, keyed by the
 * site's sign-in issuer; without one, a file only the person can read in
 * their own settings folder, with a warning. Never inside the project.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  openSignInStore,
  tokenHint,
  type KeychainBinding,
  type StoredSignIn,
} from "../index";

const signIn: StoredSignIn = {
  site: "https://site.example",
  issuer: "https://site.example",
  credentialId: "ncc_0123456789abcdef0123456789abcdef",
  accessToken: "header.payload.signature-of-the-access-token",
  accessTokenExpiresAt: "2026-11-27T10:15:00.000Z",
  refreshToken: "nxcli_ncc_0123456789abcdef0123456789abcdef.0.random.tag",
  signInEndsAt: "2027-02-25T10:00:00.000Z",
};

/** A keychain held in memory, recording how each entry was opened. */
function memoryKeychain() {
  const items = new Map<string, string>();
  const opened: Array<{ service: string; account: string; options: unknown }> =
    [];
  const binding: KeychainBinding = {
    AsyncEntry: class {
      private readonly key: string;
      constructor(service: string, account: string, options?: unknown) {
        opened.push({ service, account, options });
        this.key = `${service}\u0000${account}`;
      }
      async getPassword() {
        return items.get(this.key) ?? null;
      }
      async setPassword(value: string) {
        items.set(this.key, value);
      }
      async deletePassword() {
        return items.delete(this.key);
      }
    },
  };
  return { items, opened, binding };
}

let home: string;
let project: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-settings-"));
  project = mkdtempSync(join(tmpdir(), "nextly-project-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe("with a system keychain", () => {
  it("keeps the sign-in there, keyed by the site's sign-in issuer, and writes no file", async () => {
    const keychain = memoryKeychain();
    const { store, warning } = await openSignInStore({
      loadBinding: async () => keychain.binding,
      settingsFolder: home,
      projectFolder: project,
    });

    expect(store.kind).toBe("keychain");
    expect(warning).toBeNull();
    await store.write(signIn);
    expect(await store.read("https://site.example")).toEqual(signIn);
    expect(keychain.opened.at(-1)).toMatchObject({
      service: "nextly",
      account: "https://site.example",
    });
    expect(() => statSync(join(home, "cli-sign-ins.json"))).toThrow();

    expect(await store.remove("https://site.example")).toBe(true);
    expect(await store.read("https://site.example")).toBeNull();
  });

  it("finds and removes a sign-in kept in the file while the keychain did not answer, once it does", async () => {
    const noKeychain = await openSignInStore({
      loadBinding: async () => {
        throw new Error("no binding");
      },
      settingsFolder: home,
      projectFolder: project,
    });
    await noKeychain.store.write(signIn);
    const keychain = memoryKeychain();
    const { store } = await openSignInStore({
      loadBinding: async () => keychain.binding,
      settingsFolder: home,
      projectFolder: project,
    });
    expect(await store.read(signIn.issuer)).toEqual(signIn);
    expect(await store.remove(signIn.issuer)).toBe(true);
    expect(await store.read(signIn.issuer)).toBeNull();
    expect(await noKeychain.store.read(signIn.issuer)).toBeNull();
  });

  it("moves a sign-in out of the file when it is next written to the keychain", async () => {
    const noKeychain = await openSignInStore({
      loadBinding: async () => {
        throw new Error("no binding");
      },
      settingsFolder: home,
      projectFolder: project,
    });
    await noKeychain.store.write(signIn);
    const keychain = memoryKeychain();
    const { store } = await openSignInStore({
      loadBinding: async () => keychain.binding,
      settingsFolder: home,
      projectFolder: project,
    });
    const renewed = { ...signIn, refreshToken: `${signIn.refreshToken}.next` };
    await store.write(renewed);
    expect(await store.read(signIn.issuer)).toEqual(renewed);
    expect(await noKeychain.store.read(signIn.issuer)).toBeNull();
  });

  /** A sign-in kept in the keychain, then another kept in the file during an outage. */
  async function keptInBoth() {
    const keychain = memoryKeychain();
    const both = await openSignInStore({
      loadBinding: async () => keychain.binding,
      settingsFolder: home,
      projectFolder: project,
    });
    const inKeychain = signIn;
    await both.store.replace(inKeychain);
    const noKeychain = await openSignInStore({
      loadBinding: async () => {
        throw new Error("no binding");
      },
      settingsFolder: home,
      projectFolder: project,
    });
    const inFile: StoredSignIn = {
      ...signIn,
      credentialId: "ncc_ffffffffffffffffffffffffffffffff",
      refreshToken: "nxcli_ncc_ffffffffffffffffffffffffffffffff.0.later.tag",
      signInEndsAt: "2027-03-01T10:00:00.000Z",
    };
    await noKeychain.store.write(inFile);
    return {
      store: both.store,
      file: noKeychain.store,
      keychain,
      inKeychain,
      inFile,
    };
  }

  it("shows both sign-ins kept for a site, the keychain's and the file's, and reads the newer", async () => {
    const { store, inKeychain, inFile } = await keptInBoth();
    expect(
      (await store.readEach(signIn.issuer)).map(kept => kept.credentialId)
    ).toEqual([inKeychain.credentialId, inFile.credentialId]);
    expect(await store.read(signIn.issuer)).toEqual(inFile);
  });

  it("never writes a renewal over a different sign-in in the keychain", async () => {
    // Renewing the file's sign-in must not replace the keychain's, which
    // would then be kept nowhere.
    const { store, file, inKeychain, inFile } = await keptInBoth();
    const renewed = { ...inFile, refreshToken: `${inFile.refreshToken}.next` };
    await store.write(renewed);
    expect(
      (await store.readEach(signIn.issuer)).map(kept => kept.refreshToken)
    ).toEqual([inKeychain.refreshToken, renewed.refreshToken]);
    expect(await file.read(signIn.issuer)).toEqual(renewed);
  });

  it("replaces every sign-in kept for a site with a new one, in the keychain", async () => {
    const { store, file } = await keptInBoth();
    const replacing = {
      ...signIn,
      credentialId: "ncc_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    };
    await store.replace(replacing);
    expect(await store.readEach(signIn.issuer)).toEqual([replacing]);
    expect(await file.read(signIn.issuer)).toBeNull();
  });

  it.each([
    ["text that is not JSON", "QQQQ-not-a-sign-in"],
    ["a sign-in missing its tokens", '{"site":"https://site.example"}'],
  ])(
    "refuses a keychain entry holding %s, rather than reading it as no sign-in",
    async (_case, content) => {
      const keychain = memoryKeychain();
      keychain.items.set(`nextly\u0000${signIn.issuer}`, content);
      const { store } = await openSignInStore({
        loadBinding: async () => keychain.binding,
        settingsFolder: home,
        projectFolder: project,
      });
      let refusal: unknown;
      try {
        await store.read(signIn.issuer);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toMatchObject({ code: "SIGN_IN_KEYCHAIN_DAMAGED" });
      expect(JSON.stringify(refusal)).not.toContain("QQQQ");
      expect(String((refusal as Error).message)).not.toContain("QQQQ");
    }
  );

  it("asks Linux for its Secret Service, never the kernel keyring that forgets at reboot", async () => {
    const keychain = memoryKeychain();
    await openSignInStore({
      loadBinding: async () => keychain.binding,
      settingsFolder: home,
      projectFolder: project,
    });
    expect(keychain.opened[0]?.options).toEqual({
      linux: { store: "secret-service" },
    });
  });
});

describe("without a system keychain", () => {
  const cases: Array<[string, () => Promise<KeychainBinding>]> = [
    [
      "the binding will not load (no prebuilt binary for this system)",
      async () => {
        throw new Error("Cannot find module '@napi-rs/keyring-linux-x64-gnu'");
      },
    ],
    [
      "the keychain cannot be reached (a Linux container with no Secret Service)",
      async () => ({
        AsyncEntry: class {
          async getPassword(): Promise<string | null> {
            throw new Error("Platform secure storage failure");
          }
          async setPassword() {}
          async deletePassword() {
            return false;
          }
        },
      }),
    ],
  ];

  it.each(cases)(
    "when %s, keeps it in a file only the person can read, and warns where",
    async (_case, loadBinding) => {
      const { store, warning } = await openSignInStore({
        loadBinding,
        settingsFolder: home,
        projectFolder: project,
      });

      expect(store.kind).toBe("file");
      const file = join(home, "cli-sign-ins.json");
      expect(store.location).toBe(file);
      expect(warning).toContain(file);
      expect(warning).toMatch(/no system keychain/i);

      await store.write(signIn);
      // Checked before any read, which would tighten a wider file itself.
      if (process.platform !== "win32") {
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(statSync(home).mode & 0o077).toBe(0);
      }
      expect(await store.read("https://site.example")).toEqual(signIn);
      expect(await store.remove("https://site.example")).toBe(true);
      expect(await store.read("https://site.example")).toBeNull();
    }
  );

  it("keeps each site's sign-in apart in the file", async () => {
    const { store } = await openSignInStore({
      loadBinding: async () => {
        throw new Error("no binding");
      },
      settingsFolder: home,
      projectFolder: project,
    });
    const other = {
      ...signIn,
      site: "https://other.example",
      issuer: "https://other.example",
    };
    await store.write(signIn);
    await store.write(other);
    await store.remove("https://site.example");

    expect(await store.read("https://other.example")).toEqual(other);
    expect(JSON.parse(readFileSync(store.location, "utf8"))).not.toHaveProperty(
      ["https://site.example"]
    );
  });

  it("keeps every site's sign-in when several commands change the file at once", async () => {
    // Each command opens its own store, as separate processes would; each
    // reads the file, changes its own site and writes the whole file back.
    const sites = Array.from({ length: 8 }, (_, i) => `https://s${i}.example`);
    const stores = await Promise.all(
      sites.map(() =>
        openSignInStore({
          loadBinding: async () => {
            throw new Error("no binding");
          },
          settingsFolder: home,
          projectFolder: project,
        })
      )
    );
    await Promise.all(
      stores.map(({ store }, i) =>
        store.write({ ...signIn, site: sites[i], issuer: sites[i] })
      )
    );
    const [first] = stores;
    for (const site of sites) {
      expect(await first?.store.read(site)).toMatchObject({ issuer: site });
    }
  });

  it.each([
    ["a list where the sites should be", "[]"],
    [
      "a site whose sign-in lacks its tokens",
      '{"https://site.example":{"site":1}}',
    ],
    ["nothing but a number", "42"],
  ])(
    "refuses a file holding %s, rather than reading it as no sign-in and writing over it",
    async (_case, content) => {
      const { store } = await openSignInStore({
        loadBinding: async () => {
          throw new Error("no binding");
        },
        settingsFolder: home,
        projectFolder: project,
      });
      writeFileSync(store.location, content, { mode: 0o600 });
      await expect(store.read(signIn.issuer)).rejects.toMatchObject({
        code: "SIGN_IN_FILE_DAMAGED",
      });
      await expect(store.write(signIn)).rejects.toMatchObject({
        code: "SIGN_IN_FILE_DAMAGED",
      });
      expect(readFileSync(store.location, "utf8")).toBe(content);
    }
  );

  it("writes a file only the person can read even over one a stopped write left", async () => {
    if (process.platform === "win32") return;
    const { store } = await openSignInStore({
      loadBinding: async () => {
        throw new Error("no binding");
      },
      settingsFolder: home,
      projectFolder: project,
    });
    // The half-written file a crash would leave, readable by anyone.
    writeFileSync(`${store.location}.${process.pid}.next`, "{}", {
      mode: 0o644,
    });

    await store.write(signIn);

    expect(statSync(store.location).mode & 0o777).toBe(0o600);
  });

  it("tightens a file someone else could read before reading it", async () => {
    if (process.platform === "win32") return;
    const { store } = await openSignInStore({
      loadBinding: async () => {
        throw new Error("no binding");
      },
      settingsFolder: home,
      projectFolder: project,
    });
    await store.write(signIn);
    const { chmodSync } = await import("node:fs");
    chmodSync(store.location, 0o644);

    expect(await store.read("https://site.example")).toEqual(signIn);
    expect(statSync(store.location).mode & 0o777).toBe(0o600);
  });
});

describe("the project folder", () => {
  it("never holds the file, even when the settings folder is inside it", async () => {
    writeFileSync(join(project, "package.json"), "{}");
    await expect(
      openSignInStore({
        loadBinding: async () => {
          throw new Error("no binding");
        },
        settingsFolder: join(project, ".nextly"),
        projectFolder: project,
      })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-store-inside-the-project" },
    });
  });

  it("never holds it in a folder of the project whose name starts with two dots", async () => {
    // A child named "..nextly" is inside the project, though its path from
    // the project, "..nextly", starts as a way out of it ("../") does.
    writeFileSync(join(project, "package.json"), "{}");
    await expect(
      openSignInStore({
        loadBinding: async () => {
          throw new Error("no binding");
        },
        settingsFolder: join(project, "..nextly"),
        projectFolder: project,
      })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-store-inside-the-project" },
    });
  });

  it("never holds it in a project inside the home folder either", async () => {
    const inHome = join(home, "code", "site");
    mkdirSync(inHome, { recursive: true });
    writeFileSync(join(inHome, "package.json"), "{}");
    await expect(
      openSignInStore({
        loadBinding: async () => {
          throw new Error("no binding");
        },
        settingsFolder: join(inHome, ".nextly"),
        projectFolder: inHome,
        homeFolder: home,
      })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-store-inside-the-project" },
    });
  });

  it.each([
    ["the settings folder itself", false],
    ["a folder above the settings folder", true],
  ])(
    "never holds it in a project that %s links into",
    async (_case, linkAbove) => {
      // Managed dotfiles: ~/.config, or ~/.config/nextly, is a link into a
      // project's folder. By its path the settings folder is outside the
      // project; where it really is, it is inside it.
      const dotfiles = join(home, "code", "dotfiles");
      mkdirSync(dotfiles, { recursive: true });
      writeFileSync(join(dotfiles, "package.json"), "{}");
      const config = join(home, ".config");
      if (linkAbove) {
        mkdirSync(join(dotfiles, "config", "nextly"), { recursive: true });
        symlinkSync(join(dotfiles, "config"), config);
      } else {
        mkdirSync(config, { recursive: true });
        mkdirSync(join(dotfiles, "nextly"), { recursive: true });
        symlinkSync(join(dotfiles, "nextly"), join(config, "nextly"));
      }
      await expect(
        openSignInStore({
          loadBinding: async () => {
            throw new Error("no binding");
          },
          settingsFolder: join(config, "nextly"),
          projectFolder: dotfiles,
          homeFolder: home,
        })
      ).rejects.toMatchObject({
        logContext: { reason: "sign-in-store-inside-the-project" },
      });
    }
  );

  it("never holds it in a project right inside the home folder", async () => {
    // ~/site: the home folder is the project's own parent, its path from
    // the project exactly "..", which is outside it.
    const inHome = join(home, "site");
    mkdirSync(inHome, { recursive: true });
    writeFileSync(join(inHome, "package.json"), "{}");
    await expect(
      openSignInStore({
        loadBinding: async () => {
          throw new Error("no binding");
        },
        settingsFolder: join(inHome, ".nextly"),
        projectFolder: inHome,
        homeFolder: home,
      })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-store-inside-the-project" },
    });
  });

  it("never holds it in a project the command runs from a folder of", async () => {
    // Run from the project's src folder: the project is the nearest folder
    // above it with a package.json.
    const inHome = join(home, "code", "site");
    mkdirSync(join(inHome, "src"), { recursive: true });
    writeFileSync(join(inHome, "package.json"), "{}");
    await expect(
      openSignInStore({
        loadBinding: async () => {
          throw new Error("no binding");
        },
        settingsFolder: join(inHome, ".nextly"),
        projectFolder: join(inHome, "src"),
        homeFolder: home,
      })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-store-inside-the-project" },
    });
  });

  it("opens normally when run from a folder that holds the settings folder but is no project", async () => {
    // ~/.config, say: below the home folder, above the settings folder,
    // and with no package.json anywhere between it and the home folder.
    const config = join(home, ".config");
    mkdirSync(config, { recursive: true });
    const { store } = await openSignInStore({
      loadBinding: async () => {
        throw new Error("no binding");
      },
      settingsFolder: join(config, "nextly"),
      projectFolder: config,
      homeFolder: home,
    });
    expect(store.kind).toBe("file");
  });

  // The settings folder is under the home folder on every system, so a
  // command run from the home folder, or from a folder above it, has the
  // settings folder "inside" where it runs: that is not a project.
  it.each([
    ["the home folder", () => home],
    ["a folder above the home folder", () => dirname(home)],
  ])(
    "opens normally when run from %s, with or without a keychain",
    async (_case, runFrom) => {
      const settingsFolder = join(home, ".config", "nextly");
      const withoutKeychain = await openSignInStore({
        loadBinding: async () => {
          throw new Error("no binding");
        },
        settingsFolder,
        projectFolder: runFrom(),
        homeFolder: home,
      });
      expect(withoutKeychain.store.kind).toBe("file");
      await withoutKeychain.store.write(signIn);
      expect(await withoutKeychain.store.read(signIn.issuer)).toEqual(signIn);
      const withKeychain = await openSignInStore({
        loadBinding: async () => memoryKeychain().binding,
        settingsFolder,
        projectFolder: runFrom(),
        homeFolder: home,
      });
      expect(withKeychain.store.kind).toBe("keychain");
    }
  );
});

describe("naming a token", () => {
  it("shows only its last four characters", () => {
    expect(tokenHint(signIn.refreshToken)).toBe(
      `…${signIn.refreshToken.slice(-4)}`
    );
    expect(tokenHint(signIn.refreshToken)).not.toContain(
      signIn.refreshToken.slice(0, -4)
    );
  });

  it("shows nothing of a token too short to hide", () => {
    expect(tokenHint("abcd")).toBe("…");
  });
});
