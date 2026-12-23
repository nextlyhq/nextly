/**
 * Comparing two live sites: `nextly data diff --from <site> --to <site>` for
 * what content differs, and `nextly sites diff <site> <site>` for how they
 * differ in setup.
 *
 * Each runs on the person's machine and reaches both saved sites through
 * their command doors, as the person signed in to each (or an agent's pass),
 * so each site decides by its own rules what that person may read there.
 * On each site it runs a read that site answers for itself:
 * - `data summary`: per collection and Single the person may read, the count
 *   and, for each entry, its id, its title where readable and a short hash
 *   per readable field; never a value. A collection's entries come a page at
 *   a time with `--collection`.
 * - `sites describe`: the site's versions, plugins, roles, how it sends email
 *   and webhooks, and where it keeps its media as a fingerprint; never a
 *   secret, an address or a connection string.
 *
 * The comparison happens on the person's machine, from the two answers.
 * Both commands read only and need no approval anywhere.
 *
 * @module operations/core/site-diff
 * @experimental
 */
import { z } from "zod";

import { terminalText } from "../../../cli/commands/login-site";
import { siteCallFailed } from "../../../cli/errors/areas/sites";
import {
  compareContent,
  contentDiffSchema,
  contentScopeSummarySchema,
  fieldHash,
  type ContentEntrySummary,
  type ContentScopeSummary,
} from "../../../domains/environments/diff/content";
import {
  contentMarkdown,
  contentText,
  setupText,
} from "../../../domains/environments/diff/render";
import {
  compareSetup,
  setupDiffSchema,
  siteSetupSummarySchema,
} from "../../../domains/environments/diff/setup";
import { NextlyError } from "../../../errors/nextly-error";
import {
  defineOperation,
  type OperationContext,
  type OperationDefinition,
  type OperationEffects,
  type OperationReachedSite,
  type OperationSavedSites,
  type OperationSite,
  type OperationSiteFacts,
} from "../../definition";

/** Reads only, on the site it runs on. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** Reads only, from two sites reached through their doors: outside this machine. */
const READS_SITES: OperationEffects = { ...READS, outside: true };

/** Why the two comparisons check no permission on this machine. */
const COMPARES_SITES = {
  kind: "project",
  reason:
    "Reads the project's saved-sites file, then asks each site, as the person signed in to it; each site checks what that person may read there.",
} as const;

/** A saved site's name, as the comparisons take it. */
const SITE_NAME = z
  .string()
  .min(1)
  .describe("A saved site's name, such as production or staging");

/** How many entries one page of a collection's summary holds unless told. */
const PAGE_DEFAULT = 200;
/** The most a page holds. */
const PAGE_MOST = 500;

/**
 * An entry's own bookkeeping, never compared: its id (what entries are
 * matched by), when it was made and last saved (a save that changed nothing
 * still moves the time), and every key the system keeps under a leading
 * underscore (its revision, language and the like).
 */
function bookkeeping(key: string): boolean {
  return (
    key === "id" ||
    key === "createdAt" ||
    key === "updatedAt" ||
    key.startsWith("_")
  );
}

/** Whether `error` is a site's refusal of a read: no permission, or answered as not there. */
function refusedRead(error: unknown): boolean {
  return (
    NextlyError.is(error) &&
    (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
  );
}

/** A document as the summary carries it: its id, its title where readable, and a hash per readable field. */
function entryOf(
  doc: Record<string, unknown>,
  id: string,
  titleField: string | null
): { entry: ContentEntrySummary; fields: string[] } {
  const fields = Object.keys(doc).filter(key => !bookkeeping(key));
  const title =
    titleField !== null && typeof doc[titleField] === "string"
      ? doc[titleField]
      : null;
  // Every language's values of a translated field, as a read with
  // `translations: "all"` gives them (`_allLocales`, `{ field: { code: value } }`):
  // hashed with the field, so a change in one translation is a change. Only a
  // field the read gave, one the person may read, is looked up.
  const languages: Record<string, unknown> =
    typeof doc._allLocales === "object" && doc._allLocales !== null
      ? (doc._allLocales as Record<string, unknown>)
      : {};
  const valueOf = (field: string): unknown =>
    Object.hasOwn(languages, field)
      ? { value: doc[field], languages: languages[field] }
      : doc[field];
  return {
    entry: {
      id,
      title,
      fields: Object.fromEntries(
        fields.map(field => [field, fieldHash(valueOf(field))])
      ),
    },
    fields,
  };
}

/** The site's data and facts, which `data summary` and `sites describe` are handed on a site's door. */
function siteOf(context: OperationContext): {
  site: OperationSite;
  facts: OperationSiteFacts;
} {
  if (context.site === null || context.siteFacts === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "site-diff-read-without-site", door: context.door },
    });
  }
  return { site: context.site, facts: context.siteFacts };
}

/** Every collection's count, and every Single the person may read, summarised whole. */
async function siteScopes(
  site: OperationSite,
  facts: OperationSiteFacts
): Promise<ContentScopeSummary[]> {
  const schema = await facts.schema();
  const collections = schema.collections.map(
    async ({ slug }): Promise<ContentScopeSummary> => {
      try {
        // Drafts too, as the entries are read: a count left to its default
        // answers published entries only, and would skip a draft-only one.
        const count = await site.nextly.count({
          collection: slug,
          status: "all",
        });
        return {
          kind: "collection",
          slug,
          readable: true,
          fields: [],
          count: count.total,
          entries: [],
        };
      } catch (error) {
        if (!refusedRead(error)) throw error;
        return refusedScope("collection", slug);
      }
    }
  );
  // Each Single is read without creating it: one with no document yet holds no entry.
  const singles = schema.singles.map(
    async ({ slug }): Promise<ContentScopeSummary> => {
      try {
        const doc = await site.nextly.findSingle({
          slug,
          createIfMissing: false,
          depth: 0,
          // As a collection's entries are read: drafts, and every language.
          status: "all",
          translations: "all",
        });
        if (doc === null) {
          return {
            kind: "single",
            slug,
            readable: true,
            fields: [],
            count: 0,
            entries: [],
          };
        }
        const { entry, fields } = entryOf(doc, slug, null);
        return {
          kind: "single",
          slug,
          readable: true,
          fields,
          count: 1,
          entries: [entry],
        };
      } catch (error) {
        if (!refusedRead(error)) throw error;
        return refusedScope("single", slug);
      }
    }
  );
  return Promise.all([...collections, ...singles]);
}

/** A collection or Single the person may not read: that it exists, and nothing more. */
function refusedScope(
  kind: ContentScopeSummary["kind"],
  slug: string
): ContentScopeSummary {
  return { kind, slug, readable: false, fields: [], count: null, entries: [] };
}

/** One page of a collection's entries, oldest id first. */
async function collectionPage(
  site: OperationSite,
  facts: OperationSiteFacts,
  slug: string,
  page: number,
  limit: number
): Promise<{ scope: ContentScopeSummary; next: number | null }> {
  const schema = await facts.schema();
  const collection = schema.collections.find(each => each.slug === slug);
  if (collection === undefined) {
    throw NextlyError.notFound({
      logContext: { reason: "site-diff-unknown-collection", slug },
    });
  }
  try {
    const found = await site.nextly.find({
      collection: slug,
      sort: "id",
      page,
      limit,
      depth: 0,
      // Drafts and every language, so a draft or a translation that differs
      // shows as a change rather than reading the same.
      status: "all",
      translations: "all",
    });
    const fields = new Set<string>();
    const entries = found.items.map(item => {
      const read = entryOf(item, String(item.id), collection.titleField);
      for (const field of read.fields) fields.add(field);
      return read.entry;
    });
    return {
      scope: {
        kind: "collection",
        slug,
        readable: true,
        fields: [...fields].sort(),
        count: found.meta.total,
        entries,
      },
      next: found.meta.hasNext ? page + 1 : null,
    };
  } catch (error) {
    if (!refusedRead(error)) throw error;
    return { scope: refusedScope("collection", slug), next: null };
  }
}

const SUMMARY_INPUT = z.object({
  collection: z
    .string()
    .min(1)
    .optional()
    .describe("A collection whose entries to summarise, a page at a time"),
  page: z.number().int().min(1).optional().describe("Which page, from 1"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(PAGE_MOST)
    .optional()
    .describe(`How many entries a page holds, up to ${PAGE_MOST}`),
});

const SUMMARY_OUTPUT = z.object({
  scopes: z.array(contentScopeSummarySchema),
  /** The next page of the collection asked for, or null for none. */
  next: z.number().int().nullable(),
});

const dataSummaryOperation = defineOperation({
  id: "data.summary",
  version: 1,
  command: ["data", "summary"],
  aliases: [],
  summary: "Summarise the content you may read on a site, without its values",
  description:
    "Lists every collection and Single on the site, each with its count, and each Single's fields as short hashes; with `--collection`, that collection's entries a page at a time, each with its id, its title where you may read it, and a short hash per field you may read. No value is sent, only hashes, and a collection or Single you may not read is left out, as your own lists leave it out. `nextly data diff` compares two sites' summaries.",
  input: SUMMARY_INPUT,
  output: SUMMARY_OUTPUT,
  level: "read",
  effects: READS,
  doors: ["site"],
  permission: {
    kind: "person-reads",
    reason:
      "Reads each collection and Single as the person, each checked by its own permission; one they may not read is left out, never read.",
  },
  readsSiteFacts: true,
  dryRun: false,
  long: false,
  examples: [
    { summary: "Every collection's count and every Single", input: {} },
    {
      summary: "The first page of posts",
      input: { collection: "posts", page: 1 },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const { site, facts } = siteOf(context);
    if (input.collection === undefined) {
      return { scopes: await siteScopes(site, facts), next: null };
    }
    const { scope, next } = await collectionPage(
      site,
      facts,
      input.collection,
      input.page ?? 1,
      input.limit ?? PAGE_DEFAULT
    );
    return { scopes: [scope], next };
  },
  text: ({ scopes }) =>
    scopes.map(scope =>
      [
        scope.kind === "single" ? `single ${scope.slug}` : scope.slug,
        scope.readable ? String(scope.count ?? 0) : "not readable",
      ].join("  ")
    ),
});

const sitesDescribeOperation = defineOperation({
  id: "sites.describe",
  version: 1,
  command: ["sites", "describe"],
  aliases: [],
  summary: "Describe how a site is set up, with no secret in it",
  description:
    "Names the site's Nextly and schema versions, environment, plugins and their versions, roles, email provider kind, whether a catch-all address is set, which webhooks it sends, its storage kind and a fingerprint of where it keeps its media, and the safety defaults its config changed. Never a secret, an address or a connection string. `nextly sites diff` compares two sites' descriptions.",
  input: z.object({}),
  output: siteSetupSummarySchema,
  level: "read",
  effects: READS,
  doors: ["site"],
  // The settings readers' permission, as Settings › Environments asks it.
  permission: { kind: "permission", name: "read-settings" },
  readsSiteFacts: true,
  dryRun: false,
  long: false,
  examples: [{ summary: "How the site is set up", input: {} }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async context => {
    const { site, facts } = siteOf(context);
    const [setup, roles] = await Promise.all([facts.setup(), rolesOf(site)]);
    return { ...setup, roles };
  },
  text: setup => [
    `Nextly ${setup.nextly}`,
    `schema version ${setup.schemaVersion ?? "none"}`,
    `environment ${setup.environment}`,
  ],
});

/** How many roles a page of the roles read holds: the most it takes. */
const ROLES_PAGE = 100;

/** The site's roles' slugs, read as the person, or null where they may not read roles. */
async function rolesOf(site: OperationSite): Promise<string[] | null> {
  const slugs: string[] = [];
  try {
    for (let page = 1; ; page += 1) {
      const found = await site.nextly.roles.find({ page, limit: ROLES_PAGE });
      slugs.push(...found.items.map(role => role.slug));
      // Sorted, so a site's answer reads the same whichever database lists
      // its roles in whichever order.
      if (!found.meta.hasNext) {
        return slugs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      }
    }
  } catch (error) {
    if (!refusedRead(error)) throw error;
    return null;
  }
}

/** Every string within `value` made safe to print, its shape kept: what a site sent, before it is compared or shown. */
function safeText<T>(value: T): T {
  if (typeof value === "string") return terminalText(value) as T;
  if (Array.isArray(value)) return value.map(item => safeText(item)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, safeText(item)])
    ) as T;
  }
  return value;
}

/** The project's saved sites, which the command line hands the two comparisons. */
function savedSitesOf(context: OperationContext): OperationSavedSites {
  if (context.savedSites === undefined) {
    throw NextlyError.internal({
      logContext: {
        reason: "site-diff-without-saved-sites",
        door: context.door,
      },
    });
  }
  return context.savedSites;
}

/** The two saved sites, reached as the person (or an agent's pass), each offering `operation`. */
async function reachBoth(
  context: OperationContext,
  names: readonly [string, string],
  operation: { id: string; command: readonly string[] }
): Promise<{ from: OperationReachedSite; to: OperationReachedSite }> {
  const sites = savedSitesOf(context);
  // One at a time: a sign-in renewal on the first may prompt before the second is asked.
  const from = await sites.reach(names[0], operation);
  const to = await sites.reach(names[1], operation);
  return { from, to };
}

/** `operation`'s result from `site`, run with `input`, read by `schema` and made safe to print. */
async function resultFrom<S extends z.ZodType>(
  site: OperationReachedSite,
  operation: string,
  input: unknown,
  schema: S
): Promise<z.output<S>> {
  const parsed = schema.safeParse(await site.read(operation, input));
  if (!parsed.success) {
    throw siteCallFailed(site.url, 200, {
      code: null,
      message: "Its answer is not one this command line can read.",
    });
  }
  return safeText(parsed.data);
}

/** The data summary operation, as the comparison asks each site for it. */
const SUMMARY_CALL = { id: "data.summary", command: ["data", "summary"] };

/** A site's whole summary: every scope, each readable collection's entries read page by page. */
async function contentOf(
  site: OperationReachedSite
): Promise<ContentScopeSummary[]> {
  const { scopes } = await resultFrom(
    site,
    SUMMARY_CALL.id,
    {},
    SUMMARY_OUTPUT
  );
  const whole: ContentScopeSummary[] = [];
  for (const scope of scopes) {
    if (scope.kind !== "collection" || !scope.readable || scope.count === 0) {
      whole.push(scope);
      continue;
    }
    const fields = new Set<string>();
    const entries: ContentEntrySummary[] = [];
    let readable = true;
    let count = scope.count;
    for (let page: number | null = 1; page !== null; ) {
      const answer: z.output<typeof SUMMARY_OUTPUT> = await resultFrom(
        site,
        SUMMARY_CALL.id,
        { collection: scope.slug, page, limit: PAGE_MOST },
        SUMMARY_OUTPUT
      );
      const read = answer.scopes[0];
      if (read === undefined || !read.readable) {
        readable = false;
        break;
      }
      for (const field of read.fields) fields.add(field);
      entries.push(...read.entries);
      count = read.count;
      page = answer.next;
    }
    whole.push(
      readable
        ? { ...scope, fields: [...fields].sort(), count, entries }
        : refusedScope("collection", scope.slug)
    );
  }
  return whole;
}

const DATA_DIFF_INPUT = z.object({
  from: SITE_NAME.describe(
    "The saved site to compare from, such as production"
  ),
  to: SITE_NAME.describe("The saved site to compare with it, such as staging"),
  format: z
    .enum(["text", "markdown"])
    .optional()
    .describe(
      "text (the default), or markdown: a summary to paste into a pull request"
    ),
});

const DATA_DIFF_OUTPUT = contentDiffSchema.extend({
  /** The Markdown summary, with `--format markdown`; null otherwise. */
  markdown: z.string().nullable(),
});

const dataDiffOperation = defineOperation({
  id: "data.diff",
  version: 1,
  command: ["data", "diff"],
  aliases: [],
  summary: "Show what content differs between two saved sites",
  description:
    "Asks both sites, as you are signed in to each, for a summary of the content you may read there, and compares them: per collection and Single, the count on each side and the entries added, changed and missing on the second site, matched by id, with each site's schema version. Only hashes of values leave each site, and only fields you may read on both sides are compared. Reads only. `--format markdown` gives a summary to paste into a pull request.",
  input: DATA_DIFF_INPUT,
  output: DATA_DIFF_OUTPUT,
  level: "read",
  effects: READS_SITES,
  doors: ["local"],
  permission: COMPARES_SITES,
  readsSavedSites: true,
  dryRun: false,
  long: false,
  examples: [
    {
      summary: "What staging holds next to production",
      input: { from: "production", to: "staging" },
    },
    {
      summary: "The same, as Markdown for a pull request",
      input: { from: "production", to: "staging", format: "markdown" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const { from, to } = await reachBoth(
      context,
      [input.from, input.to],
      SUMMARY_CALL
    );
    const [fromScopes, toScopes] = await Promise.all([
      contentOf(from),
      contentOf(to),
    ]);
    const diff = compareContent(
      {
        site: input.from,
        schemaVersion: from.schemaVersion,
        scopes: fromScopes,
      },
      { site: input.to, schemaVersion: to.schemaVersion, scopes: toScopes }
    );
    return {
      ...diff,
      markdown:
        input.format === "markdown" ? contentMarkdown(diff).join("\n") : null,
    };
  },
  text: result =>
    result.markdown === null
      ? contentText(result)
      : result.markdown.split("\n"),
});

/** The describe operation, as the comparison asks each site for it. */
const DESCRIBE_CALL = { id: "sites.describe", command: ["sites", "describe"] };

const sitesDiffOperation = defineOperation({
  id: "sites.diff",
  version: 1,
  command: ["sites", "diff"],
  aliases: [],
  summary: "Show how two saved sites differ in setup",
  description:
    "Asks both sites, as you are signed in to each, how they are set up, and lines the two up: Nextly and schema versions, environment, plugins and their versions, roles, email provider kind, whether a catch-all address is set, which webhooks each sends, storage kind and the safety defaults their configs changed, marking each that differs. Warns when both keep their media in the same storage and folder. Never shows a secret, an address or a connection string. Reads only.",
  input: z.object({ a: SITE_NAME, b: SITE_NAME }),
  output: setupDiffSchema,
  level: "read",
  effects: READS_SITES,
  doors: ["local"],
  permission: COMPARES_SITES,
  readsSavedSites: true,
  dryRun: false,
  long: false,
  positional: ["a", "b"],
  examples: [
    {
      summary: "How staging differs from production",
      input: { a: "production", b: "staging" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const { from, to } = await reachBoth(
      context,
      [input.a, input.b],
      DESCRIBE_CALL
    );
    const [fromSetup, toSetup] = await Promise.all([
      resultFrom(from, DESCRIBE_CALL.id, {}, siteSetupSummarySchema),
      resultFrom(to, DESCRIBE_CALL.id, {}, siteSetupSummarySchema),
    ]);
    return compareSetup(
      { site: input.a, setup: fromSetup },
      { site: input.b, setup: toSetup }
    );
  },
  text: diff => setupText(diff),
});

export const SITE_DIFF_OPERATIONS: readonly OperationDefinition[] = [
  dataSummaryOperation,
  sitesDescribeOperation,
  dataDiffOperation,
  sitesDiffOperation,
];
