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
 * sign-in issuer from it. With `--env`, it saves the environment the person
 * expects the site to be in: an expectation only, since a run on the site
 * names the environment the site itself says, and names both where they
 * differ. One project saves at most one production site. A saved site holds
 * its name, address, issuer and expected environment, never a sign-in:
 * signing in stays each person's own (`nextly login`).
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
  siteProductionTaken,
} from "../../../cli/errors/areas/sites";
import { signInOrigin } from "../../../cli/open-address";
import {
  changeSavedSites,
  readSavedSites,
  SITE_NAME_PATTERN,
  type SavedSite,
} from "../../../cli/saved-sites";
import { SITE_ENVIRONMENTS } from "../../../domains/environments/environments";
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

/** The environment a person expects a saved site to be in. */
const ENVIRONMENT = z.enum(SITE_ENVIRONMENTS);

/** A saved site, as a result names it: `env` null where the project saved no environment for it. */
const SAVED_SITE = z.object({
  name: z.string(),
  url: z.string(),
  issuer: z.string(),
  env: ENVIRONMENT.nullable(),
});

/** A saved site as a result carries it. */
function resultOf(site: SavedSite): z.output<typeof SAVED_SITE> {
  return {
    name: site.name,
    url: site.url,
    issuer: site.issuer,
    env: site.env ?? null,
  };
}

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

/**
 * Refuses `name` where the project saves a site by it already, and a second
 * production site, naming the first: a project has one production, and its
 * saved list is the one place that can see two.
 */
function refuseTaken(
  sites: readonly SavedSite[],
  name: string,
  env: SavedSite["env"]
): void {
  const taken = sites.find(each => each.name === name);
  if (taken !== undefined) throw siteNameTaken(name, taken.url);
  const production =
    env === "production"
      ? sites.find(each => each.env === "production")
      : undefined;
  if (production !== undefined) {
    throw siteProductionTaken(name, production.name, production.url);
  }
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
  env: ENVIRONMENT.optional().describe(
    "The environment you expect the site to be in: local, staging or production"
  ),
});

const sitesAddOperation = defineOperation({
  id: "sites.add",
  version: 1,
  command: ["sites", "add"],
  aliases: [],
  summary: "Save a live site under a name, after checking it",
  description:
    "Reads the site's discovery document, which checks that it is a Nextly site whose AI access is on and that it speaks a command protocol version this command line does, then saves its name, address and sign-in issuer in the project's nextly.sites.json, a file the team commits. With `--env`, saves the environment you expect the site to be in: a run on the site names the site's own environment, and both where they differ. Saves nothing secret and signs in to nothing: each person signs in with `nextly login`. Refused where the name is taken, and for a second production site.",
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
    {
      summary: "Save the staging site, expected to be staging",
      input: {
        name: "staging",
        url: "https://staging.example.com",
        env: "staging",
      },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  // Reads the project's file alone: the site is asked only when the run goes ahead.
  plan: async (_context, input) => {
    const url = signInOrigin(input.url) ?? input.url;
    const sites = await readSavedSites(project());
    refuseTaken(sites, input.name, input.env);
    return {
      steps: [
        `Read the discovery document of ${url}`,
        `Save "${input.name}" (${url})${input.env === undefined ? "" : `, expected to be ${input.env},`} in ${SITES_FILE}`,
      ],
      triggers: [],
      target: { name: input.name, url, saved: sites.map(each => each.name) },
    };
  },
  run: async (_context, input) => {
    const url = signInOrigin(input.url) ?? input.url;
    // Refused before the site is asked, where the name is taken already.
    refuseTaken(await readSavedSites(project()), input.name, input.env);
    // The site is asked outside the lock, so a slow site holds up no other change to the list.
    const discovery = await readDiscovery(url);
    const saved: SavedSite = {
      name: input.name,
      url,
      issuer: signInOrigin(discovery.signIn.issuer) ?? url,
      ...(input.env === undefined ? {} : { env: input.env }),
    };
    // Read again under the lock, and the name checked again: another command may have saved
    // it, or changed the list, while the site was asked.
    await changeSavedSites(project(), sites => {
      refuseTaken(sites, input.name, input.env);
      return [...sites, saved];
    });
    return { ...resultOf(saved), nextly: discovery.nextly.version };
  },
  // The version is the site's own text: printed only as text a terminal can't act on.
  text: site => [
    `Saved "${shown(site.name)}": ${shown(site.url)}, running Nextly ${shown(site.nextly)}${site.env === null ? "" : `, expected to be ${site.env}`}.`,
    `Sign in to it with \`nextly login ${shown(site.url)}\`.`,
  ],
});

const LIST_INPUT = z.object({
  limit: z.number().int().min(1).optional(),
  after: z.string().optional(),
  all: z.boolean().optional(),
  fields: z.array(z.enum(["name", "url", "issuer", "env"])).optional(),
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
    "Lists the sites saved in the project's nextly.sites.json, by name: each one's address, sign-in issuer and the environment it was saved as expected to be in. Reads only that file; reaches no site and changes nothing, so it names no site's own environment or version: a run on the site names those.",
  input: LIST_INPUT,
  output: z.object({ items: z.array(SAVED_SITE.partial()) }),
  level: "read",
  showsSiteData: false,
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
      items: page.map(site => {
        const item = resultOf(site);
        return fields === undefined
          ? item
          : Object.fromEntries(fields.map(field => [field, item[field]]));
      }),
    };
  },
  text: ({ items }) => {
    if (items.length === 0) {
      return [
        `No site is saved in ${SITES_FILE}. Save one with \`nextly sites add <name> <url>\`.`,
      ];
    }
    const width = nameWidth(items);
    // Each site's address, then the environment it was saved as expected to be in: saved, not
    // the site's own, which only the site says.
    const where = items.map(item => shown(item.url ?? item.issuer ?? ""));
    const whereWidth = Math.max(...where.map(text => text.length));
    return items.map((item, index) =>
      [
        shown(item.name ?? "").padEnd(width),
        (where[index] ?? "").padEnd(whereWidth),
        item.env === undefined || item.env === null
          ? ""
          : `saved as ${item.env}`,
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
      target: resultOf(site),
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
    return resultOf(found.site);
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
