/**
 * What a plugin may access, in the words `nextly plugins add` shows before
 * anything is installed, and the two kinds of access the command never
 * grants: direct database access and deciding who is signed in. For those
 * the app lists the plugin in `nextly.config.ts` itself; the command finds
 * whether the app does, and gives the exact line to add where it does not.
 *
 * Everything here reads the plugin's declaration as data: nothing runs the
 * plugin's code.
 *
 * @module cli/commands/plugins-add/access
 */
import type {
  PluginContentTarget,
  PluginPackageDeclaration,
} from "../../../plugins/declaration/format";
import type { PluginPackageDeclarationReading } from "../../../plugins/declaration/read";
import {
  assertPluginConsent,
  NO_PLUGIN_CONSENT,
  type PluginConsent,
} from "../../../plugins/plugin-consent";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import { clearConfigCache, loadConfig } from "../../utils/config-loader";

/** The words for a package that declares nothing, so what it may access is not known. */
export const NO_DECLARATION_WORDS = "does not declare what it may access";

/** The words for a declaration that names no access. */
const NO_ACCESS_WORDS = "declares no access beyond its own data";

/** `"a"`, `"a and b"`, `"a, b and c"`. */
export function allOf(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
}

/** A content target in words: a slug as it is, or "every collection and single, except …". */
export function targetText(target: PluginContentTarget): string {
  if (typeof target === "string") return target;
  const kinds = target.every.map(kind =>
    kind === "collection" ? "collection" : "single"
  );
  const except =
    target.except === undefined || target.except.length === 0
      ? ""
      : `, except ${allOf(target.except)}`;
  return `every ${allOf(kinds)}${except}`;
}

/** The parts of a declaration that say what the plugin may access. */
export type DeclaredAccess = Pick<PluginPackageDeclaration, "access" | "admin">;

/**
 * What the declaration says the plugin may access, one plain phrase each, in
 * this order: the content it reads and writes, the public addresses and admin
 * screens it adds, the hosts it calls, the secrets it keeps, and whether it
 * reaches the database directly or decides who is signed in. A package with
 * no declaration says nothing of it, and the words say so.
 */
export function accessWords(declaration: DeclaredAccess | undefined): string[] {
  if (declaration === undefined) return [NO_DECLARATION_WORDS];
  const words = ACCESS_PHRASES.flatMap(phrase => phrase(declaration) ?? []);
  return words.length === 0 ? [NO_ACCESS_WORDS] : words;
}

/** `verb` and the values, or nothing where there are none. */
function listed(
  verb: string,
  values: readonly string[] | undefined
): string | undefined {
  return values !== undefined && values.length > 0
    ? `${verb} ${allOf(values)}`
    : undefined;
}

/** Each kind of access, in the plan's order, as a phrase or nothing where it is not declared. */
const ACCESS_PHRASES: readonly ((
  declaration: DeclaredAccess
) => string | undefined)[] = [
  ({ access }) => listed("reads", access?.content?.reads?.map(targetText)),
  ({ access }) => listed("writes", access?.content?.writes?.map(targetText)),
  ({ access }) => listed("adds", access?.publicAddresses),
  ({ admin }) => {
    const pages = admin?.pages?.map(page => page.path);
    return listed(
      `adds the admin ${pages?.length === 1 ? "screen" : "screens"}`,
      pages
    );
  },
  ({ access }) => listed("calls", access?.outbound),
  ({ access }) => listed("keeps secrets:", access?.secrets),
  ({ access }) =>
    access?.rawSql === true ? "reaches the database directly" : undefined,
  ({ access }) =>
    access?.login === true ? "decides who is signed in" : undefined,
];

/** The two kinds of access the app grants in `nextly.config.ts`, by their consent key. */
export const CONSENT_KINDS = ["rawSql", "login"] as const;

/** @experimental A kind of access the app grants itself, in `nextly.config.ts`. */
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/**
 * A stand-in definition that asks for `kind` and nothing else, so the site's
 * own consent check judges it as it judges the real plugin at start.
 */
function askingFor(kind: ConsentKind, name: string): PluginDefinition {
  return {
    name,
    version: "0.0.0",
    nextly: "*",
    capabilities:
      kind === "rawSql" ? { db: { rawSql: true } } : { auth: { login: true } },
  };
}

/**
 * The line the site's start refusal names for `kind`, or undefined where the
 * app lists `name` for it already. Read from the refusal itself, so the line
 * printed here is the one the start would print, names already listed kept.
 */
function startRefusalLine(
  kind: ConsentKind,
  name: string,
  consent: PluginConsent
): string | undefined {
  try {
    assertPluginConsent([askingFor(kind, name)], consent);
  } catch (error) {
    const line = (error as { logContext?: { configLine?: unknown } }).logContext
      ?.configLine;
    if (typeof line === "string") return line;
    throw error;
  }
  return undefined;
}

/**
 * Each kind of access the declaration asks for that the app does not list
 * `name` for: what a person must add to `nextly.config.ts` before the plugin
 * may start.
 */
export function consentNeeded(
  declaration: DeclaredAccess | undefined,
  name: string,
  consent: PluginConsent
): ConsentKind[] {
  const asked = CONSENT_KINDS.filter(
    kind => declaration?.access?.[kind] === true
  );
  return asked.filter(
    kind => startRefusalLine(kind, name, consent) !== undefined
  );
}

/**
 * The line to add to `nextly.config.ts` for each kind, listing `name` beside
 * every name the app lists already, so pasting it loses none.
 */
export function consentLines(
  kinds: readonly ConsentKind[],
  name: string,
  consent: PluginConsent
): string[] {
  return kinds.flatMap(kind => {
    const line = startRefusalLine(kind, name, consent);
    return line === undefined ? [] : [line];
  });
}

/**
 * What the app lists plugins for in its config, read as the site reads it,
 * for a package whose declaration asks for a kind of access the app grants: none is
 * read for one that asks for neither. A config that does not load lists
 * nothing that can be read, so every kind asked for still needs its line.
 */
export async function appConsentFor(
  reading: PluginPackageDeclarationReading,
  cwd: string,
  configPath: string | undefined
): Promise<PluginConsent> {
  const declaration =
    reading.kind === "declared" ? reading.declaration : undefined;
  if (!CONSENT_KINDS.some(kind => declaration?.access?.[kind] === true)) {
    return NO_PLUGIN_CONSENT;
  }
  try {
    const { pluginConsent } = await loadConfig({ configPath, cwd });
    return pluginConsent ?? NO_PLUGIN_CONSENT;
  } catch {
    return NO_PLUGIN_CONSENT;
  } finally {
    // The loader keeps what it read; the steps after the plan read the file anew.
    clearConfigCache();
  }
}
