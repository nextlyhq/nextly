/**
 * Who owns each email template, and what each owner's current version is.
 *
 * Core owns its built-in templates and the default layout; a running plugin
 * owns what it contributes; the site owns everything else. At boot the email
 * domain builds one registry of every owned template's current default and
 * reconciles the stored rows against it: an owner's template that the site has
 * not overridden follows the owner, and one the site has overridden keeps the
 * site's version along with a copy of the owner's version it started from.
 *
 * Ownership is decided here, on the server, from what core and the running
 * plugins declare. The admin only displays it.
 */

import { createHash } from "crypto";

import type { PluginEmailTemplate } from "../../plugins/contributions";
import type { PluginDefinition } from "../../plugins/plugin-context";
import { renamedSlug } from "../../plugins/plugin-slug";
import type {
  EmailTemplateInsert,
  EmailTemplateOwner,
  EmailTemplateVariable,
  EmailTemplateVersion,
} from "../../schemas/email-templates/types";

import { sampleRecordsOf, type EmailSampleRecords } from "./sample-records";
import { parseLiquid } from "./services/liquid-engine";
import { declarationSubstance, pluginDeclarations } from "./template-variables";
import type { EmailConfig } from "./types";
import { compileWrittenHtml, compileWrittenText } from "./written/compile";
import { contributedBlocks, contributionProblem } from "./written/contribution";
import type { WrittenDocument } from "./written/document";

/** An owner as the registry records it: a plugin there is always running. */
export type RegisteredOwner =
  | { kind: "core" }
  | { kind: "plugin"; name: string };

/**
 * A template as its owner declares it: the row it ships, and whether it
 * carries a secret, which only an owner can say and no edit can change.
 */
export type OwnerTemplate = EmailTemplateInsert & {
  carriesSecret?: boolean;
  /** What sends it, as its owner says; never stored on the row. */
  sentBy?: string[];
  /** The slug of the template it is sent in place of; never stored on the row. */
  sentInPlaceOf?: string;
  /**
   * @experimental Real records its test data can be filled from, as its
   * owner offers them; never stored on the row.
   */
  sampleRecords?: EmailSampleRecords;
};

/** One owned template's current default. */
export interface OwnedTemplate {
  slug: string;
  owner: RegisteredOwner;
  /** The full default the owner ships, as it would be inserted. */
  defaults: EmailTemplateInsert;
  /**
   * The versioned part of `defaults`. For a written owner, its HTML and plain
   * text are what its blocks compile to now.
   */
  version: EmailTemplateVersion;
  /**
   * @experimental A written owner's blocks (`defaults` stores them too);
   * absent for a coded one.
   */
  blocks?: WrittenDocument;
  /**
   * `versionDigest(version)`, computed once; for a written owner,
   * `writtenVersionDigest` over its subject, preheader and blocks, so a change
   * in how Nextly writes blocks as HTML is no change of the owner's.
   */
  digest: string;
  /** Whether the owner marks it as carrying a secret. */
  carriesSecret: boolean;
  /** What sends it, as its owner says; empty when it says nothing. */
  sentBy: string[];
  /**
   * @experimental The slug of the owner's template it is sent in place of:
   * it is on only while that one is too.
   */
  sentInPlaceOf?: string;
  /**
   * @experimental Real records its test data can be filled from, where its
   * owner offers a well-formed loader.
   */
  sampleRecords?: EmailSampleRecords;
  /**
   * The engine the owner wrote its version for, where it says. Unsaid, the
   * version is Liquid unless Liquid can't read it.
   */
  engine?: TemplateEngine;
  /**
   * Digests of versions the owner shipped before this one. A row that holds
   * one was never edited, only not yet brought up to date, so it follows the
   * owner like a row holding the current version.
   */
  earlier?: ReadonlyArray<string>;
}

/** The engines a plugin can declare a template was written for. */
export type TemplateEngine = NonNullable<PluginEmailTemplate["engine"]>;
const TEMPLATE_ENGINES: ReadonlySet<string> = new Set<TemplateEngine>([
  "liquid",
  "legacy",
]);

export interface TemplateOwnerRegistry {
  /** Every owned template, by slug. */
  owned: ReadonlyMap<string, OwnedTemplate>;
  /** Slugs the site's code sets through `email.templates` in `defineConfig()`. */
  setInCode: ReadonlySet<string>;
  /**
   * Whether the running plugins and the site's code were known when this was
   * built. Until they are, only core's templates are registered, and a
   * plugin's template cannot be told from one of a plugin that is gone.
   */
  complete: boolean;
}

/**
 * The core slugs `email.templates` in `defineConfig()` can set, and the config
 * key for each. One table, read by the send path to find a site's code version
 * and by the registry to know which templates are set in code.
 */
export const CODE_TEMPLATE_KEYS: Readonly<
  Record<string, keyof NonNullable<EmailConfig["templates"]>>
> = {
  welcome: "welcome",
  "password-reset": "passwordReset",
  "email-verification": "emailVerification",
};

/**
 * The slugs first-party plugins contribute, so a template left behind by one
 * of them can be recognised while the plugin is not running. Exact slugs, not
 * a prefix: a site's own `accounts-newsletter` stays the site's. A plugin
 * that is running declares its own templates, so this is needed only for one
 * that is absent; a third-party plugin's leftover templates count as the
 * site's until that plugin runs again and claims them.
 */
export const KNOWN_PLUGIN_TEMPLATES: ReadonlyArray<{
  plugin: string;
  slugs: ReadonlyArray<string>;
}> = [
  {
    plugin: "@nextlyhq/plugin-accounts",
    slugs: [
      "verify-address",
      "verify-address-code-expired",
      "sign-up-taken",
      "reset-password",
      "reset-required",
      "address-change-asked",
      "confirm-new-address",
      "confirm-new-address-code-expired",
      "address-in-use",
      "address-changed",
      "account-deleted",
      "password-changed",
    ].map(kind => `accounts-${kind}`),
  },
];

/** The plugin a leftover template belongs to, by its slug, or null. */
export function absentPluginFor(slug: string): string | null {
  const match = KNOWN_PLUGIN_TEMPLATES.find(entry =>
    entry.slugs.includes(slug)
  );
  return match ? match.plugin : null;
}

/**
 * Which version a send of a template uses: the stored one, the site's code
 * version, or none at all. The one decision, read by the send and by every
 * report of what a send does. The stored one sends when it is active and the
 * code does not come first; otherwise the code version does, if there is one.
 */
export function sendSource(input: {
  stored: { isActive: boolean } | null;
  /** Whether the code version comes first (see `resolveForSend`). */
  preferCode: boolean;
  hasCode: boolean;
}): "stored" | "code" | "none" {
  if (input.stored?.isActive && !(input.hasCode && input.preferCode)) {
    return "stored";
  }
  return input.hasCode ? "code" : "none";
}

/**
 * Whether a version is the owner's, current or earlier, rather than the
 * site's. A written owner's version is the one with its blocks, whatever
 * HTML they were written as when stored.
 */
export function isOwnersVersion(
  entry: OwnedTemplate,
  version: EmailTemplateVersion,
  blocks?: WrittenDocument | null
): boolean {
  if (entry.blocks) {
    return !!blocks && writtenVersionDigest(version, blocks) === entry.digest;
  }
  const digest = versionDigest(version);
  return digest === entry.digest || (entry.earlier ?? []).includes(digest);
}

/** The versioned part of a template. */
export function versionOf(template: {
  subject: string;
  htmlContent: string;
  plainTextContent?: string | null;
  preheader?: string | null;
}): EmailTemplateVersion {
  return {
    subject: template.subject,
    htmlContent: template.htmlContent,
    plainTextContent: template.plainTextContent ?? null,
    preheader: template.preheader ?? null,
  };
}

const LINE_ENDINGS = /\r\n?/g;

/**
 * Remove trailing whitespace from each line of HTML, except inside `<pre>`,
 * where it is part of what the reader sees.
 */
function trimHtmlLineEnds(html: string): string {
  let depth = 0;
  return html
    .split("\n")
    .map(line => {
      const startsInside = depth > 0;
      depth = Math.max(
        0,
        depth +
          (line.match(/<pre\b/gi) ?? []).length -
          (line.match(/<\/pre>/gi) ?? []).length
      );
      // A line that starts or ends inside a <pre> keeps its whitespace.
      return startsInside || depth > 0 ? line : line.replace(/[ \t]+$/, "");
    })
    .join("\n");
}

/**
 * A version as compared: line endings unified everywhere, and trailing
 * whitespace dropped only where it cannot change what is delivered, which is
 * outside `<pre>` in the HTML and never in the plain-text body. An empty
 * optional field and a missing one are the same.
 */
export function normalizeVersion(
  version: EmailTemplateVersion
): EmailTemplateVersion {
  const text = (value: string | null): string | null => {
    const unified = value?.replace(LINE_ENDINGS, "\n") ?? "";
    return unified === "" ? null : unified;
  };
  return {
    subject: version.subject.replace(LINE_ENDINGS, "\n").trimEnd(),
    htmlContent: trimHtmlLineEnds(
      version.htmlContent.replace(LINE_ENDINGS, "\n")
    ),
    plainTextContent: text(version.plainTextContent),
    preheader: text(version.preheader)?.trimEnd() || null,
  };
}

/** A stable digest of a version, as compared. */
export function versionDigest(version: EmailTemplateVersion): string {
  const v = normalizeVersion(version);
  return createHash("sha256")
    .update(
      JSON.stringify([
        v.subject,
        v.htmlContent,
        v.plainTextContent,
        v.preheader,
      ])
    )
    .digest("hex");
}

/**
 * The digest of a written version: its subject and preheader as compared,
 * and its blocks whatever order their keys were stored in. Not its HTML,
 * which is written from the blocks and moves with Nextly's markup.
 */
export function writtenVersionDigest(
  version: EmailTemplateVersion,
  blocks: WrittenDocument
): string {
  const v = normalizeVersion(version);
  return createHash("sha256")
    .update(JSON.stringify(["written", v.subject, v.preheader, stable(blocks)]))
    .digest("hex");
}

/**
 * A saved version's digest: its text, or for a written one its subject,
 * preheader and blocks, so blocks that write the same HTML are told apart.
 * Ownership compares versions by it, and a delivery records it.
 */
export function storedVersionDigest(
  version: EmailTemplateVersion,
  blocks: WrittenDocument | null | undefined
): string {
  return blocks
    ? writtenVersionDigest(version, blocks)
    : versionDigest(version);
}

/** Whether two versions would deliver the same email. */
export function sameVersion(
  a: EmailTemplateVersion,
  b: EmailTemplateVersion
): boolean {
  return versionDigest(a) === versionDigest(b);
}

function owned(
  owner: RegisteredOwner,
  declared: OwnerTemplate,
  extras: {
    engine?: TemplateEngine;
    earlier?: ReadonlyArray<EmailTemplateVersion>;
  } = {}
): OwnedTemplate {
  const { carriesSecret, sentBy, sentInPlaceOf, sampleRecords, ...defaults } =
    declared;
  const records = sampleRecordsOf(sampleRecords);
  const version = versionOf(defaults);
  const blocks =
    defaults.format === "written" && defaults.blocks
      ? defaults.blocks
      : undefined;
  return {
    slug: defaults.slug,
    owner,
    defaults,
    version,
    ...(blocks ? { blocks } : {}),
    digest: blocks
      ? writtenVersionDigest(version, blocks)
      : versionDigest(version),
    // Strictly true: a plugin is plain JavaScript at runtime, and only an
    // explicit mark should count as one.
    carriesSecret: carriesSecret === true,
    // Only sentences: a plugin is plain JavaScript at runtime.
    sentBy: (Array.isArray(sentBy) ? sentBy : []).filter(
      (line): line is string => typeof line === "string" && line.trim() !== ""
    ),
    ...(sentInPlaceOf === undefined ? {} : { sentInPlaceOf }),
    ...(records ? { sampleRecords: records } : {}),
    ...(extras.engine ? { engine: extras.engine } : {}),
    earlier: (extras.earlier ?? []).map(versionDigest),
  };
}

/**
 * A plugin's contribution, in the shape core inserts. A written one is
 * stored written, with its HTML and plain text written from its blocks.
 */
function pluginDefaults(
  template: PluginEmailTemplate,
  variables: EmailTemplateVariable[] | null
): OwnerTemplate {
  const blocks = contributedBlocks(template);
  return {
    name: template.name,
    slug: template.slug,
    kind: "template",
    subject: template.subject,
    ...(blocks
      ? {
          htmlContent: compileWrittenHtml(blocks),
          plainTextContent: compileWrittenText(blocks),
          format: "written" as const,
          blocks,
        }
      : {
          htmlContent: template.htmlContent ?? "",
          plainTextContent: template.plainTextContent ?? null,
        }),
    variables,
    useLayout: template.useLayout ?? true,
    description: template.description ?? null,
    replyTo: template.replyTo ?? null,
    carriesSecret: template.carriesSecret,
    sentBy: template.sentBy,
    sentInPlaceOf: template.sentInPlaceOf,
    sampleRecords: template.sampleRecords,
  };
}

/**
 * Whether a template carries a secret: its running owner's mark, or the mark
 * stored from its owner's last declaration, so the template of a plugin that
 * is not running keeps it. Either one suffices, which is the safe way to be
 * wrong while the two disagree (a boot that has not reconciled yet).
 */
export function carriesSecret(
  slug: string,
  storedMark: boolean | null | undefined,
  registry: TemplateOwnerRegistry
): boolean {
  return (
    registry.owned.get(slug)?.carriesSecret === true || storedMark === true
  );
}

/**
 * What an owner says about a template beside its version: when it is sent,
 * and the data its code supplies. Neither changes what a send renders.
 */
export interface OwnerDetails {
  description: string | null;
  variables: EmailTemplateVariable[] | null;
}

export function detailsOf(template: {
  description?: string | null;
  variables?: unknown;
}): OwnerDetails {
  return {
    description: template.description ?? null,
    variables: (template.variables ?? null) as EmailTemplateVariable[] | null,
  };
}

/**
 * Whether two sets of details say the same thing, presentation aside: a
 * variable's type, label, example and fields are never a change (see
 * `declarationSubstance`).
 */
export function sameDetails(a: OwnerDetails, b: OwnerDetails): boolean {
  return sameStoredValue(
    { ...a, variables: declarationSubstance(a.variables) },
    { ...b, variables: declarationSubstance(b.variables) }
  );
}

/**
 * The owner's version an override is based on, as kept. `details` is what the
 * owner said about the template as of the site's copy: while the site's
 * details still equal it, the owner's later details replace them; once the
 * site has changed them, the site's stay. Absent on an override kept before
 * details were tracked, which then follows the owner's details.
 */
export type KeptBase = EmailTemplateVersion & {
  details?: OwnerDetails;
  /**
   * @experimental A written owner's blocks in that version, so an owner's
   * later update is reviewed block by block; absent for a coded one, and on
   * a copy kept before blocks were.
   */
  blocks?: WrittenDocument | null;
};

/** The configuration ownership is read from: the plugins and `email.templates`. */
export interface OwnershipConfig {
  plugins?: ReadonlyArray<PluginDefinition>;
  email?: { templates?: EmailConfig["templates"] };
}

/**
 * The owners a configuration declares: each enabled plugin with the templates
 * it contributes, and the templates the site's code sets. Every boot path
 * reads ownership through this, so they cannot disagree. A template's real
 * records name their collection as the plugin declared it, so it is read here
 * under the name the host gave it.
 */
export function ownershipFromConfig(
  config: OwnershipConfig
): Pick<RegistryInput, "plugins" | "codeTemplates"> {
  return {
    plugins: (config.plugins ?? [])
      .filter(plugin => plugin.enabled !== false)
      .map(plugin => ({
        name: plugin.name,
        templates: (plugin.contributes?.emailTemplates ?? []).map(template =>
          withRenamedRecords(plugin, template)
        ),
      })),
    codeTemplates: config.email?.templates,
  };
}

/**
 * `template` with the collection its real records are read from under the
 * name the host gave it. A malformed loader is left as it is, for the
 * registration to offer nothing of.
 */
function withRenamedRecords(
  plugin: PluginDefinition,
  template: PluginEmailTemplate
): PluginEmailTemplate {
  const records = sampleRecordsOf(template.sampleRecords);
  if (!records || records.reads === "users") return template;
  const collection = renamedSlug(plugin, records.reads.collection);
  if (collection === records.reads.collection) return template;
  return {
    ...template,
    sampleRecords: {
      label: records.label,
      reads: { collection },
      // Called on the loader as declared, so one written as a class keeps its
      // own `this`.
      list: args => records.list(args),
      load: id => records.load(id),
    },
  };
}

export interface RegistryInput {
  /** Core's built-in templates and layouts. */
  builtIns: ReadonlyArray<OwnerTemplate>;
  /** Versions of core's built-ins it shipped before the current ones, by slug. */
  earlierBuiltIns?: Readonly<
    Record<string, ReadonlyArray<EmailTemplateVersion>>
  >;
  /** Each running plugin, with the templates it contributes. */
  plugins: ReadonlyArray<{
    name: string;
    templates: ReadonlyArray<PluginEmailTemplate>;
  }>;
  /** `email.templates` from `defineConfig()`. */
  codeTemplates?: EmailConfig["templates"];
  /** Whether `plugins` and `codeTemplates` are what is running (see TemplateOwnerRegistry.complete). */
  complete: boolean;
}

export interface RegistryConflict {
  slug: string;
  /** The owner that kept the slug. */
  kept: RegisteredOwner;
  /** The plugin whose contribution was ignored. */
  ignored: string;
}

/**
 * A contribution refused: it is not one template (HTML and blocks, neither,
 * or blocks that don't pass the written rules), it names an engine there is
 * none of, or it declares Liquid and Liquid can't read it, which would fail
 * every send.
 */
/**
 * A plugin template whose declared variables don't parse: kept as names,
 * descriptions and whether each is required, without their presentation.
 */
export interface UnreadDeclarations {
  slug: string;
  plugin: string;
  /** Why, in a sentence the log shows. */
  reason: string;
}

export interface RefusedEngine {
  slug: string;
  plugin: string;
  engine: unknown;
  /** Why, in a sentence the log shows. */
  reason: string;
}

/** Why a contribution can't be registered, or null. */
function engineRefusal(template: PluginEmailTemplate): string | null {
  const problem = contributionProblem(template);
  if (problem !== null) return `it ${problem}`;
  const engine: unknown = template.engine;
  if (engine === undefined) return null;
  if (!TEMPLATE_ENGINES.has(engine as string)) {
    return 'it names an engine there is none of (use "liquid" or "legacy")';
  }
  if (engine !== "liquid") return null;
  for (const [field, context] of [
    ["subject", "text"],
    ["htmlContent", "html"],
    ["plainTextContent", "text"],
  ] as const) {
    const source = template[field];
    const parsed = source ? parseLiquid(source, context) : null;
    if (parsed && "problem" in parsed) {
      const { line, message } = parsed.problem;
      const where = line !== null ? `${field}, line ${line}` : field;
      return `it is declared Liquid and Liquid can't read it (${where}: ${message})`;
    }
  }
  return null;
}

/**
 * What one contributed template registers as: itself, or the notice that
 * keeps it out. An unread declaration still registers — with the variables
 * that parsed — so a plugin's bad example takes nothing away.
 */
type PluginTemplateDecision =
  | { kind: "register"; entry: OwnedTemplate; unread?: UnreadDeclarations }
  | { kind: "refused"; notice: RefusedEngine }
  | { kind: "conflict"; notice: RegistryConflict };

function pluginTemplateDecision(
  plugin: string,
  template: PluginEmailTemplate,
  existingOwner: RegisteredOwner | undefined
): PluginTemplateDecision {
  // Checked here as well as by the type: a plugin built without it, or
  // one older than a rename, must not have its template rendered on an
  // engine it never named.
  const reason = engineRefusal(template);
  if (reason !== null) {
    return {
      kind: "refused",
      notice: {
        slug: template.slug,
        plugin,
        engine: template.engine,
        reason,
      },
    };
  }
  if (existingOwner) {
    return {
      kind: "conflict",
      notice: {
        slug: template.slug,
        kept: existingOwner,
        ignored: plugin,
      },
    };
  }
  const declared = pluginDeclarations(template.variables);
  return {
    kind: "register",
    entry: owned(
      { kind: "plugin", name: plugin },
      pluginDefaults(template, declared.variables),
      { engine: template.engine }
    ),
    ...(declared.problem
      ? {
          unread: {
            slug: template.slug,
            plugin,
            reason: declared.problem,
          } satisfies UnreadDeclarations,
        }
      : {}),
  };
}

/**
 * Register every plugin's templates against what came first, collecting the
 * notices: a refused engine or a taken slug keeps a template out; an unread
 * declaration registers with what parsed, and says so.
 */
function registerPluginTemplates(
  map: Map<string, OwnedTemplate>,
  plugins: ReadonlyArray<{
    name: string;
    templates: ReadonlyArray<PluginEmailTemplate>;
  }>
): {
  conflicts: RegistryConflict[];
  refused: RefusedEngine[];
  unread: UnreadDeclarations[];
} {
  const conflicts: RegistryConflict[] = [];
  const refused: RefusedEngine[] = [];
  const unread: UnreadDeclarations[] = [];
  for (const plugin of plugins) {
    for (const template of plugin.templates) {
      const decision = pluginTemplateDecision(
        plugin.name,
        template,
        map.get(template.slug)?.owner
      );
      if (decision.kind === "refused") {
        refused.push(decision.notice);
      } else if (decision.kind === "conflict") {
        conflicts.push(decision.notice);
      } else {
        if (decision.unread) unread.push(decision.unread);
        map.set(decision.entry.slug, decision.entry);
      }
    }
  }
  refused.push(...refuseMisplaced(map));
  return { conflicts, refused, unread };
}

/**
 * Take out every plugin template that says it is sent in place of one it
 * can't be, with why. Judged once all are registered, so the order a plugin
 * lists them in makes no difference, and together, so taking one out never
 * changes the answer for another.
 */
function refuseMisplaced(map: Map<string, OwnedTemplate>): RefusedEngine[] {
  const refused: RefusedEngine[] = [];
  for (const entry of map.values()) {
    const reason = misplacedReason(entry, map);
    if (reason === null || entry.owner.kind !== "plugin") continue;
    refused.push({
      slug: entry.slug,
      plugin: entry.owner.name,
      engine: entry.engine,
      reason,
    });
  }
  for (const { slug } of refused) map.delete(slug);
  return refused;
}

/** Why a template can't be sent in place of the one it names, or null when it can, or names none. */
function misplacedReason(
  { slug, owner, sentInPlaceOf }: OwnedTemplate,
  map: ReadonlyMap<string, OwnedTemplate>
): string | null {
  if (sentInPlaceOf === undefined) return null;
  const named = `its sentInPlaceOf names "${String(sentInPlaceOf)}"`;
  if (sentInPlaceOf === slug) return `${named}, which is itself`;
  const other = map.get(sentInPlaceOf);
  if (
    other?.owner.kind !== "plugin" ||
    owner.kind !== "plugin" ||
    other.owner.name !== owner.name
  )
    return `${named}, which is not a template this plugin has registered`;
  if (other.sentInPlaceOf !== undefined)
    return `${named}, which is itself sent in place of another`;
  return null;
}

/**
 * Build the registry from what core ships and the running plugins contribute.
 *
 * Core is registered first, so a plugin cannot take over one of core's slugs;
 * between two plugins the first one listed keeps a slug both contribute. Each
 * such collision is returned, so the caller can say which contribution was
 * ignored rather than dropping it silently.
 */
export function buildTemplateOwnerRegistry(input: RegistryInput): {
  registry: TemplateOwnerRegistry;
  conflicts: RegistryConflict[];
  refused: RefusedEngine[];
  unread: UnreadDeclarations[];
} {
  const map = new Map<string, OwnedTemplate>();

  for (const template of input.builtIns) {
    map.set(
      template.slug,
      owned({ kind: "core" }, template, {
        earlier: input.earlierBuiltIns?.[template.slug],
      })
    );
  }
  const notices = registerPluginTemplates(map, input.plugins);

  const setInCode = new Set<string>();
  for (const [slug, key] of Object.entries(CODE_TEMPLATE_KEYS)) {
    if (input.codeTemplates?.[key]) setInCode.add(slug);
  }

  return {
    ...notices,
    registry: { owned: map, setInCode, complete: input.complete },
  };
}

/** The stored owner columns, as written. */
export interface StoredOwner {
  ownerKind: string | null;
  ownerName: string | null;
}

/**
 * A stored row's owner as callers see it.
 *
 * Read from the stored columns once the boot reconciliation has written them.
 * A row it has not reached yet (the reconciliation runs after the server
 * starts answering) is read from the registry, so a core or plugin template is
 * never reported as the site's in the meantime.
 *
 * Before the running plugins are known (an incomplete registry), a plugin's
 * template counts as installed: that is the reading that refuses a delete,
 * which is the safe way to be wrong.
 */
export function ownerOf(
  slug: string,
  stored: StoredOwner,
  registry: TemplateOwnerRegistry
): EmailTemplateOwner {
  const registered = registry.owned.get(slug)?.owner ?? null;
  // Once the running owners are known, a registered owner decides: the stored
  // one can lag behind (a plugin just installed that contributes this slug)
  // until the boot's reconciliation writes it, and reading the stale one would
  // let a running plugin's template be deleted.
  const current =
    registry.complete && registered ? storedOwner(registered) : stored;
  const kind = current.ownerKind ?? registered?.kind ?? absentKind(slug);
  if (kind === "core") return { kind: "core" };
  if (kind === "plugin") {
    const name =
      current.ownerName ??
      (registered?.kind === "plugin" ? registered.name : null) ??
      absentPluginFor(slug) ??
      "unknown";
    const installed = registry.complete
      ? registered?.kind === "plugin" && registered.name === name
      : true;
    return { kind: "plugin", name, installed };
  }
  return { kind: "site" };
}

function absentKind(slug: string): "plugin" | "site" {
  return absentPluginFor(slug) ? "plugin" : "site";
}

/** The stored columns for an owner. */
export function storedOwner(
  owner: RegisteredOwner | EmailTemplateOwner
): StoredOwner {
  return {
    ownerKind: owner.kind,
    ownerName: owner.kind === "plugin" ? owner.name : null,
  };
}

/**
 * Whether two stored values are equal, whatever order their object keys come
 * back in. PostgreSQL's `jsonb` returns keys in an order of its own, so the
 * same declared variables read back differently from how they were written.
 */
export function sameStoredValue(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}

/**
 * A value as one canonical string: object keys sorted, undefined properties
 * left out. Two values that read back differently from JSON storage (key
 * order) but say the same thing serialize the same, and the string is JSON.
 */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    // A property set to undefined is left out, as JSON storage leaves it out.
    return `{${Object.keys(value)
      .filter(key => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(
        key =>
          `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`
      )
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Whether an owner's template is one the site may not delete. */
export function isProtectedOwner(owner: EmailTemplateOwner): boolean {
  return owner.kind === "core" || (owner.kind === "plugin" && owner.installed);
}
