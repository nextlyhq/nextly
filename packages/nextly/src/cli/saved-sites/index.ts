/**
 * The sites a project saves, by name, in `nextly.sites.json` at the project's
 * root: a file the team commits, so every teammate and every agent working
 * in the project names a live site the same way.
 *
 * Each site is saved as its name, its address and its sign-in issuer, and
 * nothing else. A sign-in is a person's own, kept in their system keychain
 * keyed by that issuer (`cli/keychain`), never here: the file is written
 * from the three fields alone, so nothing secret can reach it.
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
 * One saved site: its name, its address (an origin) and its sign-in issuer.
 *
 * @experimental
 */
export interface SavedSite {
  readonly name: string;
  readonly url: string;
  readonly issuer: string;
}

/** An address the command line signs in to and calls: an https origin, or http on this machine. */
const ORIGIN = z
  .string()
  .refine(value => signInOrigin(value) === value, "not an origin");

/** The file's shape: each site by its name. */
const SavedSitesFileSchema = z.object({
  sites: z.record(
    z.string().regex(SITE_NAME_PATTERN),
    z.object({ url: ORIGIN, issuer: ORIGIN })
  ),
});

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
  const path = sitesFilePath(projectFolder);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return [];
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
  return Object.entries(file.data.sites)
    .map(([name, site]) => ({ name, url: site.url, issuer: site.issuer }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Saves `sites` as the project's whole list, by name in order, each as its
 * address and issuer alone. Written to a file beside it first and moved
 * into place, so a write cut short never leaves half a list.
 */
async function writeSavedSites(
  projectFolder: string,
  sites: readonly SavedSite[]
): Promise<void> {
  const path = sitesFilePath(projectFolder);
  const byName: Record<string, { url: string; issuer: string }> = {};
  for (const site of [...sites].sort((a, b) => a.name.localeCompare(b.name))) {
    byName[site.name] = { url: site.url, issuer: site.issuer };
  }
  const beside = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(beside, `${JSON.stringify({ sites: byName }, null, 2)}\n`, {
      flag: "wx",
    });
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
      const changed = await change(await readSavedSites(projectFolder));
      await writeSavedSites(projectFolder, changed);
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
