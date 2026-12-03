/**
 * Where the command line keeps a person's sign-in to a live site.
 *
 * In the operating system's keychain (Keychain on macOS, Credential Manager
 * on Windows, the Secret Service on Linux), one entry per site, keyed by the
 * site's sign-in issuer. Where there is none, as in a Linux container, in a
 * file only the person can read, in their own Nextly settings folder, and
 * the caller prints the warning this returns. Never inside the project, so a
 * sign-in can't be committed or copied with it.
 *
 * The keychain binding is a native module, loaded here and only here, when a
 * store is opened: a system without its prebuilt binary, or with a broken
 * one, still starts every command and falls back to the file.
 *
 * Nothing here prints a token. Where one must be named, {@link tokenHint}
 * shows its last four characters.
 *
 * @module cli/keychain
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

import { NextlyError } from "../../errors/nextly-error";
import { signInFileDamaged } from "../errors/areas/sign-in";
import { readPrivateFile, writePrivateFile } from "../local-settings";

import { withSignInFileLock } from "./renewal-lock";

/** One site's sign-in, as the command line keeps it. */
export interface StoredSignIn {
  /** The site's address, as the person signed in to it. */
  site: string;
  /** The site's sign-in issuer, which the entry is keyed by. */
  issuer: string;
  credentialId: string;
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  signInEndsAt: string;
}

/** Where sign-ins are kept, and how to read, write and remove one. */
export interface SignInStore {
  readonly kind: "keychain" | "file";
  /** Where they are, to name to the person. */
  readonly location: string;
  read(issuer: string): Promise<StoredSignIn | null>;
  write(signIn: StoredSignIn): Promise<void>;
  /** True when there was a sign-in to remove. */
  remove(issuer: string): Promise<boolean>;
}

/** The part of the keychain binding this module uses. */
export interface KeychainBinding {
  AsyncEntry: new (
    service: string,
    account: string,
    options?: { linux?: { store?: "secret-service" | "keyutils" } }
  ) => {
    getPassword(): Promise<string | null>;
    setPassword(value: string): Promise<void>;
    deletePassword(): Promise<boolean>;
  };
}

/** The keychain service every site's entry is kept under. */
const KEYCHAIN_SERVICE = "nextly";

/** The fallback file's name in the settings folder. */
const FALLBACK_FILE = "cli-sign-ins.json";

/**
 * On Linux, the Secret Service only. The kernel keyring the binding would
 * otherwise fall back to forgets everything at reboot, so a sign-in kept
 * there would vanish without a word; a system without the Secret Service
 * gets the file and the warning instead.
 */
const ENTRY_OPTIONS = { linux: { store: "secret-service" as const } };

/** A token named without being shown: its last four characters. */
export function tokenHint(token: string): string {
  return token.length > 8 ? `…${token.slice(-4)}` : "…";
}

/** Load the binding the way production does: a dynamic import, only here. */
async function loadKeychainBinding(): Promise<KeychainBinding> {
  return await import("@napi-rs/keyring");
}

/**
 * Whether the keychain can be reached: one read of an entry nobody writes.
 * A keychain that is there answers null; one that can't be reached throws.
 */
async function keychainAnswers(binding: KeychainBinding): Promise<boolean> {
  try {
    await new binding.AsyncEntry(
      KEYCHAIN_SERVICE,
      "reachable",
      ENTRY_OPTIONS
    ).getPassword();
    return true;
  } catch {
    return false;
  }
}

function keychainStore(binding: KeychainBinding): SignInStore {
  const entry = (issuer: string) =>
    new binding.AsyncEntry(KEYCHAIN_SERVICE, issuer, ENTRY_OPTIONS);
  return {
    kind: "keychain",
    location: "the system keychain",
    async read(issuer) {
      const value = await entry(issuer).getPassword();
      return value === null ? null : parseSignIn(value);
    },
    async write(signIn) {
      await entry(signIn.issuer).setPassword(JSON.stringify(signIn));
    },
    async remove(issuer) {
      return entry(issuer).deletePassword();
    },
  };
}

/** A stored sign-in read back, or null when it isn't one. */
function parseSignIn(value: string): StoredSignIn | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return isStoredSignIn(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isStoredSignIn(value: unknown): value is StoredSignIn {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return [
    "site",
    "issuer",
    "credentialId",
    "accessToken",
    "accessTokenExpiresAt",
    "refreshToken",
    "signInEndsAt",
  ].every(key => typeof record[key] === "string");
}

/**
 * The fallback: one file, a map of issuer to sign-in, kept as a private
 * file of the person's settings folder (`cli/local-settings`), which owns
 * how such a file is made private and written whole.
 */
function fileStore(folder: string): SignInStore {
  const file = join(folder, FALLBACK_FILE);
  async function readAll(): Promise<Record<string, StoredSignIn>> {
    const text = await readPrivateFile(file);
    if (text === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // The parser's own message quotes the start of what it could not read,
      // which here is a token, so it is neither kept as the cause nor shown:
      // the error names the file and what to do, and nothing of its content.
      throw signInFileDamaged(file);
    }
    // A file of the wrong shape is refused as damaged too: read as no
    // sign-in, its sign-ins would be missed and then written over.
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw signInFileDamaged(file);
    }
    const all: Record<string, StoredSignIn> = {};
    for (const [issuer, value] of Object.entries(parsed)) {
      if (!isStoredSignIn(value)) throw signInFileDamaged(file);
      all[issuer] = value;
    }
    return all;
  }

  async function writeAll(all: Record<string, StoredSignIn>): Promise<void> {
    await writePrivateFile(file, JSON.stringify(all));
  }

  return {
    kind: "file",
    location: file,
    async read(issuer) {
      return (await readAll())[issuer] ?? null;
    },
    // Each change reads the whole file and writes it back, under the
    // file's lock, so two commands changing it at once never write back a
    // copy without the other's change.
    async write(signIn) {
      await withSignInFileLock(folder, async () => {
        const all = await readAll();
        all[signIn.issuer] = signIn;
        await writeAll(all);
      });
    },
    async remove(issuer) {
      return withSignInFileLock(folder, async () => {
        const all = await readAll();
        if (!(issuer in all)) return false;
        delete all[issuer];
        await writeAll(all);
        return true;
      });
    },
  };
}

/**
 * The keychain, with the file the command line fell back to while it did
 * not answer. A sign-in kept in the file then is still found, renewed and
 * signed out once the keychain answers: read from the keychain first and
 * the file after, removed from both, and moved into the keychain, out of
 * the file, the next time it is written.
 */
function keychainWithFile(
  keychain: SignInStore,
  file: SignInStore
): SignInStore {
  return {
    kind: "keychain",
    location: keychain.location,
    async read(issuer) {
      return (await keychain.read(issuer)) ?? (await file.read(issuer));
    },
    async write(signIn) {
      await keychain.write(signIn);
      await file.remove(signIn.issuer);
    },
    async remove(issuer) {
      const fromKeychain = await keychain.remove(issuer);
      const fromFile = await file.remove(issuer);
      return fromKeychain || fromFile;
    },
  };
}

/** Whether `folder` is `parent` or inside it. */
function insideFolder(folder: string, parent: string): boolean {
  const path = relative(parent, folder);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

/**
 * The project the command runs in: the nearest folder from `cwd` up that
 * holds a package.json, looking no higher than below the home folder. Null
 * when there is none: a command run from the home folder, from a folder
 * above it, or from one such as ~/.config, runs in no project.
 */
async function projectRoot(cwd: string, home: string): Promise<string | null> {
  let folder = cwd;
  while (!insideFolder(home, folder)) {
    try {
      if ((await stat(join(folder, "package.json"))).isFile()) return folder;
    } catch {
      // No package.json here: look in the folder above.
    }
    const above = dirname(folder);
    if (above === folder) return null;
    folder = above;
  }
  return null;
}

/**
 * Open the place sign-ins are kept: the keychain when it answers, else the
 * file, with the warning to print. Refuses a settings folder inside the
 * project the command runs in, so the fallback can never write a sign-in
 * where it could be committed.
 *
 * The settings folder lives under the home folder on every system, so the
 * home folder and every folder above it always hold it: none of them is a
 * project. A project is the nearest folder with a package.json below the
 * home folder, which a command run from ~/.config, say, has none of.
 */
export async function openSignInStore(deps: {
  settingsFolder: string;
  projectFolder: string;
  homeFolder?: string;
  loadBinding?: () => Promise<KeychainBinding>;
}): Promise<{ store: SignInStore; warning: string | null }> {
  const project = await projectRoot(
    deps.projectFolder,
    deps.homeFolder ?? homedir()
  );
  if (project !== null && insideFolder(deps.settingsFolder, project)) {
    throw NextlyError.internal({
      logContext: {
        reason: "sign-in-store-inside-the-project",
        remedy:
          "The settings folder for sign-ins is inside the project, where a sign-in could be committed.",
      },
    });
  }
  let binding: KeychainBinding | null = null;
  try {
    binding = await (deps.loadBinding ?? loadKeychainBinding)();
  } catch {
    binding = null;
  }
  if (binding && (await keychainAnswers(binding))) {
    return {
      store: keychainWithFile(
        keychainStore(binding),
        fileStore(deps.settingsFolder)
      ),
      warning: null,
    };
  }
  const store = fileStore(deps.settingsFolder);
  return {
    store,
    warning:
      `No system keychain was found, so your sign-in is kept in ${store.location}, ` +
      "a file only you can read.",
  };
}
