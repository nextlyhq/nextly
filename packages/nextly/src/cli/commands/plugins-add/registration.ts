/**
 * What `nextly plugins add` registers for a package, and with which options.
 *
 * A package says how it is registered in its package.json, under
 * `nextly.plugin`:
 *
 * ```json
 * "nextly": {
 *   "plugin": {
 *     "export": "seoPlugin",
 *     "call": true,
 *     "options": {
 *       "siteUrl": { "description": "The site's production address", "format": "url" }
 *     }
 *   }
 * }
 * ```
 *
 * `export` is the export the plugin is (`default` for a default export);
 * `call` says it is a function that makes the plugin, called with the options
 * as one object; `options` are the values the install asks for, each given as
 * `--option <name>=<value>` or answered at a prompt, and written into the
 * config as literals. The declaration is read from the manifest, so it is
 * there before any of the package's code runs.
 *
 * A package that declares nothing is registered by the one plugin definition
 * its entry exports, as it is (`plugins: [formBuilderPlugin]`). A function is
 * never called to find out whether it makes one: what it would need, and what
 * calling it would do, are the package's to say.
 *
 * @module cli/commands/plugins-add/registration
 */
import type { PluginPackageInstallOption } from "../../../plugins/declaration/format";
import { readPluginPackageDeclaration } from "../../../plugins/declaration/read";
import { registrationTargetProblem } from "../../../plugins/declaration/registration-target";
import {
  pluginDeclarationFormatNewer,
  pluginDeclarationInvalid,
  pluginDeclarationMalformed,
  pluginOptionInvalid,
  pluginOptionMissing,
  pluginRegistrationUnknown,
} from "../../errors/areas/plugins";
import type { CliError } from "../../errors/cli-error";
import { shellWord } from "../add/options";
import { isPluginDefinition } from "../plugin-definition-shape";

/** An option the install asks for, as the declaration's format describes it. */
export type InstallOption = PluginPackageInstallOption;

/**
 * Whether the install needs `option`: every option does unless its
 * declaration says `required: false`. The one reading of the key, for the
 * install, its plan and an update alike.
 */
export function isRequired(option: InstallOption): boolean {
  return option.required !== false;
}

/** What goes into the config for a package: which export, bound to what, and how it is called. */
export interface Registration {
  /** The export the plugin is, `default` for a default export. */
  exportName: string;
  /** The name a new import binds it to. */
  localName: string;
  /** Whether the export is called to make the plugin. */
  call: boolean;
  /** The options the call is given, which the install asks for. */
  options: Record<string, InstallOption>;
}

/**
 * The name a default export is bound to: `@acme/nextly-plugin-forms` is
 * `forms`, and one that would not start with a letter gets `plugin` in front.
 */
function localNameFor(pkg: string): string {
  const last = pkg.split("/").pop() ?? pkg;
  const camel = last
    .replace(/^nextly-plugin-/, "")
    .replace(/^plugin-/, "")
    .replace(/[-_.]+([a-z0-9])/gi, (_, c: string) => c.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, "");
  return /^[a-z]/i.test(camel) ? camel : `plugin${camel}`;
}

/** The registration for `exportName` of `pkg`. */
function registrationOf(
  pkg: string,
  exportName: string,
  call: boolean,
  options: Record<string, InstallOption>
): Registration {
  return {
    exportName,
    localName: exportName === "default" ? localNameFor(pkg) : exportName,
    call,
    options,
  };
}

/**
 * The registration part of a package's declaration: absent, read, or why it
 * cannot be. Read through the declaration's own reader, so `plugins add` and
 * every other reader of the `nextly` key agree on what it says, and a package
 * with only today's `nextly.plugin` block is read as it always was. A
 * declaration in a format this Nextly does not read is refused here, before
 * anything in it is used.
 */
export function readDeclaration(manifest: {
  name?: unknown;
  nextly?: unknown;
}):
  | { kind: "none" }
  | { kind: "declared"; registration: Registration }
  | { kind: "invalid"; problem: string } {
  const name = typeof manifest.name === "string" ? manifest.name : "";
  const reading = readPluginPackageDeclaration(manifest);
  switch (reading.kind) {
    case "none":
      return { kind: "none" };
    case "newer-format":
      throw pluginDeclarationFormatNewer(name, reading.format, reading.core);
    case "invalid":
      // A declaration with a format that does not hold to it has a refusal
      // of its own; today's block alone is refused in the words, and under
      // the code, it always was, each problem named within the block.
      if (reading.of === "declaration") {
        throw pluginDeclarationMalformed(name, reading.problems);
      }
      return {
        kind: "invalid",
        problem: `Its \`nextly.plugin\` does not parse: ${reading.problems
          .map(problem => problem.replace(/^nextly\.plugin(?:\.|: )/, ""))
          .join("; ")}`,
      };
    case "registration":
    case "declared": {
      const declared =
        reading.kind === "registration"
          ? reading.registration
          : reading.declaration.plugin;
      // A declaration may leave its registration out: the package is then
      // registered by the one plugin its entry exports, as a package that
      // declares nothing is.
      if (declared === undefined) return { kind: "none" };
      return {
        kind: "declared",
        registration: registrationOf(
          name,
          declared.export,
          declared.call === true,
          declared.options ?? {}
        ),
      };
    }
  }
}

/** A plugin definition, as far as the command reads one: its name, which the install takes. */
export interface PluginShape {
  name: string;
  version: string;
}

/**
 * The registration of a package that declares nothing: the one plugin
 * definition its entry exports, under its own name where it has one besides
 * `default`. None, or several, is refused.
 */
export function registrationFromExports(
  pkg: string,
  exports: Record<string, unknown>
): Registration {
  const namesOf = new Map<unknown, string[]>();
  for (const [name, value] of Object.entries(exports)) {
    if (!isPluginDefinition(value)) continue;
    namesOf.set(value, [...(namesOf.get(value) ?? []), name]);
  }
  const found = [...namesOf.values()];
  if (found.length === 1) {
    const names = found[0] ?? [];
    const exportName = names.find(name => name !== "default") ?? "default";
    return registrationOf(pkg, exportName, false, {});
  }
  if (found.length === 0) {
    throw pluginRegistrationUnknown(
      pkg,
      "It has no `nextly.plugin` declaration, and its entry exports no plugin definition as it is; a function that makes one is not called to find out"
    );
  }
  throw pluginRegistrationUnknown(
    pkg,
    `It has no \`nextly.plugin\` declaration, and its entry exports ${found.length} plugin definitions (${found.map(names => names[0]).join(", ")})`
  );
}

/** Whether `value` is an address a site is reached at. */
function isWebAddress(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** Why `value` is not a valid `option`, or nothing when it is. */
function invalidValue(
  name: string,
  option: InstallOption,
  value: string
): string | undefined {
  if (value.trim() === "") return `${name} is empty`;
  if (option.format === "url" && !isWebAddress(value)) {
    return `${name} must be a full web address, such as https://example.com, and "${value}" is not one`;
  }
  return undefined;
}

/** Asks for one option's value at the terminal. */
export type AskOption = (
  name: string,
  option: InstallOption
) => Promise<string>;

/** The values given as `--option <name>=<value>`, each checked against the declaration. */
function givenOptions(
  pkg: string,
  declared: Record<string, InstallOption>,
  given: readonly string[]
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const flag of given) {
    const at = flag.indexOf("=");
    if (at <= 0) {
      throw pluginOptionInvalid(
        pkg,
        `"--option ${flag}" gives no value: write it as <name>=<value>`
      );
    }
    const name = flag.slice(0, at).trim();
    const value = flag.slice(at + 1).trim();
    const option = declared[name];
    if (option === undefined) throw unknownOption(pkg, declared, name);
    if (name in values) {
      throw pluginOptionInvalid(pkg, `${name} was given more than once`);
    }
    const problem = invalidValue(name, option, value);
    if (problem !== undefined) throw pluginOptionInvalid(pkg, problem);
    values[name] = value;
  }
  return values;
}

/** The refusal of an option the plugin does not ask for. */
function unknownOption(
  pkg: string,
  declared: Record<string, InstallOption>,
  name: string
) {
  const asked = Object.keys(declared);
  return pluginOptionInvalid(
    pkg,
    asked.length === 0
      ? `It asks for no options, and was given ${name}`
      : `It asks for ${asked.join(", ")}, not ${name}`
  );
}

/**
 * What a run gave for the options: the value of each `--option
 * <name>=<value>`, checked against the declaration, and the required options
 * it left out, in the order the declaration lists them. An option the plugin
 * does not ask for, one given twice or without a value, or a value of the
 * wrong format is refused here. An optional one left out is in neither: it
 * has no value, so nothing is written for it, and it is not missing.
 */
export function givenForRun(
  pkg: string,
  registration: Registration,
  given: readonly string[]
): { values: Record<string, string>; missing: string[] } {
  const values = givenOptions(pkg, registration.options, given);
  const missing = Object.entries(registration.options)
    .filter(([name, option]) => !(name in values) && isRequired(option))
    .map(([name]) => name);
  return { values, missing };
}

/**
 * The refusal of a run that left out required options with no one to ask:
 * each named, with the command that gives them and the entry it writes, a
 * placeholder where a value is still to come, so the refusal shows the exact
 * flag and the exact config line.
 */
export function missingOptionsRefusal(
  pkg: string,
  registration: Registration,
  given: readonly string[],
  run: { values: Record<string, string>; missing: readonly string[] }
): CliError {
  const shown = { ...run.values };
  for (const name of run.missing) shown[name] = "<value>";
  return pluginOptionMissing(
    pkg,
    run.missing.map(name => ({
      name,
      description: registration.options[name]?.description ?? name,
    })),
    {
      command: [
        `nextly plugins add ${pkg}`,
        ...given.map(flag => `--option ${shellWord(flag)}`),
        ...run.missing.map(name => `--option ${name}=<value>`),
      ].join(" "),
      entry: entryText(registration, registration.localName, shown),
    }
  );
}

/**
 * The value of each option the run gives (`givenForRun`), with each required
 * one left out asked for through `ask` when someone can answer, and refused
 * when no one can. An optional one left out is neither asked for nor refused.
 */
export async function settleOptions(
  pkg: string,
  registration: Registration,
  given: readonly string[],
  ask?: AskOption
): Promise<Record<string, string>> {
  const run = givenForRun(pkg, registration, given);
  const { values } = run;
  if (run.missing.length === 0) return values;
  if (ask === undefined) {
    throw missingOptionsRefusal(pkg, registration, given, run);
  }
  for (const name of run.missing) {
    const option = registration.options[name];
    if (option === undefined) continue;
    const value = (await ask(name, option)).trim();
    const problem = invalidValue(name, option, value);
    if (problem !== undefined) throw pluginOptionInvalid(pkg, problem);
    values[name] = value;
  }
  return values;
}

/** Whether a given value is fine for `option`, for a prompt to check as it is typed. */
export function optionProblem(
  name: string,
  option: InstallOption,
  value: string
): string | undefined {
  return invalidValue(name, option, value.trim());
}

/**
 * What the call is given: the options that have a value, in the order the
 * declaration lists them, or nothing when none has. An optional option left
 * out has no value, so it is not given. The one answer for the entry written
 * into the config and the call that makes the plugin, so the plugin checked
 * is the plugin written.
 */
function callOptions(
  registration: Registration,
  values: Record<string, string>
): Record<string, string> | undefined {
  const given = Object.keys(registration.options).flatMap(name => {
    const value = values[name];
    return value === undefined ? [] : [[name, value] as const];
  });
  return given.length === 0 ? undefined : Object.fromEntries(given);
}

/** The options as an object literal, or nothing when the call is given none. */
function optionsLiteral(
  registration: Registration,
  values: Record<string, string>
): string {
  const options = callOptions(registration, values);
  if (options === undefined) return "";
  const entries = Object.entries(options).map(
    ([name, value]) => `${name}: ${JSON.stringify(value)}`
  );
  return `{ ${entries.join(", ")} }`;
}

/** The entry `plugins` gets: the export as it is, or called with its options. */
export function entryText(
  registration: Registration,
  local: string,
  values: Record<string, string>
): string {
  return registration.call
    ? `${local}(${optionsLiteral(registration, values)})`
    : local;
}

/**
 * The plugin the registration makes from the package's exports: the export
 * itself, or what calling it with the options returns. Made before the config
 * is touched, so a declaration that names the wrong export, or a plugin that
 * refuses its options, leaves the file as it was.
 */
export async function pluginFrom(
  pkg: string,
  exports: Record<string, unknown>,
  registration: Registration,
  values: Record<string, string>
): Promise<PluginShape> {
  // The same question a plugin's own suite asks of its entry, in the same
  // words: whether the export is there, and a function when it is called.
  const problem = registrationTargetProblem(
    { export: registration.exportName, call: registration.call },
    exports
  );
  if (problem !== undefined) throw pluginDeclarationInvalid(pkg, problem);
  const exported = exports[registration.exportName];
  let made: unknown = exported;
  if (registration.call) {
    const options = callOptions(registration, values);
    try {
      made = await (exported as (options?: unknown) => unknown)(
        ...(options === undefined ? [] : [options])
      );
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      throw pluginOptionInvalid(
        pkg,
        `The plugin refused the options it was given: ${said}`
      );
    }
  }
  if (!isPluginDefinition(made)) {
    throw pluginDeclarationInvalid(
      pkg,
      registration.call
        ? `calling ${registration.exportName} does not return a plugin definition`
        : `${registration.exportName} is not a plugin definition`
    );
  }
  return made;
}
