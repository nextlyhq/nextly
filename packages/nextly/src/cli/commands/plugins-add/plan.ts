/**
 * The plan `nextly plugins add` shows before it changes anything: one
 * document, made from the plugin's declaration and the site as they are now,
 * read by a person as text and by a script or an agent as data (`--json`).
 *
 * Its sections, in order: the tier (with, for a Labs plugin that graduated,
 * the Official package it became), the fit check's result, every package with
 * its exact version, the change to `nextly.config.ts` as a diff, the env vars
 * to fill in, the project files, the tables and collections with their
 * migrations and a backup first, the install step the plugin runs on the
 * database, the commands and agent tools it adds, what it may access, and the
 * step in the build that applies it. Every section is laid out from the
 * declaration as data; nothing in it runs the plugin's code. Beside what it
 * may access, the plan names each line the person adds to `nextly.config.ts`
 * before the plugin may reach the database directly or decide who is signed
 * in: the command never adds those, and does not apply a plan that needs one.
 *
 * @experimental The plan document's shape may change before plugin installs
 *   are stable; a change a reader would misread is a new version of
 *   `nextly.plugins.add`.
 *
 * @module cli/commands/plugins-add/plan
 */
import { z } from "zod";

import { CODING_TOOLS_REFRESH } from "../../../operations/core/upgrade/coding-tools-refresh";
import {
  PLUGIN_CATALOGUE,
  type PluginCatalogueEntry,
} from "../../../plugins/catalogue/catalogue";
import type { PluginLookAlike } from "../../../plugins/catalogue/look-alike";
import {
  PLUGIN_TIER_LABELS,
  type PluginTier,
} from "../../../plugins/catalogue/tier";
import type {
  PluginSiteFacts,
  PluginSiteFit,
} from "../../../plugins/declaration/fits-site";
import {
  PLUGIN_DATABASE_KINDS,
  type PluginDatabaseKind,
  type PluginPackageDeclaration,
} from "../../../plugins/declaration/format";
import type { PluginPackageDeclarationReading } from "../../../plugins/declaration/read";
import {
  NO_PLUGIN_CONSENT,
  type PluginConsent,
} from "../../../plugins/plugin-consent";
import { placeholderNote } from "../../../shared/lib/shell-word";

import {
  accessWords,
  allOf,
  CONSENT_KINDS,
  consentLines,
  consentNeeded,
  targetText,
} from "./access";
import {
  EXAMPLE_ENV_FILE,
  SECRET_DEPLOY_NOTE,
  type PlannedEnvVar,
} from "./env-vars";
import type { PlannedFile } from "./project-files";

/** The line that gives a coding tool the command that applies the plan. */
const agentsLine = (command: string): string =>
  `Agents: ${command} applies exactly this plan.${placeholderNote(command)}`;

/** The line every plan ends with. */
const PLAN_CLOSING_LINE = "--plan shows this plan and changes nothing.";

const PACKAGE = z.object({
  name: z.string(),
  version: z.string(),
  /** Whether `version` is the exact version installed, or a range read without the registry. */
  exact: z.boolean(),
});

const CONFIG = z.object({
  /** The config file, relative to the project, or null where the project has none. */
  file: z.string().nullable(),
  /**
   * `add`: the plugin goes in as `diff` shows; `listed`: the file lists it
   * already; `by-hand`: the file can't be edited safely, so `byHand` gives the
   * lines to add; `from-entry`: the package declares no registration, so it is
   * registered by the plugin its entry exports, read once it is installed;
   * `move`: an update moves the entry's import to another package, as `diff`
   * shows.
   */
  change: z.enum(["add", "listed", "by-hand", "from-entry", "move"]),
  /** The entry `plugins` gets, such as `seoPlugin()`. */
  entry: z.string().nullable(),
  /** The change as a diff: each line `+ ` added or `- ` removed. */
  diff: z.array(z.string()),
  byHand: z.array(z.string()),
  reason: z.string().nullable(),
});

const ENV_VAR = z.object({
  name: z.string(),
  /** The local env file it is added to, or the one that gives it a value. */
  file: z.string(),
  /** The example env file it is added to as well, or null where it is not added. */
  example: z.string().nullable(),
  description: z.string(),
  required: z.boolean(),
  secret: z.boolean(),
  /**
   * `add`: added without a value, never overwriting a line; `set`: `.env` or
   * `.env.local` gives it a value already, which is left as it is;
   * `by-hand`: an env file can't be written, as `reason` says, so the person
   * adds it.
   */
  change: z.enum(["add", "set", "by-hand"]),
  reason: z.string().nullable(),
  /** Whether the person fills in its value: every variable that has none yet. */
  toFillIn: z.boolean(),
});

const FILE = z.object({
  path: z.string(),
  /**
   * `add`: copied from the package; `kept`: a file of yours is there, left as
   * it is, and `byHand` says what to add to it; `wrap`: an existing file's
   * export wrapped in `wrapper`; `wrapped`: wrapped already; `by-hand`: it
   * can't be added or wrapped safely, as `reason` says, and `byHand` gives
   * the lines; `conflict`: a file of yours that stops the plugin working, as
   * `reason` says, named and never deleted.
   */
  change: z.enum(["add", "kept", "wrap", "wrapped", "by-hand", "conflict"]),
  from: z.string().nullable(),
  wrapper: z.string().nullable(),
  byHand: z.array(z.string()),
  reason: z.string().nullable(),
});

const SCHEMA = z.object({
  tables: z.array(z.string()),
  collections: z.array(z.string()),
  singles: z.array(z.string()),
  /** Each content type, or kind of them, it extends, in words. */
  extends: z.array(z.string()),
  /** Whether migrations make any of it, each run with a backup first. */
  migrations: z.boolean(),
  backupFirst: z.boolean(),
});

/**
 * Which of the plan's steps Nextly takes itself when the plan is applied, and
 * which are the person's own until it does: the backup before migrations,
 * the project files and the env vars. A later release that takes one over
 * sets it to true; the document keeps this shape.
 */
const BY_NEXTLY = z.object({
  backup: z.boolean(),
  files: z.boolean(),
  env: z.boolean(),
});

/**
 * What this release's apply does itself: the project files and the env vars,
 * not yet the backup, which the plan marks as the person's to take, in its
 * text and in this flag.
 */
const BY_NEXTLY_TODAY: z.infer<typeof BY_NEXTLY> = {
  backup: false,
  files: true,
  env: true,
};

const BUILD = z.object({
  file: z.literal("package.json"),
  /** `add`: the step goes into the build script; `present`: it is there; `by-hand`: add it yourself. */
  change: z.enum(["add", "present", "by-hand"]),
  step: z.string(),
  reason: z.string().nullable(),
});

/**
 * The steps of the apply, in the order it takes them: the install, the
 * declaration checked against the installed plugin, the config, the env vars,
 * the project files, the record of the access approved, the build step, the
 * types, the config loaded with the plugin in it, the database, and the
 * health check.
 */
export const PLUGIN_ADD_APPLY_STEPS = [
  "install",
  "declaration",
  "config",
  "env",
  "files",
  "access",
  "build",
  "types",
  "load",
  "database",
  "health",
] as const;

/** @experimental One step of the apply. */
export type PluginAddApplyStep = (typeof PLUGIN_ADD_APPLY_STEPS)[number];

const APPLIED_STEP = z.object({
  step: z.enum(PLUGIN_ADD_APPLY_STEPS),
  /**
   * `done`; `skipped` where there was nothing to do; `left-to-build` for the
   * database where the build applies it; `failed`; `not-run` after a failure
   * or a stop.
   */
  outcome: z.enum(["done", "skipped", "left-to-build", "failed", "not-run"]),
  detail: z.string().nullable(),
});

const HEALTH_ITEM = z.object({
  check: z.string(),
  /** `warned`: passed, with something the person should know, such as a file of theirs that stops the plugin working. */
  outcome: z.enum(["passed", "warned", "failed", "left-to-build", "not-run"]),
  detail: z.string().nullable(),
});

/**
 * What the apply did, in the plan's own terms: each step and how it ended,
 * the packages as installed, the health check, the files put back after a
 * failure or a stop, where what was done differs from the plan shown, what to
 * do next, and how to remove the plugin again.
 */
const APPLIED = z.object({
  status: z.enum(["done", "failed", "stopped"]),
  steps: z.array(APPLIED_STEP),
  /** The step that failed or was stopped, or null when the run is done. */
  failedStep: z.enum(PLUGIN_ADD_APPLY_STEPS).nullable(),
  reason: z.string().nullable(),
  /** Each package as the install left it in `node_modules`. */
  packages: z.array(z.object({ name: z.string(), version: z.string() })),
  health: z.array(HEALTH_ITEM),
  /** Each project file put back as it was, after a failure or a stop. */
  restored: z.array(z.string()),
  /** Whether `node_modules` was installed again from the restored lockfile. */
  reinstalled: z.boolean(),
  /** Each way what was done differs from the plan shown, in words. */
  differences: z.array(z.string()),
  /** What to do next, once the run is done. */
  next: z.array(z.string()),
  /** How to remove the plugin again, once the run is done. */
  remove: z.string().nullable(),
});

/** @experimental What the apply did, in the plan's terms. */
export type PluginAddApplied = z.infer<typeof APPLIED>;

/**
 * @experimental The plan document: what `nextly plugins add` will do, read
 * before it does any of it. `--json` gives it as the result of
 * `nextly.plugins.add/1`; a run that applies it adds `applied`, what it did.
 */
export const PLUGIN_ADD_PLAN_SCHEMA = z.object({
  plugin: z.object({
    package: z.string(),
    /** The version that would be added, or null for a folder that names none. */
    version: z.string().nullable(),
    displayName: z.string().nullable(),
    /** Where the package was read from before anything was installed. */
    readFrom: z.enum(["registry", "catalogue", "installed", "folder"]),
  }),
  tier: z.enum(["official", "labs", "community"]),
  tierLabel: z.string(),
  /** A community package named like one of Nextly's, and what it resembles. */
  lookAlike: z
    .object({ kind: z.enum(["package", "scope"]), resembles: z.string() })
    .nullable(),
  /** For a community package: who published it, its downloads last week and its first publish. */
  community: z
    .object({
      publisher: z.string().nullable(),
      weeklyDownloads: z.number().int().nullable(),
      firstPublished: z.string().nullable(),
    })
    .nullable(),
  fit: z.object({
    /** False for a package that declares no needs, whose fit can't be read. */
    checked: z.boolean(),
    fits: z.boolean(),
    nextlyVersion: z.string(),
    database: z.enum(PLUGIN_DATABASE_KINDS).nullable(),
    reasons: z.array(z.string()),
  }),
  /** Where the plugin is in the configuration already, the version there. */
  alreadyAdded: z.object({ version: z.string() }).nullable(),
  /** For a plugin already added: the newest version that is newer and fits. */
  newerVersion: z.string().nullable(),
  /** For a Labs plugin that has graduated: the Official package it moved to. */
  graduatedTo: z.string().nullable(),
  packages: z.array(PACKAGE),
  config: CONFIG,
  env: z.array(ENV_VAR),
  files: z.array(FILE),
  schema: SCHEMA,
  /** Whether the plugin runs an install step on the database, and an uninstall step on removal. */
  steps: z.object({ install: z.boolean(), uninstall: z.boolean() }),
  commands: z.array(z.string()),
  agentTools: z.array(z.string()),
  /** What it may access, one plain phrase each. */
  access: z.array(z.string()),
  /**
   * Each line the person adds to `nextly.config.ts` before the plugin may
   * reach the database directly (`rawSql`), decide who is signed in
   * (`login`) or issue AI-app passes (`aiAppPasses`): the app lists no such
   * access for it yet. Nextly never adds one, and a plan that needs one is
   * not applied.
   */
  consent: z.array(z.object({ kind: z.enum(CONSENT_KINDS), line: z.string() })),
  build: BUILD,
  /** Which of the backup, the files and the env vars Nextly does itself, and which the person does. */
  byNextly: BY_NEXTLY,
  notes: z.array(z.string()),
  /**
   * The command that applies exactly this plan without a question: the
   * package pinned to the exact version shown where it was read from the
   * registry or the catalogue, so it installs that version or is refused; a
   * folder, or a package read from node_modules, as it was given.
   */
  applyCommand: z.string().nullable(),
  /** What the apply did; absent from a plan that was only shown. */
  applied: APPLIED.optional(),
  /**
   * How the coding tools' Nextly entries were brought up to date once the plugin was added, so its
   * commands get their rules; absent from a plan that was only shown, or not applied.
   */
  codingTools: CODING_TOOLS_REFRESH.optional(),
});

/** @experimental The plan document. */
export type PluginAddPlan = z.infer<typeof PLUGIN_ADD_PLAN_SCHEMA>;

/** @experimental The config section, as the command works it out from the config file. */
export type PluginAddPlanConfig = z.infer<typeof CONFIG>;

/** @experimental The build section, as the command works it out from package.json. */
export type PluginAddPlanBuild = z.infer<typeof BUILD>;

/** Each database by the name people know it by. */
const DATABASE_NAMES: Readonly<Record<PluginDatabaseKind, string>> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  sqlite: "SQLite",
};

// Kept importable from here, where the apply's steps read it.
export { allOf };

/**
 * The lines of `before` and `after` as a diff: each line `+ ` added or `- `
 * removed, in order, unchanged lines left out. Configs are short, so the
 * longest common run of lines is found directly.
 */
export function lineDiff(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  // lengths[i][j]: the longest common run of a[i..] and b[j..].
  const lengths = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0)
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] =
        a[i] === b[j]
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (
      i < a.length &&
      (j >= b.length || lengths[i + 1][j] >= lengths[i][j + 1])
    ) {
      // A line taken out comes before the line put in its place, as a diff reads.
      lines.push(`- ${a[i]}`);
      i++;
    } else {
      lines.push(`+ ${b[j]}`);
      j++;
    }
  }
  return lines;
}

/** What the plan is made from: the package as read, the site, and the command's own findings. */
export interface PluginAddPlanInput {
  package: string;
  version: string | undefined;
  readFrom: PluginAddPlan["plugin"]["readFrom"];
  tier: PluginTier;
  lookAlike: PluginLookAlike | undefined;
  community: PluginAddPlan["community"];
  reading: PluginPackageDeclarationReading;
  fit: PluginSiteFit | "unchecked";
  site: PluginSiteFacts;
  /** The plugin's companion packages, each at the version that would be installed. */
  companions: readonly PluginAddPlan["packages"][number][];
  config: PluginAddPlanConfig;
  /** Each env var the declaration names, as the project's env files stand now. */
  env: readonly PlannedEnvVar[];
  /** Each project file the declaration names, as the project stands now. */
  files: readonly PlannedFile[];
  /**
   * What the app lists plugins for in `nextly.config.ts`, as it stands now:
   * none where left out.
   */
  consent?: PluginConsent;
  build: PluginAddPlanBuild;
  alreadyAdded: string | undefined;
  newerVersion: string | undefined;
  notes: readonly string[];
  /**
   * The command that applies exactly this plan without a question: the
   * package at the exact version shown, so a run that applies it later
   * installs what was read, or is refused. None where no version is pinned.
   */
  applyCommand?: string;
}

/** The schema section: what the declaration creates and extends, and whether migrations make it. */
function schemaOf(
  declaration: PluginPackageDeclaration | undefined
): PluginAddPlan["schema"] {
  const schema = {
    tables: declaration?.tables ?? [],
    collections: declaration?.collections ?? [],
    singles: declaration?.singles ?? [],
    extends: (declaration?.extends ?? []).map(targetText),
  };
  const migrations = Object.values(schema).some(list => list.length > 0);
  return { ...schema, migrations, backupFirst: migrations };
}

/** The fit section: whether it was checked, and what it was checked against. */
function fitOf(input: PluginAddPlanInput): PluginAddPlan["fit"] {
  const { fit, site } = input;
  const fits = fit === "unchecked" || fit.fits;
  return {
    checked: fit !== "unchecked",
    fits,
    nextlyVersion: site.nextlyVersion,
    database: site.database ?? null,
    reasons:
      fit === "unchecked" || fit.fits ? [] : fit.reasons.map(r => r.message),
  };
}

/** The env section: each variable the plugin reads, and what adding it does with it. */
function envOf(planned: readonly PlannedEnvVar[]): PluginAddPlan["env"] {
  return planned.map(variable => ({
    ...variable,
    example: variable.change === "add" ? EXAMPLE_ENV_FILE : null,
    toFillIn: variable.change !== "set",
  }));
}

/**
 * The consent section: each kind of access the declaration asks for that the
 * app does not list the plugin for yet, with the line to add. The package's
 * name stands for the plugin's, the name a plugin is published and listed
 * under; a plugin named otherwise meets the same refusal from the config's
 * loader once it is installed, naming its own name, and is put back.
 */
function consentOf(
  declaration: PluginPackageDeclaration | undefined,
  name: string,
  consent: PluginConsent
): PluginAddPlan["consent"] {
  const kinds = consentNeeded(declaration, name, consent);
  const lines = consentLines(kinds, name, consent);
  return kinds.map((kind, at) => ({ kind, line: lines[at] }));
}

/** What the plugin adds and runs, read from its declaration: none of it for a package without one. */
function declaredOf(
  declaration: PluginPackageDeclaration | undefined
): Pick<
  PluginAddPlan,
  "schema" | "steps" | "commands" | "agentTools" | "access"
> {
  return {
    schema: schemaOf(declaration),
    steps: {
      install: declaration?.steps?.install ?? false,
      uninstall: declaration?.steps?.uninstall ?? false,
    },
    commands: declaration?.commands ?? [],
    agentTools: declaration?.agentTools ?? [],
    access: accessWords(declaration),
  };
}

/**
 * @experimental The plan for adding a plugin, as one document. A Labs plugin
 * that has graduated is named so from `catalogue`, the one this release ships
 * unless a caller gives another.
 */
export function pluginAddPlan(
  input: PluginAddPlanInput,
  catalogue: readonly PluginCatalogueEntry[] = PLUGIN_CATALOGUE
): PluginAddPlan {
  const declaration =
    input.reading.kind === "declared" ? input.reading.declaration : undefined;
  const added = input.alreadyAdded;
  const graduatedTo = catalogue.find(
    entry => entry.package === input.package
  )?.graduatedTo;
  return {
    plugin: {
      package: input.package,
      version: input.version ?? null,
      displayName: declaration?.displayName ?? null,
      readFrom: input.readFrom,
    },
    tier: input.tier,
    tierLabel: PLUGIN_TIER_LABELS[input.tier],
    lookAlike: input.lookAlike ?? null,
    community: input.community,
    fit: fitOf(input),
    alreadyAdded: added === undefined ? null : { version: added },
    newerVersion: input.newerVersion ?? null,
    graduatedTo: graduatedTo ?? null,
    packages: [
      ...(input.version === undefined
        ? []
        : [{ name: input.package, version: input.version, exact: true }]),
      ...input.companions,
    ],
    config: input.config,
    env: envOf(input.env),
    files: input.files.map(file => ({ ...file, byHand: [...file.byHand] })),
    ...declaredOf(declaration),
    consent: consentOf(
      declaration,
      input.package,
      input.consent ?? NO_PLUGIN_CONSENT
    ),
    build: input.build,
    byNextly: { ...BY_NEXTLY_TODAY },
    notes: [...input.notes],
    applyCommand: input.applyCommand ?? null,
  };
}

/**
 * What the person does next about the env vars and the project files, once
 * the plan is applied: each variable to fill in, a secret with where to set
 * it for a deploy, and what to add by hand to each file left to them.
 */
export function envAndFileNextSteps(plan: PluginAddPlan): string[] {
  return [
    ...plan.env
      .filter(variable => variable.toFillIn)
      .map(variable => {
        const what =
          variable.change === "by-hand"
            ? `Add ${variable.name}= to ${variable.file} and fill it in`
            : `Fill in ${variable.name} in ${variable.file}`;
        const deploy = variable.secret
          ? ` (secret: ${SECRET_DEPLOY_NOTE})`
          : "";
        return `${what}: ${variable.description}${deploy}`;
      }),
    ...plan.files.flatMap(file => file.byHand),
  ];
}

/** The width of a plan line's label, so the values line up as a column. */
const LABEL_WIDTH = 13;

/**
 * One plan line: its mark (`+` adds, `-` takes out, `~` changes, `!` needs the person, blank
 * for a fact), label and value. A label wider than the column, such as
 * `nextly.config.ts`, keeps two spaces before its value.
 */
function planLine(
  mark: "+" | "-" | "~" | " " | "!",
  label: string,
  value: string
) {
  const gap = " ".repeat(Math.max(2, LABEL_WIDTH - label.length));
  return `  ${mark} ${label}${gap}${value}`;
}

/** The fit line, as the plan opens: what is checked, and what it fits. */
function checkingLine(plan: PluginAddPlan): string {
  const what =
    plan.plugin.version === null
      ? plan.plugin.package
      : `${plan.plugin.package} ${plan.plugin.version}`;
  if (!plan.fit.checked) {
    return `Checking ${what} · it declares no needs, so its fit was not checked`;
  }
  const database =
    plan.fit.database === null ? "" : ` · ${DATABASE_NAMES[plan.fit.database]}`;
  return `Checking ${what} · fits Nextly ${plan.fit.nextlyVersion}${database} ✓`;
}

/** The lines about who stands behind a community package. */
function communityLines(plan: PluginAddPlan): string[] {
  const lines: string[] = [];
  if (plan.lookAlike !== null) {
    lines.push(
      plan.lookAlike.kind === "package"
        ? `Named like Nextly's ${plan.lookAlike.resembles}, but it isn't Nextly's.`
        : `Published under a scope like Nextly's ${plan.lookAlike.resembles}, but it isn't Nextly's.`
    );
  }
  if (plan.community !== null) {
    const { publisher, weeklyDownloads, firstPublished } = plan.community;
    lines.push(
      [
        publisher === null ? "Publisher unknown" : `Published by ${publisher}`,
        weeklyDownloads === null
          ? "downloads unknown"
          : `${weeklyDownloads.toLocaleString("en-US")} downloads last week`,
        firstPublished === null
          ? "first publish unknown"
          : `first published ${firstPublished.slice(0, 10)}`,
      ].join(" · ")
    );
  }
  return lines;
}

/** The config section's lines: the entry, then the diff under it, or the lines to add by hand. */
function configLines(config: PluginAddPlanConfig): string[] {
  const file = config.file ?? "nextly.config.ts";
  switch (config.change) {
    case "add":
      return [
        planLine("+", file, `plugins: [ …, ${config.entry ?? ""} ]`),
        ...config.diff.map(line => `      ${line}`),
      ];
    case "listed":
      return [planLine(" ", file, "lists it already; left as it is")];
    case "move":
      return [
        planLine("~", file, "the plugin's import moves to the new package"),
        ...config.diff.map(line => `      ${line}`),
      ];
    case "from-entry":
      return [
        planLine(
          "+",
          file,
          "the plugin its entry exports, read once it is installed"
        ),
      ];
    case "by-hand":
      return [
        planLine(
          "!",
          file,
          `${config.reason ?? "can't be edited safely"}; add by hand:`
        ),
        ...config.byHand.map(line => `      ${line}`),
      ];
  }
}

/**
 * An env var's line: added with no value, kept where it has one, or the
 * person's to add; a secret says where to set it for a deploy.
 */
function envLine(variable: PluginAddPlan["env"][number]): string {
  if (variable.change === "set") {
    return planLine(
      " ",
      variable.file,
      `${variable.name} has a value; left as it is`
    );
  }
  const notes = [
    `${variable.secret ? "secret, " : ""}to fill in`,
    ...(variable.example === null ? [] : [`also in ${variable.example}`]),
    ...(variable.secret ? [SECRET_DEPLOY_NOTE] : []),
    ...(variable.change === "by-hand"
      ? [`${variable.reason ?? "it can't be written"}, so add it yourself`]
      : []),
  ];
  return planLine(
    variable.change === "add" ? "+" : "!",
    variable.file,
    `${variable.name}=  (${notes.join("; ")})`
  );
}

/** A project file's lines: added, wrapped or kept, or what the person does by hand. */
function fileLines(file: PluginAddPlan["files"][number]): string[] {
  const wrapper = file.wrapper ?? "";
  const byHand = file.byHand.map(line => `      ${line}`);
  switch (file.change) {
    case "add":
      return [planLine("+", "file", `${file.path} (from the package)`)];
    case "wrap":
      return [planLine("~", "file", `${file.path} wrapped in ${wrapper}`)];
    case "wrapped":
      return [
        planLine(" ", "file", `${file.path} is wrapped in ${wrapper} already`),
      ];
    case "kept":
      return [
        planLine(
          "!",
          "file",
          `${file.reason ?? `${file.path} is yours`}; by hand:`
        ),
        ...byHand,
      ];
    case "by-hand":
      return [
        planLine(
          "!",
          "file",
          `${file.reason ?? `${file.path} can't be changed safely`}; add by hand:`
        ),
        ...byHand,
      ];
    case "conflict":
      return [
        planLine(
          "!",
          "file",
          `${file.path} is yours and stops the plugin working: ${file.reason ?? ""}. It is kept, never deleted.`
        ),
      ];
  }
}

/**
 * The schema section's lines, the first carrying the migrations and the
 * backup: taken by Nextly, or the person's to take until it is.
 */
function schemaLines(
  schema: PluginAddPlan["schema"],
  backupByNextly: boolean
): string[] {
  const lines = [
    ...(schema.tables.length > 0
      ? [planLine("+", "tables", schema.tables.join(", "))]
      : []),
    ...(schema.collections.length > 0
      ? [planLine("+", "collections", schema.collections.join(", "))]
      : []),
    ...(schema.singles.length > 0
      ? [planLine("+", "singles", schema.singles.join(", "))]
      : []),
    ...(schema.extends.length > 0
      ? [planLine("~", "extends", schema.extends.join("; "))]
      : []),
  ];
  if (lines.length > 0 && schema.backupFirst) {
    lines[0] = backupByNextly
      ? `${lines[0]} → migrations, a backup first`
      : `${lines[0]} → migrations; back up your database first`;
  }
  return lines;
}

/** The build section's line. */
function buildLine(build: PluginAddPlanBuild): string {
  switch (build.change) {
    case "add":
      return planLine("+", "build", `${build.step}, after nextly migrate`);
    case "present":
      return planLine(" ", "build", `runs ${build.step} already`);
    case "by-hand":
      return planLine(
        "!",
        "build",
        `${build.reason ?? "can't be edited"}; add "${build.step}" after nextly migrate`
      );
  }
}

/**
 * @experimental The plan as a person reads it: the tier, the fit line, then
 * each section in the order the sample plan gives them, and the line saying
 * `--plan` shows it and changes nothing.
 */
export function pluginAddPlanText(plan: PluginAddPlan): string[] {
  const heading =
    plan.plugin.displayName === null
      ? plan.tierLabel
      : `${plan.tierLabel} · ${plan.plugin.displayName}`;
  const packages = plan.packages.map(each =>
    planLine(
      "+",
      "package",
      `${each.name}@${each.version}${each.exact ? " (exact)" : ""}`
    )
  );
  const already =
    plan.alreadyAdded === null
      ? []
      : [
          `${plan.plugin.package} ${plan.alreadyAdded.version} is already added to this site.`,
          ...(plan.newerVersion === null
            ? []
            : [`Version ${plan.newerVersion} is newer and fits this site.`]),
        ];
  // A graduated plugin is named right under the heading, before anything is
  // read about the package, so the Official one is seen first.
  const graduated =
    plan.graduatedTo === null
      ? []
      : [
          `${plan.plugin.package} has graduated: it is now the Official plugin ${plan.graduatedTo}. Add that instead: nextly plugins add ${plan.graduatedTo}`,
        ];
  return [
    heading,
    ...graduated,
    ...communityLines(plan),
    checkingLine(plan),
    ...already,
    "Plan",
    ...packages,
    ...configLines(plan.config),
    ...plan.env.map(envLine),
    ...plan.files.flatMap(fileLines),
    ...schemaLines(plan.schema, plan.byNextly.backup),
    ...(plan.steps.install
      ? [planLine("+", "database", "runs its install step")]
      : []),
    ...(plan.commands.length > 0
      ? [planLine("+", "commands", plan.commands.join(" · "))]
      : []),
    ...(plan.agentTools.length > 0
      ? [planLine("+", "agent tools", plan.agentTools.join(" · "))]
      : []),
    ...(plan.access.length > 0
      ? [planLine(" ", "access", plan.access.join("; "))]
      : []),
    ...consentPlanLines(plan.consent),
    buildLine(plan.build),
    ...plan.notes,
    ...(plan.applyCommand === null ? [] : [agentsLine(plan.applyCommand)]),
    PLAN_CLOSING_LINE,
  ];
}

/**
 * The consent section's lines: each line the person adds to
 * `nextly.config.ts`, then that Nextly never adds it and applies the plan
 * once it is there.
 */
function consentPlanLines(consent: PluginAddPlan["consent"]): string[] {
  if (consent.length === 0) return [];
  return [
    ...consent.map(each =>
      planLine("!", "your line", `add to nextly.config.ts: ${each.line}`)
    ),
    consent.length === 1
      ? "      Nextly never adds this line itself. Add it, then run the add again."
      : "      Nextly never adds these lines itself. Add them, then run the add again.",
  ];
}

/**
 * The question that approves the plan, access included: for an Official
 * plugin, "Apply this plan?"; for a Labs or Community plugin the question
 * names its tier, then what it may access again, beside "Apply".
 */
export function pluginAddApprovalQuestion(plan: PluginAddPlan): string {
  if (plan.tier === "official") return "Apply this plan?";
  // The tier by its first word, as its label in the plan's heading starts.
  const tier = plan.tierLabel.split(" · ")[0];
  return `Apply this plan? This ${tier} plugin ${plan.access.join("; ")}.`;
}

/** Each step of the apply by the word its line starts with. */
const STEP_LABELS: Readonly<Record<PluginAddApplyStep, string>> = {
  install: "install",
  declaration: "declaration",
  config: "config",
  env: "env",
  files: "files",
  access: "access",
  build: "build",
  types: "types",
  load: "load",
  database: "database",
  health: "health",
};

/** The mark a step's line starts with, by how it ended. */
const OUTCOME_MARKS: Readonly<
  Record<PluginAddApplied["steps"][number]["outcome"], string>
> = {
  done: "✓",
  skipped: "·",
  "left-to-build": "→",
  failed: "✗",
  "not-run": " ",
};

/** What a step did, in words, where its detail says nothing more. */
const OUTCOME_WORDS: Readonly<
  Record<PluginAddApplied["steps"][number]["outcome"], string>
> = {
  done: "done",
  skipped: "nothing to do",
  "left-to-build": "left to the build",
  failed: "failed",
  "not-run": "not run",
};

/**
 * Where what the run did differs from the plan shown: a package installed at
 * another version, a config the plan showed changing that was left as it
 * was, a build step not added, the database left to the build.
 */
export function differencesFromPlan(
  plan: PluginAddPlan,
  applied: Pick<PluginAddApplied, "packages" | "steps">
): string[] {
  const differences: string[] = [];
  for (const planned of plan.packages) {
    const got = applied.packages.find(each => each.name === planned.name);
    if (got !== undefined && got.version !== planned.version) {
      differences.push(
        `${planned.name} was installed at ${got.version}; the plan showed ${planned.version}.`
      );
    }
  }
  const outcome = (step: PluginAddApplyStep) =>
    applied.steps.find(each => each.step === step)?.outcome;
  if (plan.config.change === "add" && outcome("config") === "skipped") {
    differences.push(
      `${plan.config.file ?? "nextly.config.ts"} registers the plugin already, so it was left as it was.`
    );
  }
  if (plan.build.change === "add" && outcome("build") === "skipped") {
    differences.push(
      "The build script was not changed: it runs the step already, or can't be edited."
    );
  }
  if (
    (plan.schema.migrations || plan.steps.install) &&
    outcome("database") === "left-to-build"
  ) {
    differences.push(
      "The database was left to the build, which applies the plugin's schema and install step."
    );
  }
  return differences;
}

/**
 * @experimental The result as a person reads it, after the plan: each step
 * and how it ended, where it differs from the plan, then on success what to
 * do next and how to remove the plugin again, or on a failure or a stop the
 * step and why, and the files put back.
 */
export function pluginAddResultText(applied: PluginAddApplied): string[] {
  const steps = applied.steps.map(each => {
    const label = STEP_LABELS[each.step];
    const gap = " ".repeat(Math.max(2, LABEL_WIDTH - label.length));
    return `  ${OUTCOME_MARKS[each.outcome]} ${label}${gap}${each.detail ?? OUTCOME_WORDS[each.outcome]}`;
  });
  const differences =
    applied.differences.length === 0
      ? []
      : ["Differs from the plan", ...applied.differences.map(d => `  ${d}`)];
  // What the health check passed with a warning, such as a file of the
  // person's own that stops the plugin working, under the step that found it.
  const warned = applied.health
    .filter(each => each.outcome === "warned")
    .map(each => `      ! ${each.detail ?? each.check}`);
  if (applied.status === "done") {
    return [
      "Applied",
      ...steps,
      ...warned,
      ...differences,
      "Done.",
      ...(applied.next.length === 0
        ? []
        : ["Next", ...applied.next.map(line => `  ${line}`)]),
      ...(applied.remove === null ? [] : [`To remove it: ${applied.remove}`]),
    ];
  }
  const restored =
    applied.restored.length === 0
      ? ["No project file had changed."]
      : [`Put back as they were: ${applied.restored.join(", ")}.`];
  return [
    "Applied",
    ...steps,
    ...differences,
    applied.status === "stopped"
      ? `Stopped at ${STEP_LABELS[applied.failedStep ?? "install"]}.`
      : `Failed at ${STEP_LABELS[applied.failedStep ?? "install"]}: ${applied.reason ?? "it did not finish"}`,
    ...restored,
    ...(applied.reinstalled
      ? ["node_modules was installed again from the restored lockfile."]
      : []),
  ];
}

// ── The update: what changes between the version a site has and a newer one ──

/** Names one version has that the other does not. */
const NAMES_CHANGE = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
});

/**
 * What an update changes, read from the two versions' declarations: the
 * package and version it moves from and to, and each name the newer one adds
 * or no longer has.
 */
const UPDATE = z.object({
  /** `version`: a newer version of the same package; `graduation`: a Labs plugin's Official package. */
  kind: z.enum(["version", "graduation"]),
  from: z.object({ package: z.string(), version: z.string() }),
  to: z.object({ package: z.string(), version: z.string().nullable() }),
  tables: NAMES_CHANGE,
  collections: NAMES_CHANGE,
  singles: NAMES_CHANGE,
  extends: NAMES_CHANGE,
  commands: NAMES_CHANGE,
  agentTools: NAMES_CHANGE,
  /**
   * What it may access, one plain phrase each, as the plan words it: `added`
   * is what the approved record does not hold, which the update asks for
   * again; `removed` what the older version declared and the newer does not.
   */
  access: NAMES_CHANGE,
  /** The env vars the newer version reads that the older one did not. */
  env: z.array(z.string()),
  /** The project files the newer version declares that the older one did not. */
  files: z.array(z.string()),
});

/** @experimental What an update changes. */
export type PluginUpdateChanges = z.infer<typeof UPDATE>;

/**
 * @experimental The plan document of `nextly plugins update`: the plan for the
 * newer version, as `nextly plugins add` makes it, with its env vars and files
 * narrowed to the ones the update adds, and `update`, what changes. `--json`
 * gives it inside the result of `nextly.plugins.update/1`.
 */
export const PLUGIN_UPDATE_PLAN_SCHEMA = PLUGIN_ADD_PLAN_SCHEMA.extend({
  update: UPDATE,
});

/** @experimental The plan document of an update. */
export type PluginUpdatePlan = z.infer<typeof PLUGIN_UPDATE_PLAN_SCHEMA>;

/** What `after` has that `before` does not, and the other way round, each in order. */
function namesChange(
  before: readonly string[],
  after: readonly string[]
): PluginUpdateChanges["tables"] {
  return {
    added: after.filter(name => !before.includes(name)),
    removed: before.filter(name => !after.includes(name)),
  };
}

/**
 * @experimental What changes from the declaration a site has (`before`) to
 * the newer one (`after`), with `newAccess`, the newer one's access the
 * approved record does not hold; a package that declares nothing counts as
 * declaring nothing.
 */
export function pluginUpdateChanges(input: {
  kind: PluginUpdateChanges["kind"];
  from: PluginUpdateChanges["from"];
  to: PluginUpdateChanges["to"];
  before: PluginPackageDeclaration | undefined;
  after: PluginPackageDeclaration | undefined;
  newAccess: readonly string[];
}): PluginUpdateChanges {
  const was = declaredOf(input.before);
  const now = declaredOf(input.after);
  const envOf = (declaration: PluginPackageDeclaration | undefined) =>
    (declaration?.env ?? []).map(variable => variable.name);
  const filesOf = (declaration: PluginPackageDeclaration | undefined) =>
    (declaration?.files ?? []).map(file => file.to);
  return {
    kind: input.kind,
    from: input.from,
    to: input.to,
    tables: namesChange(was.schema.tables, now.schema.tables),
    collections: namesChange(was.schema.collections, now.schema.collections),
    singles: namesChange(was.schema.singles, now.schema.singles),
    extends: namesChange(was.schema.extends, now.schema.extends),
    commands: namesChange(was.commands, now.commands),
    agentTools: namesChange(was.agentTools, now.agentTools),
    access: {
      added: [...input.newAccess],
      removed:
        input.before === undefined || input.after === undefined
          ? []
          : namesChange(was.access, now.access).removed,
    },
    env: namesChange(envOf(input.before), envOf(input.after)).added,
    files: namesChange(filesOf(input.before), filesOf(input.after)).added,
  };
}

/**
 * The file changes an update shows whatever version declared the file: the
 * ones the apply makes (a copy or a wrap) and the ones left to the person.
 * A file found as the older version left it (`kept`, `wrapped`) is shown only
 * where the newer version declares it anew.
 */
const FILE_CHANGES_ALWAYS_SHOWN: ReadonlySet<PlannedFile["change"]> = new Set([
  "add",
  "wrap",
  "by-hand",
  "conflict",
]);

/**
 * The env var changes an update shows whatever version declared the
 * variable, by the same rule: one the apply adds and one left to the person.
 * One with a value already (`set`) is shown only where it is new.
 */
const ENV_CHANGES_ALWAYS_SHOWN: ReadonlySet<
  PluginAddPlan["env"][number]["change"]
> = new Set(["add", "by-hand"]);

/**
 * @experimental The plan of an update: `plan`, made for the newer version as
 * `nextly plugins add` makes it, with its env vars and files narrowed to the
 * ones the apply writes or leaves to the person, and `changes`. A
 * file is kept by the path the add resolved for it, which may differ from
 * the one declared (`next.config.mjs` for `next.config.ts`), so every file
 * the apply writes is in the plan and in the copy it puts back.
 */
export function pluginUpdatePlan(
  plan: PluginAddPlan,
  changes: PluginUpdateChanges
): PluginUpdatePlan {
  return {
    ...plan,
    env: plan.env.filter(
      variable =>
        ENV_CHANGES_ALWAYS_SHOWN.has(variable.change) ||
        changes.env.includes(variable.name)
    ),
    files: plan.files.filter(
      file =>
        FILE_CHANGES_ALWAYS_SHOWN.has(file.change) ||
        changes.files.includes(file.path)
    ),
    update: changes,
  };
}

/** The lines of one kind of name the update adds (`+`) or no longer declares (`-`, with `gone` said of it). */
function changeLines(
  label: string,
  change: PluginUpdateChanges["tables"],
  gone: string
): string[] {
  return [
    ...(change.added.length > 0
      ? [planLine("+", label, change.added.join(", "))]
      : []),
    ...(change.removed.length > 0
      ? [planLine("-", label, `${change.removed.join(", ")}: ${gone}`)]
      : []),
  ];
}

/**
 * The schema lines of an update: what it adds, with the migrations and the
 * backup on the first; what it no longer declares, kept with its data. A
 * plugin with a schema and nothing new in its names may still bring
 * migrations that change its own tables, so that is said too.
 */
function updateSchemaLines(plan: PluginUpdatePlan): string[] {
  const { update } = plan;
  const kept = "no longer declared; kept with its data";
  const added = [
    ...changeLines("tables", { ...update.tables, removed: [] }, kept),
    ...changeLines("collections", { ...update.collections, removed: [] }, kept),
    ...changeLines("singles", { ...update.singles, removed: [] }, kept),
    ...(update.extends.added.length > 0
      ? [planLine("~", "extends", update.extends.added.join("; "))]
      : []),
  ];
  const backup = plan.byNextly.backup
    ? "a backup first"
    : "back up your database first";
  if (added.length > 0) {
    added[0] = `${added[0]} → migrations; ${backup}`;
  } else if (plan.schema.migrations) {
    added.push(
      planLine(
        "~",
        "database",
        `applies any migrations the new version brings; ${backup}`
      )
    );
  }
  return [
    ...added,
    ...changeLines("tables", { ...update.tables, added: [] }, kept),
    ...changeLines("collections", { ...update.collections, added: [] }, kept),
    ...changeLines("singles", { ...update.singles, added: [] }, kept),
  ];
}

/** The package lines of an update: the version it moves from and to, or the package it moves to. */
function updatePackageLines(plan: PluginUpdatePlan): string[] {
  const { from, to } = plan.update;
  const moved =
    plan.update.kind === "graduation"
      ? [
          planLine("-", "package", `${from.package}@${from.version}`),
          planLine("+", "package", `${to.package}@${to.version ?? ""} (exact)`),
        ]
      : [
          planLine(
            "~",
            "package",
            `${to.package} ${from.version} → ${to.version ?? ""} (exact)`
          ),
        ];
  const companions = plan.packages
    .filter(each => each.name !== to.package)
    .map(each =>
      planLine(
        "+",
        "package",
        `${each.name}@${each.version}${each.exact ? " (exact)" : ""}`
      )
    );
  return [...moved, ...companions];
}

/**
 * @experimental The plan of an update as a person reads it: the tier, a
 * graduation named first, the fit of the newer version, then only what
 * changes, in the order of the add's plan: packages, config, env vars, files,
 * tables with their migrations and the backup, commands and agent tools, and
 * the access the newer version asks for that the older one did not.
 */
export function pluginUpdatePlanText(plan: PluginUpdatePlan): string[] {
  const { update } = plan;
  const heading =
    plan.plugin.displayName === null
      ? plan.tierLabel
      : `${plan.tierLabel} · ${plan.plugin.displayName}`;
  const graduated =
    update.kind === "graduation"
      ? [
          `${update.from.package} has graduated: it is now the Official plugin ${update.to.package}. This update moves the site to it, keeping the plugin's data.`,
        ]
      : [];
  const newAccess = update.access.added;
  return [
    heading,
    ...graduated,
    ...communityLines(plan),
    checkingLine(plan),
    `Updating ${update.from.package} ${update.from.version} → ${update.to.package} ${update.to.version ?? ""}`,
    "Plan",
    ...updatePackageLines(plan),
    ...(plan.config.change === "listed" ? [] : configLines(plan.config)),
    ...plan.env.map(envLine),
    ...plan.files.flatMap(fileLines),
    ...updateSchemaLines(plan),
    ...changeLines("commands", update.commands, "no longer added"),
    ...changeLines("agent tools", update.agentTools, "no longer added"),
    newAccess.length > 0
      ? planLine("+", "access", `new: ${newAccess.join("; ")}`)
      : planLine(" ", "access", "nothing new"),
    ...(plan.build.change === "present" ? [] : [buildLine(plan.build)]),
    ...plan.notes,
    ...(plan.applyCommand === null ? [] : [agentsLine(plan.applyCommand)]),
    PLAN_CLOSING_LINE,
  ];
}
