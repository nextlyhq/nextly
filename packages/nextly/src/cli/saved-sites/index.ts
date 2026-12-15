/**
 * The sites a project saves, by name, in `nextly.sites.json` at the project's
 * root: a file the team commits, so every teammate and every agent working
 * in the project names a live site the same way.
 *
 * Each site is saved as its name, its address, its sign-in issuer and, where
 * the person gave one, the environment they expect it to be in (`env`): only
 * an expectation, since a site's own answer always says which it is. A
 * sign-in is a person's own, kept in their system keychain keyed by that
 * issuer (`cli/keychain`), never here: the command line writes these fields
 * alone, so nothing secret can reach the file.
 *
 * A key the command line does not know, in a site's entry or beside `sites`,
 * is kept as it was when the file is written again, so a newer command line's
 * field survives a change made with an older one, and the other way round.
 *
 * The file is read strictly: a name, an address or an issuer that is not
 * one the command line would use refuses the whole file, naming it, rather
 * than being skipped, so a site is never quietly missing from the list.
 *
 * Every change reads the file, changes the list and writes it all back, so
 * changes are made one at a time on this machine, under a lock of the
 * project's own in the person's settings folder (`changeSavedSites`): two at
 * once would each write back a list without the other's change.
 *
 * @module cli/saved-sites
 * @experimental
 */
import { createHash, randomBytes } from "node:crypto";
import { realpath, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import {
  isSiteEnvironment,
  type SiteEnvironment,
} from "../../domains/environments/environments";
import {
  SITES_FILE,
  siteNotSaved,
  sitesFileDamaged,
} from "../errors/areas/sites";
import { withFileLock } from "../keychain/renewal-lock";
import { settingsFolder } from "../local-settings";
import { signInOrigin } from "../open-address";

/**
 * What a saved site's name may be: lowercase letters, digits and dashes, up
 * to 63, starting with a letter or a digit, so it reads the same in a
 * command, a file and a message (`live`, `staging`, `harbor-cafe`).
 *
 * @experimental
 */
export const SITE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * One saved site: its name, its address (an origin), its sign-in issuer, and
 * the environment the person expects it to be in, where they gave one.
 *
 * @experimental
 */
export interface SavedSite {
  readonly name: string;
  readonly url: string;
  readonly issuer: string;
  readonly env?: SiteEnvironment;
}

/** An address the command line signs in to and calls: an https origin, or http on this machine. */
const ORIGIN = z
  .string()
  .refine(value => signInOrigin(value) === value, "not an origin");

/**
 * The file's shape: each site by its name. Keys it does not name are read
 * and kept (`looseObject`); an `env` that is not an environment this command
 * line knows is kept as written and read as none.
 */
const SavedSitesFileSchema = z.looseObject({
  sites: z.record(
    z.string().regex(SITE_NAME_PATTERN),
    z.looseObject({
      url: ORIGIN,
      issuer: ORIGIN,
      env: z.unknown().optional(),
    })
  ),
});

/** The file as read: its sites, and each entry and the file itself as written, for what it keeps. */
interface SavedSitesFile {
  sites: SavedSite[];
  /** Each site's entry as written, by its name. */
  entries: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The file's own keys as written, `sites` among them. */
  file: Readonly<Record<string, unknown>>;
}

/** The saved-sites file of the project in `projectFolder`. */
function sitesFilePath(projectFolder: string): string {
  return join(projectFolder, SITES_FILE);
}

/** Whether `error` says the file is not there. */
function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/**
 * The sites the project in `projectFolder` saves, by name; none where it has
 * no saved-sites file yet.
 *
 * @throws CliError `SITES_FILE_DAMAGED` where the file is not one it can read.
 * @experimental
 */
export async function readSavedSites(
  projectFolder: string
): Promise<SavedSite[]> {
  return (await readSavedSitesFile(projectFolder)).sites;
}

/** The project's file as read: its sites, and what it keeps as written. */
async function readSavedSitesFile(
  projectFolder: string
): Promise<SavedSitesFile> {
  const path = sitesFilePath(projectFolder);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return { sites: [], entries: {}, file: {} };
    throw sitesFileDamaged(path);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw sitesFileDamaged(path);
  }
  const file = SavedSitesFileSchema.safeParse(parsed);
  if (!file.success) throw sitesFileDamaged(path);
  const sites = Object.entries(file.data.sites)
    .map(([name, site]): SavedSite => {
      // An `env` that is not an environment this command line knows is read as none.
      return {
        name,
        url: site.url,
        issuer: site.issuer,
        ...(isSiteEnvironment(site.env) ? { env: site.env } : {}),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { sites, entries: file.data.sites, file: file.data };
}

/**
 * Saves `sites` as the project's whole list, by name in order, each as its
 * address, issuer and expected environment, over what `read` kept of the
 * file as it was: a key this command line does not know, in an entry still
 * saved or beside `sites`, stays as written. Written to a file beside it
 * first and moved into place, so a write cut short never leaves half a list.
 */
async function writeSavedSites(
  projectFolder: string,
  sites: readonly SavedSite[],
  read: SavedSitesFile
): Promise<void> {
  const path = sitesFilePath(projectFolder);
  const byName: Record<string, Record<string, unknown>> = {};
  for (const site of [...sites].sort((a, b) => a.name.localeCompare(b.name))) {
    const kept = read.entries[site.name] ?? {};
    byName[site.name] = {
      ...kept,
      url: site.url,
      issuer: site.issuer,
      // An `env` this command line can't read stays as written; one it can is the site's own.
      ...(site.env === undefined ? {} : { env: site.env }),
    };
  }
  const beside = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(
      beside,
      `${JSON.stringify({ ...read.file, sites: byName }, null, 2)}\n`,
      { flag: "wx" }
    );
    await rename(beside, path);
  } finally {
    await rm(beside, { force: true });
  }
}

/** Where a change to the project's list may be made from, and how long it waits for another. */
export interface SavedSitesChangeOptions {
  /** The person's settings folder, which holds the lock: their own unless a test gives one. */
  settingsFolder?: string;
  /** How long to wait for another change to the list before giving up. */
  waitMs?: number;
}

/** The lock of the saved-sites file of the project in `projectFolder`, one per project. */
async function savedSitesLockPath(
  folder: string,
  projectFolder: string
): Promise<string> {
  // The project by its real path, so two ways of naming one folder take one lock.
  const project = await realpath(projectFolder).catch(() => projectFolder);
  const name = createHash("sha256").update(project).digest("hex").slice(0, 32);
  return join(folder, "locks", `sites-${name}.lock`);
}

/**
 * Changes the project's list: reads it afresh, hands it to `change` and
 * saves what `change` answers, all while holding the project's lock, so a
 * change made meanwhile by another command is read here rather than written
 * over. `change` may throw to change nothing, which is how a name taken
 * since is refused. Answers what `change` answered.
 *
 * @throws CliError `SITES_FILE_DAMAGED` where the file is not one it can read.
 * @experimental
 */
export async function changeSavedSites(
  projectFolder: string,
  change: (sites: SavedSite[]) => SavedSite[] | Promise<SavedSite[]>,
  options: SavedSitesChangeOptions = {}
): Promise<SavedSite[]> {
  const lock = await savedSitesLockPath(
    options.settingsFolder ?? settingsFolder(),
    projectFolder
  );
  return withFileLock(
    lock,
    {
      reason: "saved-sites-lock-busy",
      busy: `Another command is changing ${SITES_FILE}.`,
    },
    async () => {
      const read = await readSavedSitesFile(projectFolder);
      const changed = await change(read.sites);
      await writeSavedSites(projectFolder, changed, read);
      return changed;
    },
    options.waitMs === undefined ? {} : { waitMs: options.waitMs }
  );
}

/**
 * The site the project in `projectFolder` saves as `name`, or the refusal
 * naming the ones it saves.
 *
 * @throws CliError `SITE_NOT_SAVED`, or `SITES_FILE_DAMAGED`.
 * @experimental
 */
export async function savedSiteNamed(
  name: string,
  projectFolder: string
): Promise<SavedSite> {
  const sites = await readSavedSites(projectFolder);
  const saved = sites.find(site => site.name === name);
  if (saved === undefined) {
    throw siteNotSaved(
      name,
      sites.map(site => site.name)
    );
  }
  return saved;
}

/**
 * The address `given` names: itself where it is a site's address, else the
 * address of the site the project saves under that name, so a command that
 * takes a site takes a saved name too.
 *
 * @throws CliError `SITE_NOT_SAVED` for a name the project does not save.
 * @experimental
 */
export async function siteAddressOf(
  given: string,
  projectFolder: string
): Promise<string> {
  if (signInOrigin(given) !== null || !SITE_NAME_PATTERN.test(given)) {
    return given;
  }
  return (await savedSiteNamed(given, projectFolder)).url;
}
