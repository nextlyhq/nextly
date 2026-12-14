import crypto from "crypto";
import path from "path";

import { execa } from "execa";
import fs from "fs-extra";

import type { Host } from "../plan/values";
import type { DatabaseConfig, EnvGenerationResult } from "../types";
import { readEnvKeys, type EnvKeys } from "../utils/env-file";

import type { GeneratedFiles } from "./generated-files";

/**
 * Generate a cryptographically secure NEXTLY_SECRET.
 */
function generateNextlySecret(): string {
  return crypto.randomBytes(32).toString("base64");
}

/**
 * The diagnostics note, written to a new file and appended to one that does
 * not mention the setting yet.
 *
 * One definition because the two paths write it in different situations and a
 * second copy would let them describe the same setting differently.
 */
const DIAGNOSTICS_BLOCK = `# Development diagnostics (opt-in)
# Uncomment to add a _devDiagnostics field to error responses, carrying the
# log context of an error and the underlying cause, so a failure names itself
# while you build instead of only in the server log.
#
# Left commented on purpose. It is the SECOND of two independent signals — the
# first is NODE_ENV — and the second exists precisely because NODE_ENV is a
# runtime value a deployment can carry by mistake. A default that ships in this
# file would be true in exactly that case, which is the one it guards against.
# NEXTLY_DEV_DIAGNOSTICS=1
`;

/**
 * The site's two addresses, explained and left unset. A fixed address here
 * sent every link to it whatever address the app was served on, such as
 * another port in development, and to localhost from a deployment that
 * copied the file; unset, links follow the address the app is served on, or
 * Vercel's production address on Vercel.
 */
const ADDRESS_BLOCK = `# The site's addresses. Leave both unset while you develop: links are built
# from the address the site is served on (\`next dev -p 3001\` gives port 3001).
# On Vercel, with neither set, Vercel's production address is used.
#
# Where the Nextly app itself lives: the admin, the API, and the origin links
# that leave the site point at, such as those in emails. Set it when they must
# point at one fixed address, such as your production domain.
# NEXT_PUBLIC_APP_URL=https://example.com
#
# Where READERS find the public site. Used for canonical links, Open Graph
# tags, the sitemap and RSS. Set it when the public site is served from a
# different origin than the app above; otherwise the app's origin is used.
# NEXT_PUBLIC_SITE_URL=https://example.com
`;

/**
 * The site's environment, for the example file of a site that runs on its own
 * server or in Docker, the file its deploy is set up from. Nothing else there
 * tells Nextly which copy of the site is the live one; on Vercel the platform
 * says so itself. Commented, because the example is also what a teammate
 * copies to start developing, and a copied live setting would make their
 * machine production. Never in `.env`, which a development machine runs from.
 */
const SITE_ROLE_BLOCK = `# Which environment this deploy is. Uncomment it on the server that runs the
# live site, so Nextly treats it as production (it sends email and webhooks,
# and its safety rules apply). Leave it commented in a development .env.
# NEXTLY_ENV=production
`;

/** Whether a file gets the site role: only the example, only for its own server. */
function getsSiteRole(kind: Kind, host: Host | undefined): boolean {
  return kind === "example" && host === "server";
}

/**
 * The values Nextly reads at start-up, which every env file must define. The
 * app's address is not among them: Nextly builds its links from the address
 * it is served on when none is set.
 */
const REQUIRED_KEYS = ["DB_DIALECT", "DATABASE_URL", "NEXTLY_SECRET"] as const;

type RequiredKey = (typeof REQUIRED_KEYS)[number];
type Values = Record<RequiredKey, string>;

/**
 * Which file a set of values is for. `.env` holds the real ones and is never
 * committed; `.env.example` is the file a project commits to say what it
 * needs, so it holds only placeholders and generic examples: the secret is
 * left empty, and the database URL is the generic one rather than a URL the
 * person typed with its password. An empty secret is also refused in
 * production, as a missing one is, so a copied example cannot run a deployment.
 */
type Kind = "real" | "example";

const SECRET_COMMENT: Record<Kind, string> = {
  real: "# Authentication (auto-generated, change if needed)",
  example:
    "# Authentication: a random secret of at least 32 characters, for example\n" +
    "# from `openssl rand -base64 32`. The real one goes in .env, never here.",
};

function valuesFor(
  kind: Kind,
  database: DatabaseConfig,
  secret: string
): Values {
  return {
    DB_DIALECT: database.type,
    DATABASE_URL:
      kind === "real" ? database.connectionUrl : database.envExample,
    NEXTLY_SECRET: kind === "real" ? secret : "",
  };
}

/**
 * One assignment line. Next.js expands `$word` in an env file, to an empty
 * string when nothing sets it, so a `$` written as given would lose what
 * follows it, such as the rest of a typed URL's password; `\$` is the
 * spelling that expansion keeps as a `$`.
 */
function assignment(key: RequiredKey, value: string): string {
  return `${key}=${value.replace(/\$/g, "\\$")}`;
}

/** A whole env file, for a project that has none. */
function fullFile(values: Values, kind: Kind, host: Host | undefined): string {
  // The site role sits with the settings, before the diagnostics note.
  const role = getsSiteRole(kind, host) ? `${SITE_ROLE_BLOCK}\n` : "";
  return `# Nextly Configuration
# Generated by create-nextly-app

# Database Configuration
${assignment("DB_DIALECT", values.DB_DIALECT)}
${assignment("DATABASE_URL", values.DATABASE_URL)}

${SECRET_COMMENT[kind]}
${assignment("NEXTLY_SECRET", values.NEXTLY_SECRET)}

${ADDRESS_BLOCK}
${role}${DIAGNOSTICS_BLOCK}`;
}

/** The lines appended to an existing file for the keys it lacks. */
function blockFor(
  values: Values,
  missing: readonly RequiredKey[],
  kind: Kind
): string {
  const lines = missing.map(key =>
    key === "NEXTLY_SECRET"
      ? `${SECRET_COMMENT[kind]}\n${assignment(key, values[key])}`
      : assignment(key, values[key])
  );
  return `\n# Nextly (added by create-nextly-app)\n${lines.join("\n")}\n`;
}

/**
 * An install's usage-data lines for the new project's `.env`: the install's
 * random ID, kept whether usage data is on or off and sent only while it is
 * on, and a person's "no", which only sets where the first admin's "Share
 * anonymous usage data" switch starts. Never `NEXTLY_TELEMETRY_DISABLED`: that variable locks a
 * site's switch, and an answer given while installing must never lock it.
 *
 * @experimental
 */
export interface UsageEnvLines {
  /** `NEXTLY_INSTALL_ID`, this install's random ID. */
  installId?: string;
  /** `NEXTLY_USAGE_DATA_START=off`, for a run a person said no to. */
  startOff: boolean;
}

const USAGE_COMMENT = `# Anonymous usage data. Kept here, out of git, so a copy of the project
# never carries it.`;

/** What each usage-data line is, said in the comment just above it. */
const USAGE_LINE_COMMENTS: Readonly<Record<string, string>> = {
  NEXTLY_INSTALL_ID:
    "# A random ID for this install, sent only if usage data is on.",
  NEXTLY_USAGE_DATA_START: `# Where the first admin's "Share anonymous usage data" switch starts.
# It only sets where the switch starts, and never locks it.`,
};

/** Said when `.env` could reach git, so the install ID was left out of it. */
const INSTALL_ID_WITHHELD =
  "NEXTLY_INSTALL_ID was not added to .env, so this install's random ID for usage data stays out of git (see above).";

/** The usage-data lines, keyed. */
function usageLines(usage: UsageEnvLines): [string, string][] {
  return [
    ...(usage.installId
      ? [["NEXTLY_INSTALL_ID", usage.installId] as [string, string]]
      : []),
    ...(usage.startOff
      ? [["NEXTLY_USAGE_DATA_START", "off"] as [string, string]]
      : []),
  ];
}

/**
 * Adds the usage-data lines `.env` lacks. Only into a file of this project
 * that stays out of git: a linked file is shared beyond it, and none goes
 * into `.env.example`, which a project commits.
 */
async function addUsageLines(
  cwd: string,
  usage: UsageEnvLines,
  files: GeneratedFiles
): Promise<void> {
  const file = path.join(cwd, ".env");
  const stat = await fs.lstat(file).catch(absentAsNull);
  if (!stat || isLinked(stat)) return;
  const text = await fs.readFile(file, "utf-8");
  const { defined } = readEnvKeys(text);
  const missing = usageLines(usage).filter(([key]) => !defined.has(key));
  if (missing.length === 0) return;
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  // Each line under its own comment, so none describes a line not written.
  const lines = missing
    .map(([key, value]) => `${USAGE_LINE_COMMENTS[key]}\n${key}=${value}`)
    .join("\n");
  await fs.appendFile(
    file,
    `${separator}\n${USAGE_COMMENT}\n${lines}\n`,
    "utf-8"
  );
  // A file written new reports as written; one extended names the keys.
  if (files.written.includes(".env")) return;
  const added = missing.map(([key]) => key);
  const entry = files.changed.find(change => change.path === ".env");
  if (entry) entry.added.push(...added);
  else files.changed.push({ path: ".env", added });
}

/**
 * Write `.env` and `.env.example`, and keep `.env` out of git.
 *
 * A file the project already has is never replaced: every line stays, and only
 * what Nextly needs and the file lacks is appended. Which keys a file has is
 * read with one line-based reader, so `export KEY=`, quoted values, a key named
 * only in a comment and a similarly named variable are all told apart. A value
 * already there is the project's, even when Nextly cannot use it; that is said,
 * naming the key and never printing the value.
 *
 * @param cwd - Working directory
 * @param database - Database configuration
 * @param usage - The install's usage-data lines, for `.env` only
 * @param host - Where the site will run; its own server gives the example
 *   file the site role
 */
export async function generateEnv(
  cwd: string,
  database: DatabaseConfig,
  usage?: UsageEnvLines,
  host?: Host
): Promise<EnvGenerationResult> {
  const files: GeneratedFiles = { written: [], changed: [], skipped: [] };
  const warnings: string[] = [];
  const secret = generateNextlySecret();
  const real = valuesFor("real", database, secret);
  // Secrets go into .env only once it is known to stay out of git: ignored by
  // a project rule, and not tracked, which no rule undoes. Anything else,
  // an unknown answer included, withholds them; development runs without
  // NEXTLY_SECRET. Settled before .env is written, so no later failure can
  // leave a secret stageable.
  const exposure = await envExposure(cwd, files);
  const withheld = exposure ? secretKeys(real) : [];

  warnings.push(
    ...(await writeOrMerge(cwd, ".env", real, "real", files, withheld, host)),
    ...(await writeOrMerge(
      cwd,
      ".env.example",
      valuesFor("example", database, secret),
      "example",
      files,
      [],
      host
    ))
  );
  if (exposure) warnings.push(await withheldWarning(cwd, exposure, withheld));
  if (usage) {
    // The install ID never reaches git: withheld from a `.env` that could,
    // and said so. A person's "no" holds no ID and no secret, so it is
    // written whatever happens, and never lost.
    const idWithheld = exposure !== undefined && usage.installId !== undefined;
    await addUsageLines(
      cwd,
      idWithheld ? { startOff: usage.startOff } : usage,
      files
    );
    if (idWithheld) warnings.push(INSTALL_ID_WITHHELD);
  }
  return { files, warnings };
}

/**
 * The values that are secrets: the generated one, and the typed database URL
 * for any database but SQLite. A driver can read credentials from more places
 * than the URL's password (pg takes `?password=`), so no URL is judged
 * safe by looking at it; SQLite's is a file path, with no credential in it.
 */
function secretKeys(values: Values): RequiredKey[] {
  return values.DB_DIALECT === "sqlite"
    ? ["NEXTLY_SECRET"]
    : ["NEXTLY_SECRET", "DATABASE_URL"];
}

/** Why `.env` could reach git, when it could. */
type Exposure = "tracked" | "unknown" | "unignored";

async function envExposure(
  cwd: string,
  files: GeneratedFiles
): Promise<Exposure | undefined> {
  if (!(await keepEnvOutOfGit(cwd, files))) return "unignored";
  const tracking = await envTracking(cwd);
  return tracking === "untracked" ? undefined : tracking;
}

async function envTracking(
  cwd: string
): Promise<"tracked" | "untracked" | "unknown"> {
  try {
    await execa("git", ["ls-files", "--error-unmatch", "--", ".env"], {
      cwd,
      env: GIT_ENV,
    });
    return "tracked";
  } catch (error) {
    // 1 is "not in the index". Outside any repository nothing is committed
    // from here. Anything else (a corrupt index, a repository git refuses to
    // read) leaves the answer unknown.
    if ((error as { exitCode?: number }).exitCode === 1) return "untracked";
    return (await outsideRepository(cwd, error)) ? "untracked" : "unknown";
  }
}

/** Git's messages in English, so its "not a git repository" can be recognised. */
const GIT_ENV = { LC_ALL: "C" };

/**
 * Whether a git command failed because the folder is in no repository. Git
 * itself is asked, since it finds a repository through a symbolic link that a
 * walk up the folder's own path would miss. Without git, a `.git` above the
 * folder's real path still means one.
 */
async function outsideRepository(
  cwd: string,
  error: unknown
): Promise<boolean> {
  const { stderr, code } = error as { stderr?: string; code?: string };
  if (/not a git repository/i.test(stderr ?? "")) return true;
  if (code !== "ENOENT") return false;
  let dir = await fs.realpath(cwd);
  for (;;) {
    if (await fs.pathExists(path.join(dir, ".git"))) return false;
    const parent = path.dirname(dir);
    if (parent === dir) return true;
    dir = parent;
  }
}

const EXPOSURE: Record<Exposure, string> = {
  tracked:
    ".env is tracked by git, so what it holds is committed whatever .gitignore says. " +
    "Stop tracking it with `git rm --cached .env` and commit that.",
  unknown:
    "Git could not say whether it tracks .env, so it was treated as tracked. " +
    "Check with `git ls-files .env`; if that lists it, stop tracking it with " +
    "`git rm --cached .env` and commit that.",
  unignored:
    ".env is not ignored: .gitignore could not be changed (see above). " +
    "Add `.env` to it first.",
};

/**
 * Says why the secrets were withheld from `.env` and what to do, naming the
 * withheld keys the file still lacks: a key the app already set there was not
 * withheld from it.
 */
async function withheldWarning(
  cwd: string,
  exposure: Exposure,
  withheld: readonly RequiredKey[]
): Promise<string> {
  const text = await fs
    .readFile(path.join(cwd, ".env"), "utf-8")
    .catch(() => "");
  const { defined } = readEnvKeys(text);
  const lacking = withheld.filter(key => !defined.has(key));
  const add = lacking.map(key =>
    key === "NEXTLY_SECRET"
      ? "NEXTLY_SECRET, a random value of at least 32 characters (for example from `openssl rand -base64 32`)"
      : "DATABASE_URL, the URL you entered"
  );
  const then =
    lacking.length > 0
      ? ` ${lacking.join(" and ")} ${lacking.length > 1 ? "were" : "was"} not added to it, so they stay out of git; add ${add.join(", and ")} once that is done. Development runs without NEXTLY_SECRET, and production refuses to start without it.`
      : "";
  return EXPOSURE[exposure] + then;
}

async function writeOrMerge(
  cwd: string,
  name: string,
  values: Values,
  kind: Kind,
  files: GeneratedFiles,
  withheld: readonly RequiredKey[],
  host: Host | undefined
): Promise<string[]> {
  const file = path.join(cwd, name);
  let stat = await fs.lstat(file).catch(absentAsNull);
  if (!stat) {
    // Created exclusively, so a file that appeared since the check is merged
    // into, never truncated. A file with keys withheld is written as merging
    // into an empty one would leave it, so they are left out of it as well.
    const content =
      withheld.length === 0
        ? fullFile(values, kind, host)
        : additionFor("", readEnvKeys(""), values, kind, withheld, host).text;
    if (await createNew(file, content)) {
      files.written.push(name);
      return [];
    }
    // What appeared since the check may be a link, so it is looked at again.
    stat = await fs.lstat(file);
  }
  // A linked env file is shared with whatever else links to it: appending
  // would put Nextly's keys, the secret among them, in that file too.
  if (isLinked(stat)) return skipLinked(file, name, kind, files);
  return mergeInto(file, name, values, kind, files, withheld, host);
}

/** Only an absent file is null; any other failure to look is not hidden. */
function absentAsNull(error: unknown): null {
  if ((error as { code?: string }).code === "ENOENT") return null;
  throw error;
}

/**
 * A symbolic link, or a hard link: `lstat` sees the first, which `readFile`
 * and `appendFile` follow, and a hard link is one file under two names, which
 * only its link count shows.
 */
function isLinked(stat: fs.Stats): boolean {
  return stat.isSymbolicLink() || stat.nlink > 1;
}

async function createNew(file: string, content: string): Promise<boolean> {
  try {
    await fs.writeFile(file, content, { encoding: "utf-8", flag: "wx" });
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === "EEXIST") return false;
    throw error;
  }
}

/** Appends what the file lacks to it, and says what it holds that Nextly cannot use. */
async function mergeInto(
  file: string,
  name: string,
  values: Values,
  kind: Kind,
  files: GeneratedFiles,
  withheld: readonly RequiredKey[],
  host: Host | undefined
): Promise<string[]> {
  const text = await fs.readFile(file, "utf-8");
  const keys = readEnvKeys(text);
  const pair = databasePair(name, keys, values.DB_DIALECT, kind);
  const addition = additionFor(
    text,
    keys,
    values,
    kind,
    [...withheld, ...pair.skip],
    host
  );
  if (addition.added.length > 0) {
    await fs.appendFile(file, addition.text, "utf-8");
    files.changed.push({ path: name, added: addition.added });
  }
  // A copied example file has to work as a .env, so its database half is
  // judged the same way.
  return [...pair.warnings, ...checkValues(name, keys, kind)];
}

/** What the file holds that Nextly cannot use, or should not be committed. */
function checkValues(name: string, keys: EnvKeys, kind: Kind): string[] {
  // Only values this file settles are judged.
  return kind === "real"
    ? checkRealValues(name, knownValues(keys))
    : checkExampleValues(name, keys);
}

/** Reports a linked env file as skipped, with the lines to add and no values. */
async function skipLinked(
  file: string,
  name: string,
  kind: Kind,
  files: GeneratedFiles
): Promise<string[]> {
  const keys = readEnvKeys(await fs.readFile(file, "utf-8").catch(() => ""));
  const missing = REQUIRED_KEYS.filter(key => !keys.defined.has(key));
  files.skipped.push({
    path: name,
    why: "it is a link to a file shared outside this project, so it was left as it is",
    toAdd:
      missing.length > 0 ? missing.map(key => `${key}=`).join("\n") : undefined,
  });
  // Left alone, but what it holds is still said: git commits a hard link's
  // contents, so a secret in a hard-linked example file goes out with it.
  return checkValues(name, keys, kind);
}

/** Values this file settles: one set from a variable it lacks is filled in where the app runs. */
function knownValues({ defined, unresolved }: EnvKeys): Map<string, string> {
  return new Map([...defined].filter(([key]) => !unresolved.has(key)));
}

const DIALECTS: readonly string[] = ["postgresql", "mysql", "sqlite"];

/**
 * Which half of the database setting to leave out, and what to say. The
 * dialect and the URL are one setting, and a file that has either half is the
 * app's: no dialect is read out of a URL here, so nothing can disagree with
 * how Nextly reads it.
 * - The URL only: Nextly reads the dialect from it, so none is added, which
 *   could contradict it.
 * - DB_DIALECT only: the URL is added when it names the chosen database;
 *   otherwise (another database, a spelling Nextly refuses, a value read
 *   from another variable) the chosen database's URL would not match, so it
 *   is not.
 *
 * An empty DB_DIALECT is unstated, as the runtime treats it: it drops the
 * empty value and reads the database from the URL. One read from another
 * variable is known only where the app runs, since Next.js keeps that
 * environment's values when it expands the file: a variable this file sets
 * can be set differently there.
 */
function databasePair(
  name: string,
  keys: EnvKeys,
  chosen: string,
  kind: Kind
): { skip: RequiredKey[]; warnings: string[] } {
  const { defined } = keys;
  const { stated, fromVariable, dialect } = dialectIn(keys);
  const warnings = dialectWarnings(name, dialect, chosen);
  if (defined.has("DATABASE_URL") && !stated) {
    // An example file's URL is a placeholder, so only .env is asked about.
    if (kind === "example") return { skip: ["DB_DIALECT"], warnings };
    warnings.push(
      `DATABASE_URL in ${name} was already set, so DB_DIALECT was not added: Nextly ` +
        `reads the database from that URL. Make sure it is a ${chosen} URL, the database chosen.`
    );
    return { skip: ["DB_DIALECT"], warnings };
  }
  if (stated && dialect !== chosen) {
    if (fromVariable) {
      warnings.push(
        `DB_DIALECT in ${name} is set from another variable, which the environment the ` +
          "app runs in can set differently, so DATABASE_URL was not added beside it."
      );
    }
    return { skip: ["DATABASE_URL"], warnings };
  }
  return { skip: [], warnings };
}

/**
 * Whether a file states its dialect, and which, when this file alone settles
 * it: `dialect` is undefined for one read from another variable.
 */
function dialectIn({ defined, referencing }: EnvKeys): {
  stated: boolean;
  fromVariable: boolean;
  dialect: string | undefined;
} {
  const set = defined.get("DB_DIALECT");
  const fromVariable = referencing.has("DB_DIALECT");
  return {
    stated: set !== undefined && (set !== "" || fromVariable),
    fromVariable,
    dialect: fromVariable ? undefined : set,
  };
}

function dialectWarnings(
  name: string,
  dialect: string | undefined,
  chosen: string
): string[] {
  if (!dialect || dialect === chosen) return [];
  if (!DIALECTS.includes(dialect)) {
    return [
      `DB_DIALECT in ${name} is not one Nextly accepts: it takes postgresql, mysql or ` +
        "sqlite. It was left as it is.",
    ];
  }
  return [
    `DB_DIALECT in ${name} is ${dialect}, but ${chosen} was chosen. It was left as it ` +
      `is: set DB_DIALECT and DATABASE_URL for ${chosen}, or run again choosing ${dialect}.`,
  ];
}

/**
 * What goes after every line a file already has (`text`): the required keys
 * it does not define, the diagnostics note when it does not mention the
 * setting, and the site role when the file gets one and does not mention it
 * (a scaffold's example file is the template's, copied before this runs).
 * Says what that is, by name.
 */
function additionFor(
  text: string,
  { defined, mentioned }: EnvKeys,
  values: Values,
  kind: Kind,
  withheld: readonly RequiredKey[],
  host: Host | undefined
): { text: string; added: string[] } {
  const missing = REQUIRED_KEYS.filter(
    key => !defined.has(key) && !withheld.includes(key)
  );
  const notes = notesFor(mentioned, kind, host);
  if (missing.length === 0 && notes.length === 0) {
    return { text: "", added: [] };
  }

  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  const block = missing.length > 0 ? blockFor(values, missing, kind) : "";
  return {
    text: separator + block + notes.map(note => `\n${note.text}`).join(""),
    added: [...missing, ...notes.map(note => note.name)],
  };
}

/**
 * The notes a file lacks, each with the name it is reported by: the
 * diagnostics note, and the site role for the file that gets one. A setting
 * the file already mentions, even in a comment, is the file's own.
 */
function notesFor(
  mentioned: ReadonlySet<string>,
  kind: Kind,
  host: Host | undefined
): { text: string; name: string }[] {
  return [
    ...(mentioned.has("NEXTLY_DEV_DIAGNOSTICS")
      ? []
      : [
          {
            text: DIAGNOSTICS_BLOCK,
            name: "the NEXTLY_DEV_DIAGNOSTICS note",
          },
        ]),
    ...(getsSiteRole(kind, host) && !mentioned.has("NEXTLY_ENV")
      ? [{ text: SITE_ROLE_BLOCK, name: "NEXTLY_ENV" }]
      : []),
  ];
}

/**
 * A value already in `.env` that Nextly cannot start on. An empty one counts as
 * set, so nothing is appended after it (dotenv would take the later line, and
 * the file would then say two things); it is named instead. An empty
 * DB_DIALECT is not among them: the runtime reads the database from the URL.
 * The URLs are: an empty app address is set, and refused, not left unset.
 */
function checkRealValues(name: string, defined: Map<string, string>): string[] {
  const warnings = URL_KEYS.filter(key => defined.get(key) === "").map(
    key =>
      `${key} in ${name} is empty. It was left as it is; give it a value, since Nextly reads it at start-up.`
  );
  warnings.push(...unreadableUrls(name, defined));
  const secret = defined.get("NEXTLY_SECRET");
  if (secret !== undefined && secret.length < 32) {
    warnings.push(
      `NEXTLY_SECRET in ${name} is shorter than the 32 characters production requires. ` +
        "It was left as it is; replace it, for example with `openssl rand -base64 32`."
    );
  }
  return warnings;
}

/** The values Nextly reads as URLs at start-up, when they are set. */
const URL_KEYS = ["DATABASE_URL", "NEXT_PUBLIC_APP_URL"] as const;

/**
 * The URLs a file holds that Nextly refuses at start-up: it reads
 * DATABASE_URL and NEXT_PUBLIC_APP_URL as URLs (`new URL` and zod's url(),
 * which agree). Empty values are judged elsewhere: an empty one is a
 * placeholder in an example file.
 */
function unreadableUrls(name: string, defined: Map<string, string>): string[] {
  return URL_KEYS.filter(key => {
    const value = defined.get(key);
    return value !== undefined && value !== "" && !URL.canParse(value);
  }).map(
    key =>
      `${key} in ${name} is not a URL Nextly can read. It was left as it is; ` +
      "set it to a full URL, such as https://example.com for the app."
  );
}

/**
 * A real-looking secret already in a file a project commits. Each value is
 * judged as Next.js expands it when the environment the app runs in sets
 * none of its variables, unresolved or not: that is what the committed file
 * gives every such deployment, a reference's default included.
 */
function checkExampleValues(name: string, keys: EnvKeys): string[] {
  // A copied example file has to work as a .env.
  const warnings: string[] = unreadableUrls(name, knownValues(keys));
  const secret = keys.defined.get("NEXTLY_SECRET");
  if (secret !== undefined && !isPlaceholder(secret)) {
    warnings.push(
      `${name} holds a value for NEXTLY_SECRET. An example file should hold a placeholder: ` +
        "empty it, and if the file was ever committed, replace the secret itself."
    );
  }
  const url = keys.defined.get("DATABASE_URL");
  if (url !== undefined && hasRealPassword(url)) {
    warnings.push(
      `${name} holds a database password in DATABASE_URL. An example file should hold a ` +
        "placeholder: replace it, and if the file was ever committed, change the password."
    );
  }
  return warnings;
}

/**
 * Whether a value, whole, is a form an example file uses to say "put yours
 * here": empty, `<…>`, a run of x, or words alone whose first is a whole
 * placeholder word (`your-secret-here`, `change-me`, `changeme`,
 * `replace_me`). A placeholder word inside anything else does not count, nor
 * a word that only begins like one, such as `enterprise`: a real credential
 * can be either.
 */
function isPlaceholder(value: string): boolean {
  return (
    value === "" ||
    /^<[^<>]*>$/.test(value) ||
    /^x+$/i.test(value) ||
    /^(?:your|change|changeme|replace|replaceme|placeholder|example|insert|enter|put)(?:[-_. ][a-z0-9]+)*$/i.test(
      value
    )
  );
}

function hasRealPassword(url: string): boolean {
  return passwordsIn(url).some(raw => {
    const password = decoded(raw);
    return (
      password !== "" &&
      !isPlaceholder(password) &&
      !["password", "pass"].includes(password.toLowerCase())
    );
  });
}

/**
 * Percent-decoded, as a URL parser reads a name or a value. new URL keeps a
 * % that decodeURIComponent refuses, such as `pa%ss`; the text is no less
 * meant for it, so it is then judged as written.
 */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Every place a database URL can carry a credential, as written: the
 * password before the host, and each query parameter a driver reads one
 * from, such as pg's `?password=`, which `URL.password` does not show.
 */
function passwordsIn(url: string): string[] {
  // A URL new URL cannot parse can still show its password in plain sight.
  const beforeHost = URL.canParse(url)
    ? new URL(url).password
    : (/^[a-z][a-z0-9+.-]*:\/\/[^:/@\s]*:([^@\s]*)@/i.exec(url)?.[1] ?? "");
  const query = [...url.matchAll(/[?&]([^=&#]*)=([^&#]*)/g)]
    .filter(([, param]) => /pass|pwd|secret|token/i.test(decoded(param)))
    .map(([, , value]) => value);
  return [beforeHost, ...query];
}

/**
 * Makes sure git ignores `.env`, which holds the real secret: a project's own
 * `.gitignore` might not. Git answers when the project is a repository; a
 * directory that is not one yet is judged from its `.gitignore`. Says whether
 * `.env` is now ignored: a linked `.gitignore` is left alone, so it may not be.
 */
async function keepEnvOutOfGit(
  cwd: string,
  files: GeneratedFiles
): Promise<boolean> {
  if (await isEnvIgnored(cwd)) return true;

  const file = path.join(cwd, ".gitignore");
  const entry =
    "# Local environment: it holds secrets, so it is never committed\n.env\n";
  let stat = await fs.lstat(file).catch(absentAsNull);
  if (!stat) {
    // Created exclusively, so a .gitignore that appeared since the check is
    // merged into, never replaced; and what appeared may be a link, so it is
    // looked at again.
    if (await createNew(file, entry)) {
      files.written.push(".gitignore");
      return true;
    }
    stat = await fs.lstat(file);
  }
  // A linked .gitignore is shared with whatever else links to it, and
  // appending would edit theirs too.
  if (isLinked(stat)) {
    files.skipped.push({
      path: ".gitignore",
      why: "it is a link to a file shared outside this project, so it was left as it is",
      toAdd: ".env",
    });
    return false;
  }
  const text = await fs.readFile(file, "utf-8");
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await fs.appendFile(file, `${separator}\n${entry}`, "utf-8");
  files.changed.push({ path: ".gitignore", added: [".env"] });
  return true;
}

async function isEnvIgnored(cwd: string): Promise<boolean> {
  try {
    // --no-index asks what the ignore rules say, whether or not the file is
    // tracked: without it a tracked .env is never reported as ignored, and a
    // second rule would be added beside the one already there. Tracking is
    // judged on its own, before anything is written.
    const { stdout } = await execa(
      "git",
      ["check-ignore", "-v", "--no-index", ".env"],
      { cwd, env: GIT_ENV }
    );
    // Where this folder is in the repository, to tell which .gitignore files
    // are its own or above it, and where they are on disk.
    const { stdout: where } = await execa(
      "git",
      ["rev-parse", "--show-toplevel", "--show-prefix"],
      { cwd, env: GIT_ENV }
    );
    const [top, prefix = ""] = where.split("\n");
    const source = projectRuleSource(stdout, prefix);
    // Git reads a .gitignore that is a symbolic link only as a configured
    // excludes file, never as the repository's own, so a rule found in one
    // stays on this machine.
    return source !== undefined && (await isPlainFile(path.join(top, source)));
  } catch (error) {
    // 1: inside a repository, and not ignored. Any other failure inside one
    // leaves it uncertain, so not ignored. Outside a repository, the
    // project's .gitignore is read instead.
    if ((error as { exitCode?: number }).exitCode === 1) return false;
    if (!(await outsideRepository(cwd, error))) return false;
  }
  const file = path.join(cwd, ".gitignore");
  // Git does not read a .gitignore that is a symbolic link, so its target's
  // rules protect nothing once the folder becomes a repository.
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat || stat.isSymbolicLink()) return false;
  return gitignoreIgnores(await fs.readFile(file, "utf-8"), ".env");
}

/** A regular file, not a link: any failure to look says no. */
async function isPlainFile(file: string): Promise<boolean> {
  const stat = await fs.lstat(file).catch(() => null);
  return stat !== null && stat.isFile();
}

/**
 * The `.gitignore` git's deciding rule for `.env` comes from (`check-ignore
 * -v`: `<source>:<line>:<pattern><TAB><path>`), when it ignores it from one.
 * Only a `.gitignore` travels with the project: `.git/info/exclude` and a
 * global excludes file belong to one machine, so on another the secret would
 * be stageable. With `-v`, git also reports a deciding `!` rule, which
 * re-includes the file.
 *
 * Git names a `.gitignore` by its path from the repository's top, and an
 * excludes file by the path it was configured with, which can be relative
 * and named `.gitignore` too (`config/.gitignore`). So a rule counts only
 * from a `.gitignore` in `.env`'s own folder or one above it, inside the
 * repository: `prefix` is that folder's path from the top
 * (`git rev-parse --show-prefix`, such as `apps/web/`).
 */
function projectRuleSource(
  verbose: string,
  prefix: string
): string | undefined {
  const match = /^(.*):\d+:(.*)\t/.exec(verbose);
  if (!match) return undefined;
  const [, source, pattern] = match;
  const folder = path.posix.dirname(source);
  const above = folder === "." ? "" : `${folder}/`;
  const fromProject =
    !path.isAbsolute(source) &&
    path.posix.basename(source) === ".gitignore" &&
    !above.startsWith("../") &&
    prefix.startsWith(above) &&
    !pattern.startsWith("!");
  return fromProject ? source : undefined;
}

/**
 * Whether a root `.gitignore` ignores a file at the project root, for the
 * patterns a root-level file can be matched by: the last matching line wins,
 * and `!` re-includes.
 */
function gitignoreIgnores(text: string, name: string): boolean {
  let ignored = false;
  for (const raw of text.split(/\r?\n/)) {
    // Git drops trailing spaces not escaped with `\`, and keeps leading ones:
    // ` .env` names a file called " .env".
    const line = raw.replace(/(?<!\\) +$/, "");
    if (line === "" || line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    const pattern = line.replace(/^!/, "").replace(/^\//, "");
    // Only a plain name pattern (`*` and `?` at most) is evaluated here. A
    // re-include this reader cannot evaluate exactly might apply to .env, so
    // .env is then not certainly ignored, and the rule is added last, where
    // it decides. A positive pattern it cannot evaluate is simply not counted.
    if (/[/[\\]|\*\*/.test(pattern)) {
      if (negated) return false;
      continue;
    }
    const regex = new RegExp(
      "^" +
        pattern
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, "[^/]*")
          .replace(/\?/g, "[^/]") +
        "$"
    );
    if (regex.test(name)) ignored = !negated;
  }
  return ignored;
}
