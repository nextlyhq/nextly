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
 * declaration as data; nothing in it runs the plugin's code.
 *
 * @experimental The plan document's shape may change before plugin installs
 *   are stable; a change a reader would misread is a new version of
 *   `nextly.plugins.add`.
 *
 * @module cli/commands/plugins-add/plan
 */
import { z } from "zod";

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
  type PluginContentTarget,
  type PluginDatabaseKind,
  type PluginPackageDeclaration,
} from "../../../plugins/declaration/format";
import type { PluginPackageDeclarationReading } from "../../../plugins/declaration/read";

/** The env file a plugin's variables are added to on the person's machine. */
const PLUGIN_ENV_FILE = ".env.local";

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
   * registered by the plugin its entry exports, read once it is installed.
   */
  change: z.enum(["add", "listed", "by-hand", "from-entry"]),
  /** The entry `plugins` gets, such as `seoPlugin()`. */
  entry: z.string().nullable(),
  /** The change as a diff: each line `+ ` added or `- ` removed. */
  diff: z.array(z.string()),
  byHand: z.array(z.string()),
  reason: z.string().nullable(),
});

const ENV_VAR = z.object({
  name: z.string(),
  file: z.string(),
  description: z.string(),
  required: z.boolean(),
  secret: z.boolean(),
  /** Every variable is added without a value, for the person to fill in. */
  toFillIn: z.literal(true),
});

const FILE = z.object({
  path: z.string(),
  /** `add`: copied from the package, never over a file of yours; `wrap`: an existing file wrapped. */
  change: z.enum(["add", "wrap"]),
  from: z.string().nullable(),
  wrapper: z.string().nullable(),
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
 * What this release's apply does itself: none of the three yet, so the plan
 * marks each as the person's to do, in its text and in this flag.
 */
const BY_NEXTLY_TODAY: z.infer<typeof BY_NEXTLY> = {
  backup: false,
  files: false,
  env: false,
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
 * declaration checked against the installed plugin, the config, the build
 * step, the types, the config loaded with the plugin in it, the database, and
 * the health check.
 */
export const PLUGIN_ADD_APPLY_STEPS = [
  "install",
  "declaration",
  "config",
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
  outcome: z.enum(["passed", "failed", "left-to-build", "not-run"]),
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

/** `"a"`, `"a and b"`, `"a, b and c"`. */
function allOf(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
}

/** A content target in words: a slug as it is, or "every collection and single, except …". */
function targetText(target: PluginContentTarget): string {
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

/**
 * What the declaration says the plugin may access, one plain phrase each: the
 * content it reads and writes, the public addresses it adds, the hosts it
 * calls, the secrets it keeps, and whether it reaches the database directly or
 * decides who is signed in.
 */
export function accessPhrases(
  access: PluginPackageDeclaration["access"]
): string[] {
  if (access === undefined) return ["declares no access beyond its own data"];
  const phrases = [
    ...(access.content?.reads?.length
      ? [`reads ${allOf(access.content.reads.map(targetText))}`]
      : []),
    ...(access.content?.writes?.length
      ? [`writes ${allOf(access.content.writes.map(targetText))}`]
      : []),
    ...(access.publicAddresses?.length
      ? [`adds ${allOf(access.publicAddresses)}`]
      : []),
    ...(access.outbound?.length ? [`calls ${allOf(access.outbound)}`] : []),
    ...(access.secrets?.length
      ? [`keeps secrets: ${allOf(access.secrets)}`]
      : []),
    ...(access.rawSql === true ? ["reaches the database directly"] : []),
    ...(access.login === true ? ["decides who is signed in"] : []),
  ];
  return phrases.length === 0
    ? ["declares no access beyond its own data"]
    : phrases;
}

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

/** The env section: each variable the plugin reads, to fill in, in the local env file. */
function envOf(
  declaration: PluginPackageDeclaration | undefined
): PluginAddPlan["env"] {
  return (declaration?.env ?? []).map(variable => ({
    name: variable.name,
    file: PLUGIN_ENV_FILE,
    description: variable.description,
    required: variable.required,
    secret: variable.secret,
    toFillIn: true as const,
  }));
}

/** The files section: each file copied from the package, or an existing one wrapped. */
function filesOf(
  declaration: PluginPackageDeclaration | undefined
): PluginAddPlan["files"] {
  return (declaration?.files ?? []).map(file =>
    "from" in file
      ? {
          path: file.to,
          change: "add" as const,
          from: file.from,
          wrapper: null,
        }
      : {
          path: file.to,
          change: "wrap" as const,
          from: null,
          wrapper: file.wrapper.export,
        }
  );
}

/** What the plugin adds and runs, read from its declaration: none of it for a package without one. */
function declaredOf(
  declaration: PluginPackageDeclaration | undefined
): Pick<
  PluginAddPlan,
  "env" | "files" | "schema" | "steps" | "commands" | "agentTools" | "access"
> {
  return {
    env: envOf(declaration),
    files: filesOf(declaration),
    schema: schemaOf(declaration),
    steps: {
      install: declaration?.steps?.install ?? false,
      uninstall: declaration?.steps?.uninstall ?? false,
    },
    commands: declaration?.commands ?? [],
    agentTools: declaration?.agentTools ?? [],
    access: declaration === undefined ? [] : accessPhrases(declaration.access),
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
    ...declaredOf(declaration),
    build: input.build,
    byNextly: { ...BY_NEXTLY_TODAY },
    notes: [...input.notes],
    applyCommand: input.applyCommand ?? null,
  };
}

/** The width of a plan line's label, so the values line up as a column. */
const LABEL_WIDTH = 13;

/**
 * One plan line: its mark (`+` adds, `~` changes, `!` needs the person, blank
 * for a fact), label and value. A label wider than the column, such as
 * `nextly.config.ts`, keeps two spaces before its value.
 */
function planLine(mark: "+" | "~" | " " | "!", label: string, value: string) {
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

/** What a line the person does themselves ends with, until the apply does it. */
const YOURSELF = "add it yourself for now";

/** An env var's line: added by Nextly, or the person's to add until it is. */
function envLine(
  variable: PluginAddPlan["env"][number],
  byNextly: boolean
): string {
  const fill = `${variable.secret ? "secret, " : ""}to fill in`;
  return byNextly
    ? planLine("+", variable.file, `${variable.name}=  (${fill})`)
    : planLine("!", variable.file, `${variable.name}=  (${fill}; ${YOURSELF})`);
}

/** A project file's line: added or wrapped by Nextly, or the person's to do until it is. */
function fileLine(
  file: PluginAddPlan["files"][number],
  byNextly: boolean
): string {
  if (file.change === "add") {
    return byNextly
      ? planLine("+", "file", `${file.path} (from the package)`)
      : planLine("!", "file", `${file.path} from the package (${YOURSELF})`);
  }
  const wrapper = file.wrapper ?? "";
  return byNextly
    ? planLine("~", "file", `${file.path} wrapped in ${wrapper}`)
    : planLine(
        "!",
        "file",
        `${file.path}: wrap its export in ${wrapper} (do it yourself for now)`
      );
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
    ...plan.env.map(variable => envLine(variable, plan.byNextly.env)),
    ...plan.files.map(file => fileLine(file, plan.byNextly.files)),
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
    buildLine(plan.build),
    ...plan.notes,
    ...(plan.applyCommand === null
      ? []
      : [`Agents: ${plan.applyCommand} applies exactly this plan.`]),
    PLAN_CLOSING_LINE,
  ];
}

/** Each step of the apply by the word its line starts with. */
const STEP_LABELS: Readonly<Record<PluginAddApplyStep, string>> = {
  install: "install",
  declaration: "declaration",
  config: "config",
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
  if (applied.status === "done") {
    return [
      "Applied",
      ...steps,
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
