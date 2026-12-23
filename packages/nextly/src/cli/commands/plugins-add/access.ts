/**
 * What a plugin may access, in the words `nextly plugins add` shows before
 * anything is installed, and the kinds of access the command never grants:
 * direct database access, deciding who is signed in, and fetching public
 * documents from addresses it is handed. For those the app lists the plugin
 * in `nextly.config.ts` itself; the command finds whether the app does, and
 * gives the exact line to add where it does not.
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
import { canonicalJson } from "../../../shared/lib/canonical-json";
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

/** The declaration a reading holds, or undefined for a package without one. */
export function declarationIn(
  reading: PluginPackageDeclarationReading
): PluginPackageDeclaration | undefined {
  return reading.kind === "declared" ? reading.declaration : undefined;
}

/** The parts of a declaration that say what the plugin may access. */
export type DeclaredAccess = Pick<PluginPackageDeclaration, "access" | "admin">;

/**
 * What the declaration says the plugin may access, one plain phrase each, in
 * this order: the content it reads and writes, the public addresses and admin
 * screens it adds, the hosts it calls, the secrets it keeps, and whether it
 * reaches the database directly or decides who is signed in, and the emails
 * it may send the site's owners. A package with
 * no declaration says nothing of it, and the words say so.
 */
export function accessWords(declaration: DeclaredAccess | undefined): string[] {
  if (declaration === undefined) return [NO_DECLARATION_WORDS];
  const words = ACCESS_KINDS.flatMap(kind => {
    const values = kind.values(declaration);
    return values.length > 0 ? [kind.phrase(values)] : [];
  });
  return words.length === 0 ? [NO_ACCESS_WORDS] : words;
}

/**
 * One kind of access: what of it a declaration names, as values, and the
 * phrase for some of them. A kind that is a yes or a no names one value
 * where it is a yes.
 */
interface AccessKind {
  values(declaration: DeclaredAccess): string[];
  phrase(values: readonly string[]): string;
}

/** A kind that is a yes or a no, named by `phrase` where it is a yes. */
function yesOrNo(
  read: (declaration: DeclaredAccess) => boolean | undefined,
  phrase: string
): AccessKind {
  return {
    values: declaration => (read(declaration) === true ? ["yes"] : []),
    phrase: () => phrase,
  };
}

/** Each kind of access, in the plan's order. */
const ACCESS_KINDS: readonly AccessKind[] = [
  {
    values: ({ access }) => (access?.content?.reads ?? []).map(targetText),
    phrase: values => `reads ${allOf(values)}`,
  },
  {
    values: ({ access }) => (access?.content?.writes ?? []).map(targetText),
    phrase: values => `writes ${allOf(values)}`,
  },
  {
    values: ({ access }) => [...(access?.publicAddresses ?? [])],
    phrase: values => `adds ${allOf(values)}`,
  },
  {
    values: ({ admin }) => (admin?.pages ?? []).map(page => page.path),
    phrase: values =>
      `adds the admin ${values.length === 1 ? "screen" : "screens"} ${allOf(values)}`,
  },
  {
    values: ({ access }) => [...(access?.outbound ?? [])],
    phrase: values => `calls ${allOf(values)}`,
  },
  {
    values: ({ access }) => [...(access?.secrets ?? [])],
    phrase: values => `keeps secrets: ${allOf(values)}`,
  },
  yesOrNo(({ access }) => access?.rawSql, "reaches the database directly"),
  yesOrNo(({ access }) => access?.login, "decides who is signed in"),
  yesOrNo(
    ({ access }) => access?.publicDocuments,
    "fetches public documents from any address on the internet it is handed"
  ),
  {
    // Each email by its event, what happened and why the owners must know,
    // so the person adding the plugin reads every one before it can be sent.
    // The event is part of each value: two emails in the same words are still
    // two, and a comparison of two declarations tells them apart.
    values: ({ access }) =>
      (access?.superAdminEmails ?? []).map(
        email => `"${email.label}" (${email.why}; event ${email.event})`
      ),
    phrase: values => `emails the site's owners about ${allOf(values)}`,
  },
];

/** The access a declaration names, and its admin screens, as one comparable value. */
function accessShape(
  declaration: DeclaredAccess | undefined
): string | undefined {
  return canonicalJson({
    access: declaration?.access ?? {},
    adminPages: (declaration?.admin?.pages ?? []).map(page => page.path),
  });
}

/**
 * How the access `installed` declares differs from what `planned` declared,
 * in words: what it also may access, and what it no longer does, kind by
 * kind, or the two declarations side by side where they differ in a way the
 * words do not show. Empty where they declare the same. A package with no
 * declaration counts as declaring no access.
 */
export function accessDifferences(
  planned: DeclaredAccess | undefined,
  installed: DeclaredAccess | undefined
): string[] {
  const before = planned ?? {};
  const after = installed ?? {};
  const differences = ACCESS_KINDS.flatMap(kind => {
    const was = kind.values(before);
    const now = kind.values(after);
    const more = now.filter(value => !was.includes(value));
    const less = was.filter(value => !now.includes(value));
    return [
      ...(more.length > 0 ? [`it also ${kind.phrase(more)}`] : []),
      ...(less.length > 0 ? [`it no longer ${kind.phrase(less)}`] : []),
    ];
  });
  if (differences.length > 0) return differences;
  return accessShape(before) === accessShape(after)
    ? []
    : [
        `its access is declared as ${canonicalJson(after.access ?? {})} where the plan showed ${canonicalJson(before.access ?? {})}`,
      ];
}

/** The kinds of access the app grants in `nextly.config.ts`, by their consent key. */
export const CONSENT_KINDS = ["rawSql", "login", "publicDocuments"] as const;

/** @experimental A kind of access the app grants itself, in `nextly.config.ts`. */
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/**
 * A stand-in definition that asks for `kind` and nothing else, so the site's
 * own consent check judges it as it judges the real plugin at start.
 */
function askingFor(kind: ConsentKind, name: string): PluginDefinition {
  return { name, version: "0.0.0", nextly: "*", capabilities: ASKING[kind] };
}

/** The manifest capability each kind of access is declared as. */
const ASKING: Record<ConsentKind, PluginDefinition["capabilities"]> = {
  rawSql: { db: { rawSql: true } },
  login: { auth: { login: true } },
  publicDocuments: { publicDocuments: true },
};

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
  const declaration = declarationIn(reading);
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
