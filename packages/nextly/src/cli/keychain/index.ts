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
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import { NextlyError } from "../../errors/nextly-error";
import {
  signInFileDamaged,
  signInKeychainDamaged,
} from "../errors/areas/sign-in";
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
  /**
   * The agent passes made from this sign-in, by agent, kept beside it so an agent's next runs use
   * the same pass and count as one session. Read only through `door-client/agent-pass`, which
   * drops an entry it cannot read; renewing the sign-in keeps them, and signing out removes them
   * with it.
   */
  agentPasses?: Readonly<Record<string, unknown>>;
}

/** Where sign-ins are kept, and how to read, write and remove one. */
export interface SignInStore {
  readonly kind: "keychain" | "file";
  /** Where they are, to name to the person. */
  readonly location: string;
  /** The site's sign-in: the newest, where more than one is kept. */
  read(issuer: string): Promise<StoredSignIn | null>;
  /**
   * Every sign-in kept for the site. Usually one; two after a keychain
   * outage, one in the keychain and one kept in the file meanwhile. Signing
   * out, or replacing, acts on each.
   */
  readEach(issuer: string): Promise<StoredSignIn[]>;
  /**
   * Keep a renewed sign-in, never over a different one kept elsewhere for
   * the site, which would then be kept nowhere.
   */
  write(signIn: StoredSignIn): Promise<void>;
  /** Keep a new sign-in as the site's only one, clearing every other. */
  replace(signIn: StoredSignIn): Promise<void>;
  /** True when there was a sign-in to remove. */
  remove(issuer: string): Promise<boolean>;
  /**
   * Remove `signIn`'s copy, and only while it is still kept: a sign-in kept
   * for the site since (by another login) is left alone.
   */
  forget(signIn: StoredSignIn): Promise<void>;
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
  async function read(issuer: string): Promise<StoredSignIn | null> {
    const value = await entry(issuer).getPassword();
    if (value === null) return null;
    // An entry that is there but cannot be read is refused, never taken as
    // no sign-in: that would have logout miss it and login write over it,
    // leaving its sign-in live with no copy here. Named by its site only.
    const kept = parseSignIn(value);
    if (kept === null) throw signInKeychainDamaged(issuer);
    return kept;
  }
  async function write(signIn: StoredSignIn): Promise<void> {
    await entry(signIn.issuer).setPassword(JSON.stringify(signIn));
  }
  return {
    kind: "keychain",
    location: "the system keychain",
    read,
    async readEach(issuer) {
      const kept = await read(issuer);
      return kept === null ? [] : [kept];
    },
    write,
    replace: write,
    async remove(issuer) {
      return entry(issuer).deletePassword();
    },
    async forget(signIn) {
      if ((await read(signIn.issuer))?.credentialId === signIn.credentialId) {
        await entry(signIn.issuer).deletePassword();
      }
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

  // Each change reads the whole file and writes it back, under the file's
  // lock, so two commands changing it at once never write back a copy
  // without the other's change. The file holds one sign-in per site, so a
  // write and a replace are the same.
  async function write(signIn: StoredSignIn): Promise<void> {
    await withSignInFileLock(folder, async () => {
      const all = await readAll();
      all[signIn.issuer] = signIn;
      await writeAll(all);
    });
  }
  async function read(issuer: string): Promise<StoredSignIn | null> {
    return (await readAll())[issuer] ?? null;
  }

  return {
    kind: "file",
    location: file,
    read,
    async readEach(issuer) {
      const kept = await read(issuer);
      return kept === null ? [] : [kept];
    },
    write,
    replace: write,
    async remove(issuer) {
      return withSignInFileLock(folder, async () => {
        const all = await readAll();
        if (!(issuer in all)) return false;
        delete all[issuer];
        await writeAll(all);
        return true;
      });
    },
    async forget(signIn) {
      await withSignInFileLock(folder, async () => {
        const all = await readAll();
        if (all[signIn.issuer]?.credentialId !== signIn.credentialId) return;
        delete all[signIn.issuer];
        await writeAll(all);
      });
    },
  };
}

/**
 * The keychain, with the file the command line fell back to while it did
 * not answer. A sign-in kept in the file then is still found, renewed and
 * signed out once the keychain answers, and when both hold one for the site
 * (signed in again during the outage), both are seen:
 * - read gives the newer, and readEach both;
 * - a renewal is written where it can replace only itself: into the
 *   keychain, and out of the file, unless the keychain holds a different
 *   sign-in, which it never writes over;
 * - a replace (a new sign-in) goes to the keychain and clears the file;
 * - remove clears both.
 */
function keychainWithFile(
  keychain: SignInStore,
  file: SignInStore
): SignInStore {
  async function readEach(issuer: string): Promise<StoredSignIn[]> {
    const inKeychain = await keychain.readEach(issuer);
    const inFile = (await file.readEach(issuer)).filter(
      kept =>
        !inKeychain.some(other => other.credentialId === kept.credentialId)
    );
    return [...inKeychain, ...inFile];
  }
  return {
    kind: "keychain",
    location: keychain.location,
    readEach,
    async read(issuer) {
      const each = await readEach(issuer);
      // The newest: the one whose sign-in ends last was made last.
      return each.reduce<StoredSignIn | null>(
        (newest, kept) =>
          newest === null || kept.signInEndsAt > newest.signInEndsAt
            ? kept
            : newest,
        null
      );
    },
    async write(signIn) {
      const inKeychain = await keychain.read(signIn.issuer);
      if (
        inKeychain !== null &&
        inKeychain.credentialId !== signIn.credentialId
      ) {
        await file.write(signIn);
        return;
      }
      await keychain.write(signIn);
      const inFile = await file.read(signIn.issuer);
      if (inFile?.credentialId === signIn.credentialId) {
        await file.remove(signIn.issuer);
      }
    },
    async replace(signIn) {
      await keychain.replace(signIn);
      await file.remove(signIn.issuer);
    },
    async remove(issuer) {
      const fromKeychain = await keychain.remove(issuer);
      const fromFile = await file.remove(issuer);
      return fromKeychain || fromFile;
    },
    async forget(signIn) {
      await keychain.forget(signIn);
      await file.forget(signIn);
    },
  };
}

/**
 * Whether `folder` is `parent` or inside it. Only "..", or ".." then a
 * separator, leads out of `parent`: a child named "..nextly" is inside it.
 */
function insideFolder(folder: string, parent: string): boolean {
  const path = relative(parent, folder);
  const leadsOut = path === ".." || path.startsWith(`..${sep}`);
  return !leadsOut && !isAbsolute(path);
}

/**
 * Where `path` really is, links resolved: the real location of its nearest
 * folder that exists, with the rest of the path, not made yet, below it.
 */
async function realLocation(path: string): Promise<string> {
  const notYet: string[] = [];
  let at = resolve(path);
  for (;;) {
    try {
      return join(await realpath(at), ...notYet.reverse());
    } catch {
      const above = dirname(at);
      if (above === at) return resolve(path);
      notYet.push(basename(at));
      at = above;
    }
  }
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
  // Compared where each really is: a settings folder that is, or sits
  // below, a link into the project is inside it, whatever its path says.
  const settings = await realLocation(deps.settingsFolder);
  const project = await projectRoot(
    await realLocation(deps.projectFolder),
    await realLocation(deps.homeFolder ?? homedir())
  );
  if (project !== null && insideFolder(settings, project)) {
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
