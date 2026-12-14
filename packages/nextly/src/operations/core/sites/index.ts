/**
 * `nextly sites add <name> <url> | list | remove <name>`: the live sites a
 * project saves by name, in `nextly.sites.json` at its root, a file the team
 * commits so everyone names a site the same way.
 *
 * Project work: each reads or changes only that file, never a site's data,
 * so each runs on the person's machine with no database and no
 * configuration. `add` first reads the site's discovery document, which
 * checks that the address is a Nextly site whose AI access is on and that it
 * speaks a command protocol version this command line does, and saves its
 * sign-in issuer from it. A saved site holds its name, address and issuer
 * only, never a sign-in: signing in stays each person's own (`nextly login`).
 *
 * The project is the folder the run works in.
 *
 * @module operations/core/sites
 * @experimental
 */
import { z } from "zod";

import { terminalText } from "../../../cli/commands/login-site";
import { readDiscovery } from "../../../cli/door-client/discovery";
import {
  SITES_FILE,
  siteNameTaken,
  siteNotSaved,
} from "../../../cli/errors/areas/sites";
import { signInOrigin } from "../../../cli/open-address";
import {
  changeSavedSites,
  readSavedSites,
  SITE_NAME_PATTERN,
  type SavedSite,
} from "../../../cli/saved-sites";
import {
  defineOperation,
  type OperationDefinition,
  type OperationEffects,
} from "../../definition";

/** Why the sites commands need no permission: they touch only the project's own file. */
const PROJECT = {
  kind: "project",
  reason:
    "Reads or changes only the project's saved-sites file, never a site's data.",
} as const;

/** Nothing removed, nothing more on a second run, nothing outside reached, no AI spent. */
const PLAIN: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** A saved site's name, as every sites command takes it. */
const NAME = z
  .string()
  .regex(
    SITE_NAME_PATTERN,
    "A site's name is lowercase letters, digits and dashes, up to 63, starting with a letter or a digit, such as live or staging."
  )
  .describe("The name commands call the site by, such as live");

/** A saved site, as a result names it. */
const SAVED_SITE = z.object({
  name: z.string(),
  url: z.string(),
  issuer: z.string(),
});

/**
 * Text read from a site or from the project's file, as the terminal shows it: every control
 * character a space, so no escape sequence a site sends can move the cursor, set the clipboard or
 * rewrite what the person reads.
 */
function shown(text: string): string {
  return terminalText(text);
}

/** The folder the run works in, whose saved-sites file the commands read and change. */
function project(): string {
  return process.cwd();
}

/** The saved site named `name`, or the refusal naming the ones saved. */
function savedNamed(sites: readonly SavedSite[], name: string): SavedSite {
  const site = sites.find(each => each.name === name);
  if (site === undefined) {
    throw siteNotSaved(
      name,
      sites.map(each => each.name)
    );
  }
  return site;
}

/** Refuses `name` where the project saves a site by it already. */
function refuseTaken(sites: readonly SavedSite[], name: string): void {
  const taken = sites.find(each => each.name === name);
  if (taken !== undefined) throw siteNameTaken(name, taken.url);
}

const ADD_INPUT = z.object({
  name: NAME,
  url: z
    .string()
    .refine(
      url => signInOrigin(url) !== null,
      "Give the site's https address, such as https://example.com, or an http address on this machine."
    )
    .describe("The site's https address"),
});

const sitesAddOperation = defineOperation({
  id: "sites.add",
  version: 1,
  command: ["sites", "add"],
  aliases: [],
  summary: "Save a live site under a name, after checking it",
  description:
    "Reads the site's discovery document, which checks that it is a Nextly site whose AI access is on and that it speaks a command protocol version this command line does, then saves its name, address and sign-in issuer in the project's nextly.sites.json, a file the team commits. Saves nothing secret and signs in to nothing: each person signs in with `nextly login`. Refused where the name is taken.",
  input: ADD_INPUT,
  output: SAVED_SITE.extend({ nextly: z.string() }),
  // `nextly sites remove` puts it back.
  level: "change",
  // A second run with the same name is refused; reading the site's document reaches it.
  effects: { ...PLAIN, idempotent: false, outside: true },
  doors: ["local"],
  permission: PROJECT,
  dryRun: true,
  long: false,
  positional: ["name", "url"],
  examples: [
    {
      summary: "Save the live site as live",
      input: { name: "live", url: "https://example.com" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  // Reads the project's file alone: the site is asked only when the run goes ahead.
  plan: async (_context, input) => {
    const url = signInOrigin(input.url) ?? input.url;
    const sites = await readSavedSites(project());
    refuseTaken(sites, input.name);
    return {
      steps: [
        `Read the discovery document of ${url}`,
        `Save "${input.name}" (${url}) in ${SITES_FILE}`,
      ],
      triggers: [],
      target: { name: input.name, url, saved: sites.map(each => each.name) },
    };
  },
  run: async (_context, input) => {
    const url = signInOrigin(input.url) ?? input.url;
    // Refused before the site is asked, where the name is taken already.
    refuseTaken(await readSavedSites(project()), input.name);
    // The site is asked outside the lock, so a slow site holds up no other change to the list.
    const discovery = await readDiscovery(url);
    const saved: SavedSite = {
      name: input.name,
      url,
      issuer: signInOrigin(discovery.signIn.issuer) ?? url,
    };
    // Read again under the lock, and the name checked again: another command may have saved
    // it, or changed the list, while the site was asked.
    await changeSavedSites(project(), sites => {
      refuseTaken(sites, input.name);
      return [...sites, saved];
    });
    return { ...saved, nextly: discovery.nextly.version };
  },
  // The version is the site's own text: printed only as text a terminal can't act on.
  text: site => [
    `Saved "${shown(site.name)}": ${shown(site.url)}, running Nextly ${shown(site.nextly)}.`,
    `Sign in to it with \`nextly login ${shown(site.url)}\`.`,
  ],
});

const LIST_INPUT = z.object({
  limit: z.number().int().min(1).optional(),
  after: z.string().optional(),
  all: z.boolean().optional(),
  fields: z.array(z.enum(["name", "url", "issuer"])).optional(),
});

/** The width of a list's name column: its longest name. */
function nameWidth(items: readonly { name?: string }[]): number {
  return Math.max(...items.map(item => shown(item.name ?? "").length));
}

const sitesListOperation = defineOperation({
  id: "sites.list",
  version: 1,
  command: ["sites", "list"],
  aliases: [],
  summary: "List the live sites this project saves",
  description:
    "Lists the sites saved in the project's nextly.sites.json, by name: each one's address and sign-in issuer. Reads only that file; reaches no site and changes nothing.",
  input: LIST_INPUT,
  output: z.object({ items: z.array(SAVED_SITE.partial()) }),
  level: "read",
  effects: PLAIN,
  doors: ["local"],
  permission: PROJECT,
  dryRun: false,
  long: false,
  examples: [{ summary: "The sites this project saves", input: {} }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (_context, input) => {
    const sites = (await readSavedSites(project())).filter(
      site => input.after === undefined || site.name > input.after
    );
    const page = sites.slice(0, input.limit ?? sites.length);
    const fields = input.fields;
    return {
      items: page.map(site =>
        fields === undefined
          ? { ...site }
          : Object.fromEntries(fields.map(field => [field, site[field]]))
      ),
    };
  },
  text: ({ items }) => {
    if (items.length === 0) {
      return [
        `No site is saved in ${SITES_FILE}. Save one with \`nextly sites add <name> <url>\`.`,
      ];
    }
    const width = nameWidth(items);
    return items.map(item =>
      [
        shown(item.name ?? "").padEnd(width),
        shown(item.url ?? item.issuer ?? ""),
      ]
        .join("  ")
        .trimEnd()
    );
  },
});

const sitesRemoveOperation = defineOperation({
  id: "sites.remove",
  version: 1,
  command: ["sites", "remove"],
  aliases: [],
  summary: "Remove a saved site from this project",
  description:
    "Removes the named site from the project's nextly.sites.json. Reaches no site, and signs out of nothing: a sign-in to it stays on this machine until `nextly logout`. `nextly sites add` saves it again.",
  input: z.object({ name: NAME }),
  output: SAVED_SITE,
  // `nextly sites add` puts it back.
  level: "change",
  effects: { ...PLAIN, destroys: true, idempotent: false },
  doors: ["local"],
  permission: PROJECT,
  dryRun: true,
  long: false,
  positional: ["name"],
  examples: [
    { summary: "Remove the site saved as live", input: { name: "live" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (_context, input) => {
    const site = savedNamed(await readSavedSites(project()), input.name);
    return {
      steps: [`Remove "${site.name}" (${site.url}) from ${SITES_FILE}`],
      triggers: [],
      target: { ...site },
    };
  },
  run: async (_context, input) => {
    // Found and removed under the lock, in the list as it is then.
    const found: { site?: SavedSite } = {};
    const left = await changeSavedSites(project(), sites => {
      const site = savedNamed(sites, input.name);
      found.site = site;
      return sites.filter(each => each.name !== site.name);
    });
    if (found.site === undefined) {
      throw siteNotSaved(
        input.name,
        left.map(each => each.name)
      );
    }
    return found.site;
  },
  text: site => [
    `Removed "${shown(site.name)}" (${shown(site.url)}) from ${SITES_FILE}.`,
    `A sign-in to it stays on this machine; \`nextly logout ${shown(site.url)}\` signs out.`,
  ],
});

/** The sites group, as core's list holds it. */
export const SITES_OPERATIONS: readonly OperationDefinition[] = [
  sitesAddOperation,
  sitesListOperation,
  sitesRemoveOperation,
];
