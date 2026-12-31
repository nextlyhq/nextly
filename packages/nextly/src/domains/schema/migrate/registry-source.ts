/**
 * The registry source: what `nextly migrate` brings the registry rows of
 * collections, Singles and field groups to after its migrations apply.
 *
 * It is the snapshot of the newest app migration the ledger records as
 * applied, among those that have one, where that snapshot records every
 * entity's declaration (`SnapshotFile.entities`). A snapshot written before
 * declarations were recorded says nothing about them, so it is no source:
 * its missing record is never read as an empty registry. A plugin's own
 * migration modules carry only tables, never registry rows, and a plugin's
 * collection is recorded in the app's snapshot like any other, so the app's
 * migrations are the only stream read here.
 *
 * @module domains/schema/migrate/registry-source
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { PermissionRecord } from "../migrate-create/declared-permissions";
import type { EntitySettingsRecord } from "../migrate-create/entity-settings";
import {
  carriesRegistryMetadata,
  isOlderFormatSnapshot,
  parseSnapshotFile,
} from "../migrate-create/snapshot-io";

import { ledgerNameOfSnapshot, type IsAppliedFn } from "./snapshot-source";

/** The registry source at the newest applied point, or why there is none. */
export type RegistrySource =
  | {
      kind: "snapshot";
      file: string;
      entities: EntitySettingsRecord;
      /**
       * The applied records up to this one, oldest first, ending with
       * `entities`: each applied snapshot before it back to the first that
       * records nothing or cannot be read, which ends it. What the
       * migrations changed is judged along it (`registry-history.ts`).
       * Absent where the source is not read from the migrations (a first
       * run's configuration).
       */
      chain?: readonly EntitySettingsRecord[];
      /**
       * The permissions each of `chain` declares, in its order; undefined for
       * one written before permissions were recorded.
       */
      permissions?: readonly (PermissionRecord | undefined)[];
      /**
       * That a row the writer creates takes its owner from `entities` alone: the plugin an entry
       * names, or the app where a code-first one names none. Set by a rollback, whose point can
       * hold an entity under a slug the configuration gives a plugin now, and only for a snapshot
       * that says whose each entity is (`recordsEntityOwners`). Absent, the plugin the
       * configuration names for the slug comes first.
       */
      ownersFromRecord?: boolean;
    }
  | {
      kind: "none";
      /**
       * `no-snapshot`: no applied migration has one. `no-record`: the newest
       * applied snapshot predates recorded declarations. `older-format`: it
       * is a template's, in the older shape (`isOlderFormatSnapshot`), whose
       * rows are added where absent. `unreadable`: it could not be read, so
       * nothing is written from it.
       */
      reason: "no-snapshot" | "no-record" | "older-format" | "unreadable";
      file?: string;
    };

const SNAPSHOT_SUFFIX = ".snapshot.json";

/**
 * The registry source of the migrations folder, as the ledger stands now.
 *
 * The snapshots are walked newest first in run order (a migration's name
 * sorts in the order it runs), and the first whose migration is applied is
 * the point's. An earlier applied snapshot never stands in for a newest one
 * that records nothing: the newest applied snapshot is the whole expected
 * state, so reading an older record would undo what the migrations since
 * changed.
 */
export async function readRegistrySource(args: {
  migrationsDir: string;
  isApplied: IsAppliedFn;
}): Promise<RegistrySource> {
  const metaDir = resolve(args.migrationsDir, "meta");
  let names: string[];
  try {
    names = await readdir(metaDir);
  } catch (error) {
    // No `meta` folder is a project with no snapshot yet; any other failure
    // to list it is not the same as an empty one, so it travels.
    if ((error as { code?: string }).code === "ENOENT") {
      return { kind: "none", reason: "no-snapshot" };
    }
    throw error;
  }
  const newestFirst = names
    .filter(name => name.endsWith(SNAPSHOT_SUFFIX))
    .sort()
    .reverse();
  const applied: string[] = [];
  for (const file of newestFirst) {
    if (await args.isApplied(ledgerNameOfSnapshot(file))) applied.push(file);
  }
  const [newest, ...older] = applied;
  if (newest === undefined) return { kind: "none", reason: "no-snapshot" };
  const source = await sourceIn(join(metaDir, newest), newest);
  if (source.kind !== "snapshot") return source;
  // Older applied records, newest first, until one records nothing.
  const chain = [source];
  for (const file of older) {
    const earlier = await sourceIn(join(metaDir, file), file);
    if (earlier.kind !== "snapshot") break;
    chain.push(earlier);
  }
  chain.reverse();
  return {
    ...source,
    chain: chain.map(each => each.entities),
    permissions: chain.flatMap(each => each.permissions ?? [undefined]),
  };
}

/** The source one snapshot file gives: its recorded declarations, or none. */
async function sourceIn(path: string, file: string): Promise<RegistrySource> {
  let parsed: ReturnType<typeof parseSnapshotFile>;
  try {
    const content = await readFile(path, "utf-8");
    // A template's older-format snapshot is read as what it is, not as a
    // snapshot that failed to parse: the rows it lists are still added.
    if (isOlderFormatSnapshot(parseJson(content))) {
      return { kind: "none", reason: "older-format", file };
    }
    parsed = parseSnapshotFile(content, file);
  } catch {
    // Written from nothing is safer than written from a guess: the rows stay
    // as they are, and the run says why.
    return { kind: "none", reason: "unreadable", file };
  }
  // Judged by the one reading of "carries registry metadata", which the
  // first run's record also asks of each migration.
  return carriesRegistryMetadata(parsed)
    ? {
        kind: "snapshot",
        file,
        entities: parsed.entities,
        permissions: [parsed.permissions],
      }
    : { kind: "none", reason: "no-record", file };
}

/** `content` parsed as JSON, or undefined where it is not JSON. */
function parseJson(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}
