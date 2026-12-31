/**
 * The record of what each plugin was approved to access: for each plugin
 * added, the version, the access approved in the words the plan showed and
 * as its declaration named it, and who approved it. Kept in the project, not
 * the database, in `nextly.plugins.json` beside the config, the file that
 * records the project files each plugin added, so it is committed and a
 * reviewer sees the approval in the same change as the plugin. A later update
 * reads it to tell what access is new.
 *
 * ```json
 * {
 *   "format": 1,
 *   "plugins": {
 *     "@nextlyhq/plugin-seo": {
 *       "files": [],
 *       "access": {
 *         "version": "0.0.2-alpha.81",
 *         "approved": ["reads every collection and single", "adds /sitemap.xml and /robots.txt"],
 *         "declared": { "access": { … }, "adminPages": [] },
 *         "approvedBy": { "person": "Ada <ada@example.com>", "from": "local owner", "agent": null }
 *       }
 *     }
 *   }
 * }
 * ```
 *
 * Who approved it is the person the command line acts as on this project's
 * database (`nextly whoami`), or, where the database has no one yet or the
 * environment files were read from another project, the git user. Where a
 * coding agent ran the command for them, the record names it too: "agent X
 * for person Y". The agent is recorded only: nothing reads it
 * to decide what a run may do.
 *
 * @module cli/commands/plugins-add/access-record
 */
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import { schemaDatabaseUrl } from "../../../shared/lib/database-url";

import { accessWords, type DeclaredAccess } from "./access";
import { environmentReadElsewhere } from "./environment-elsewhere";

/** The record file's name, as the files step writes it. */
const RECORD_FILE_NAME = "nextly.plugins.json";

/**
 * The record file's format, the one the files step writes: a change an older
 * Nextly would misread is a new number in both.
 */
const RECORD_FORMAT = 1;

/** Where the person who approved was read from. */
const APPROVER_SOURCES = ["local owner", "git", "unknown"] as const;

/**
 * How the plan was approved: a person answered the question at the
 * terminal, `--yes` skipped it at a terminal, or `--yes` applied it with
 * nobody at a terminal to ask (a script, a CI runner, `--json`).
 */
const APPROVAL_WAYS = [
  "answered at the terminal",
  "--yes",
  "--yes, no terminal",
] as const;

/** @experimental How a plan was approved. */
export type ApprovalWay = (typeof APPROVAL_WAYS)[number];

/**
 * How a plan the person approved was: `--yes`, at a terminal or with nobody
 * at one to ask; otherwise the question, answered at the terminal.
 */
export function approvalWay(yes: boolean, terminal: boolean): ApprovalWay {
  if (!yes) return "answered at the terminal";
  return terminal ? "--yes" : "--yes, no terminal";
}

const APPROVER = z.object({
  /** `Name <email>`, the name or the email alone where only one is known, or `unknown`. */
  person: z.string(),
  from: z.enum(APPROVER_SOURCES),
  /** The coding agent that ran the command for the person, or null for the person's own run. */
  agent: z.string().nullable(),
  how: z.enum(APPROVAL_WAYS),
});

/** @experimental Who approved a plugin's access, and how. */
export type AccessApprover = z.infer<typeof APPROVER>;

/** @experimental Who approves a plan, before how they do is known. */
export type ApprovingPerson = Omit<AccessApprover, "how">;

const ACCESS_RECORD = z.object({
  /** The version added, as installed, or null where the package names none. */
  version: z.string().nullable(),
  /** The access approved, in the words the plan showed. */
  approved: z.array(z.string()),
  /**
   * The access as the declaration named it, and the admin screens it adds,
   * for a later update to compare with: null for a package without one.
   */
  declared: z
    .object({
      access: z.record(z.string(), z.unknown()).nullable(),
      adminPages: z.array(z.string()),
    })
    .nullable(),
  approvedBy: APPROVER,
});

/** @experimental The access approved for one plugin. */
export type PluginAccessRecord = z.infer<typeof ACCESS_RECORD>;

/**
 * The record file as it is kept: each plugin's entry, with every key in it
 * and in its `access` kept as written, the files step's `files` and keys a
 * later release adds included, so rewriting the file for one plugin changes
 * nothing of another's. Each `access` is read through `ACCESS_RECORD`
 * separately (`accessIn`), which would drop the keys it does not know.
 */
const RECORD_FILE = z.looseObject({
  format: z.literal(RECORD_FORMAT),
  plugins: z.record(
    z.string(),
    z.looseObject({ access: z.unknown().optional() })
  ),
});

type RecordFile = z.infer<typeof RECORD_FILE>;

/** The record of `declaration`'s access, approved for `version` by `approvedBy`. */
export function accessRecordOf(
  version: string | null,
  declaration: DeclaredAccess | undefined,
  approvedBy: AccessApprover
): PluginAccessRecord {
  return {
    version,
    approved: accessWords(declaration),
    declared:
      declaration === undefined
        ? null
        : {
            access: declaration.access ?? null,
            adminPages: (declaration.admin?.pages ?? []).map(page => page.path),
          },
    approvedBy,
  };
}

/** Who approved, in words: the person, or "agent X for person Y" where an agent ran the command. */
export function approvedByText(by: ApprovingPerson): string {
  return by.agent === null ? by.person : `agent ${by.agent} for ${by.person}`;
}

/** The refusal for a record file that can't be read as this format. */
function unreadable(): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: `${RECORD_FILE_NAME} can't be read as a record of format ${RECORD_FORMAT}: fix it, or remove it if no plugin is recorded there.`,
  });
}

/** One entry's access as this release reads it; undefined where none was recorded. */
function accessIn(
  entry: RecordFile["plugins"][string]
): PluginAccessRecord | undefined {
  if (entry.access === undefined) return undefined;
  const access = ACCESS_RECORD.safeParse(entry.access);
  if (!access.success) throw unreadable();
  return access.data;
}

/**
 * The record file as it holds it, or undefined where there is none; refused
 * where it, or any plugin's access in it, can't be read as this format.
 */
async function readRecordFile(file: string): Promise<RecordFile | undefined> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw unreadable();
  }
  const record = RECORD_FILE.safeParse(parsed);
  if (!record.success) throw unreadable();
  for (const entry of Object.values(record.data.plugins)) accessIn(entry);
  return record.data;
}

/**
 * @experimental The access recorded for each plugin, by package; none where
 * the file is not there. A record of what a person approved, read to tell
 * what an update adds: it is never a grant. What a plugin may do at start is
 * decided by its own definition and the app's config alone.
 */
export async function readAccessRecords(
  file: string
): Promise<Record<string, PluginAccessRecord>> {
  const record = await readRecordFile(file);
  const found: Record<string, PluginAccessRecord> = {};
  for (const [name, entry] of Object.entries(record?.plugins ?? {})) {
    const access = accessIn(entry);
    if (access !== undefined) found[name] = access;
  }
  return found;
}

/**
 * Records the access approved for `packageName`, beside what the file holds
 * already: its files, other plugins and any key this release does not know
 * are kept. An entry with no files yet gets an empty list, as the files
 * step's own reader expects every entry to have one.
 */
export async function writeAccessRecord(
  file: string,
  packageName: string,
  access: PluginAccessRecord
): Promise<void> {
  const current = (await readRecordFile(file)) ?? {
    format: RECORD_FORMAT,
    plugins: {},
  };
  const entry = current.plugins[packageName] ?? {};
  current.plugins[packageName] = { files: [], ...entry, access };
  await writeFile(file, `${JSON.stringify(current, null, 2)}\n`);
}

/** A person as a source knows them: a name, an email, or both. */
export interface KnownPerson {
  name?: string;
  email?: string;
}

/** The project the plugin is added to, and the config `--config` names, if any. */
export interface ApprovalPlace {
  cwd: string;
  config?: string;
}

/** Where who approved is read from, so a test can stand in for each. */
export interface ApproverSources {
  /** The person the command line acts as on this project's database, where it has one. */
  localOwner(place: ApprovalPlace): Promise<KnownPerson | undefined>;
  /** The git user configured for the project's folder, where one is. */
  gitUser(cwd: string): Promise<KnownPerson | undefined>;
  /** The coding agent running the command, or null for a person's own run. */
  agent(): Promise<string | null>;
}

/** `Name <email>`, or whichever of the two is known; undefined where neither is. */
function personText(person: KnownPerson | undefined): string | undefined {
  const name = person?.name?.trim() || undefined;
  const email = person?.email?.trim() || undefined;
  if (name !== undefined && email !== undefined) return `${name} <${email}>`;
  return name ?? email;
}

/** What a source answers, or undefined where it fails: the next source is asked. */
async function orUndefined<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

/**
 * Who approves the plan: the local owner where the project's database has
 * one, else the git user, else unknown; and the coding agent that runs the
 * command for them, if one does.
 */
export async function whoApproves(
  place: ApprovalPlace,
  sources: ApproverSources = APPROVER_SOURCES_OF_THIS_MACHINE
): Promise<ApprovingPerson> {
  const agent = (await orUndefined(() => sources.agent())) ?? null;
  const owner = personText(await orUndefined(() => sources.localOwner(place)));
  if (owner !== undefined) return { person: owner, from: "local owner", agent };
  const git = personText(await orUndefined(() => sources.gitUser(place.cwd)));
  if (git !== undefined) return { person: git, from: "git", agent };
  return { person: "unknown", from: "unknown", agent };
}

/**
 * The person the command line acts as on the database this run uses, read
 * as `nextly whoami` reads it, where that database is on this machine and
 * has an administrator; undefined otherwise. Opened read-only, so nothing is
 * created or changed; the first connection meets the same rule every
 * command's does.
 */
async function localOwnerOnThisMachine(
  place: ApprovalPlace
): Promise<KnownPerson | undefined> {
  const [
    { databaseIn, heldOnThisMachine, localOwnersFolder },
    { resolveActingPerson },
    { openDryRunAdapter },
    { databaseEnvOrThrow },
    { clearConfigCache, loadConfig },
  ] = await Promise.all([
    import("../../local-owner/choice-store"),
    import("../../local-owner/acting-person"),
    import("../../utils/adapter"),
    import("../../utils/command-prerequisites"),
    import("../../utils/config-loader"),
  ]);
  // The project the command was aimed at (`--cwd`), whatever folder it was
  // started from: its choice of person, and its own SQLite file.
  const folder = resolve(place.cwd);
  // Environment files read from another folder name another project's
  // database, whose administrator did not approve this project's plugin:
  // none is opened, and the project's git user is asked instead.
  if (environmentReadElsewhere(folder) !== undefined) return undefined;
  const database = databaseIn(folder);
  if (!heldOnThisMachine(database, schemaDatabaseUrl(process.env)?.url)) {
    return undefined;
  }
  const target = databaseEnvOrThrow();
  try {
    // The configuration names the PostgreSQL schema the people are in.
    await loadConfig({ configPath: place.config, cwd: place.cwd });
    const opened = await openDryRunAdapter({
      dialect: target.dialect,
      databaseUrl: inProject(target.dialect, target.databaseUrl, folder),
    });
    if ("missing" in opened) return undefined;
    try {
      const person = await resolveActingPerson(
        opened as unknown as Parameters<typeof resolveActingPerson>[0],
        {
          projectFolder: folder,
          database,
          ownersFolder: localOwnersFolder(),
          command: "plugins add",
        }
      );
      return person.kind === "person"
        ? { name: person.name, email: person.email }
        : undefined;
    } finally {
      await opened.disconnect();
    }
  } finally {
    clearConfigCache();
  }
}

/**
 * A SQLite URL with a relative path, read as a file of `folder`, the project,
 * as the connection made from inside it opens it; any other URL as it is.
 */
function inProject(dialect: string, url: string, folder: string): string {
  if (dialect !== "sqlite") return url;
  const path = url.replace(/^file:/, "");
  if (
    path === "" ||
    path === ":memory:" ||
    isAbsolute(path) ||
    /^[a-z]+:/i.test(path)
  ) {
    return url;
  }
  return `file:${resolve(folder, path)}`;
}

/** One git setting as git reads it in `cwd`, or undefined where it is not set. */
async function gitSetting(
  cwd: string,
  key: string
): Promise<string | undefined> {
  const { stdout } = await promisify(execFile)(
    "git",
    ["config", "--get", key],
    { cwd, timeout: 5000 }
  );
  return stdout.trim() || undefined;
}

/** The sources this machine has: its database's owner, its git user and its agent markers. */
const APPROVER_SOURCES_OF_THIS_MACHINE: ApproverSources = {
  localOwner: localOwnerOnThisMachine,
  gitUser: async cwd => ({
    name: await orUndefined(() => gitSetting(cwd, "user.name")),
    email: await orUndefined(() => gitSetting(cwd, "user.email")),
  }),
  agent: async () => {
    const { agentIn } = await import("../../render/terminal");
    return agentIn(process.env);
  },
};
