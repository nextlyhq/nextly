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
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import { NextlyError } from "../../errors/nextly-error";
import { signInFileDamaged } from "../errors/areas/sign-in";
import { readPrivateFile, writePrivateFile } from "../local-settings";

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
    const all: Record<string, StoredSignIn> = {};
    if (typeof parsed === "object" && parsed !== null) {
      for (const [issuer, value] of Object.entries(parsed)) {
        if (isStoredSignIn(value)) all[issuer] = value;
      }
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
    async write(signIn) {
      const all = await readAll();
      all[signIn.issuer] = signIn;
      await writeAll(all);
    },
    async remove(issuer) {
      const all = await readAll();
      if (!(issuer in all)) return false;
      delete all[issuer];
      await writeAll(all);
      return true;
    },
  };
}

/** Whether `folder` is `parent` or inside it. */
function insideFolder(folder: string, parent: string): boolean {
  const path = relative(parent, folder);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

/**
 * Open the place sign-ins are kept: the keychain when it answers, else the
 * file, with the warning to print. Refuses a settings folder inside the
 * project, so the fallback can never write a sign-in where it could be
 * committed.
 *
 * The folder a command runs from is a project only when it is below the home
 * folder: the settings folder lives under the home folder on every system,
 * so a command run from the home folder itself, or from a folder above it,
 * always has the settings folder "inside" it, and is not refused for that.
 */
export async function openSignInStore(deps: {
  settingsFolder: string;
  projectFolder: string;
  homeFolder?: string;
  loadBinding?: () => Promise<KeychainBinding>;
}): Promise<{ store: SignInStore; warning: string | null }> {
  const home = deps.homeFolder ?? homedir();
  if (
    !insideFolder(home, deps.projectFolder) &&
    insideFolder(deps.settingsFolder, deps.projectFolder)
  ) {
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
    return { store: keychainStore(binding), warning: null };
  }
  const store = fileStore(deps.settingsFolder);
  return {
    store,
    warning:
      `No system keychain was found, so your sign-in is kept in ${store.location}, ` +
      "a file only you can read.",
  };
}
