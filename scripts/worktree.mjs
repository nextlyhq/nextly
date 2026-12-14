#!/usr/bin/env node

/**
 * Give each worktree its own ports and its own test databases.
 *
 * Several agents working at once need several checkouts, and this repository
 * has things that are shared per-machine rather than per-checkout. Two are
 * obvious: the playground and the Playwright suites bind fixed ports.
 *
 * 🔴 The third is not obvious and fails silently. Integration suites give
 * TEST-OWNED tables a random per-file prefix, which makes files independent —
 * but Nextly's SYSTEM tables have fixed names (`nextly_schema_events` and its
 * neighbours) and cannot be prefixed. Inside one run that is handled by
 * `fileParallelism: false`. Across two worktrees it is not handled at all:
 * both point at `nextly_test` on the same container, and the second run drops
 * and recreates a system table the first is still using. The result reads as a
 * flaky test rather than as a collision.
 *
 * So the isolation is a separate DATABASE per worktree rather than a prefix,
 * and a slot is what names it.
 *
 * Anything that ALLOCATES has a teardown path in the same file: `new` takes a
 * checkout, a block of ports and a database on each running container, and
 * `remove` gives them back. A create with no matching remove leaks whatever is
 * scarce, and slots are a small pool. The same goes for what a checkout causes
 * to be allocated elsewhere: `remove` also takes the base snapshot fallow's
 * audit keeps for the checkout, and `sweep` takes any whose checkout is gone.
 * `sweep` also reports what idle checkouts hold that could go, and removes it
 * only with `--apply` (`worktree-sweep.mjs` says what, and what it never does).
 *
 * Usage:
 *   node scripts/worktree.mjs new <branch> [--from <ref>] [--root <dir>]   # --from defaults to origin/dev
 *   node scripts/worktree.mjs list [--sizes]
 *   node scripts/worktree.mjs remove <branch|path> [--keep-branch] [--force]
 *   node scripts/worktree.mjs provision
 *   node scripts/worktree.mjs sweep [--builds] [--stale] [--apply]
 *   node scripts/worktree.mjs env [--slot <n>]
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  IDLE_DAYS,
  answeringPorts,
  buildActivityReason,
  buildOutputOf,
  countFreed,
  describeFreed,
  diskUsage,
  formatBytes,
  heldCwds,
  ignoredIn,
  ignoredWorkReason,
  inUseReasons,
  lastActivity,
  logRemoval,
  moveAsideAndRemove,
  outputClassifier,
  processCwds,
  removeIfStillFree,
  staleReasons,
} from "./worktree-sweep.mjs";
import { INTEGRATION_BASE } from "./integration-branch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The ports slot 0 uses, which are the repository's documented defaults.
 *
 * Slot 0 is the primary checkout, and it must keep these exactly: `AGENTS.md`,
 * `e2e/playwright.config.ts` and `e2e/playwright.production.config.ts` all
 * name them, so changing them here would invalidate every one of those.
 */
export const DEFAULT_PORTS = { PORT: 3000, E2E_PORT: 3100, E2E_PROD_PORT: 3101 };

/**
 * Every server port a checkout binds, in the order a slot's block assigns them.
 *
 * 🔴 `E2E_PROD_PORT` was missing from the first version, so two worktrees
 * running the production Playwright suite collided on 3101 despite holding
 * different slots. A port that is not in this list is not allocated, and
 * nothing says so — the collision simply happens.
 */
export const PORT_NAMES = ["PORT", "E2E_PORT", "E2E_PROD_PORT"];

/**
 * Where allocated slots start, and how many ports each one owns.
 *
 * 🔴 The first version gave each port its own arithmetic series — playground
 * at 3000 + 10n and e2e at 3100 + 10n — and the series INTERSECT: slot 10's
 * playground port is 3100, which is slot 0's e2e port. Independent series look
 * separated at the slots anyone tries by hand and collide further out.
 *
 * A contiguous block per slot cannot have that shape. The base sits above every
 * default in `DEFAULT_PORTS`, so an allocated slot can never reach one either.
 */
export const SLOT_PORT_BASE = 3200;
export const PORTS_PER_SLOT = 10;

/** The database name a slot owns. */
export const DATABASE_BASE = "nextly_test";

/** The test containers a worktree needs a database inside. */
export const TEST_DATABASES = [
  { container: "nextly-postgres17-test", engine: "postgres" },
  { container: "nextly-postgres15-test", engine: "postgres" },
  { container: "nextly-mysql-test", engine: "mysql" },
];

/** How many slots may be claimed at once. */
export const MAX_SLOTS = 64;

export function databaseFor(slot) {
  return slot === 0 ? DATABASE_BASE : `${DATABASE_BASE}_w${slot}`;
}

/**
 * The slot a `--slot` argument names, or null if it names no slot at all.
 *
 * `Number()` accepts far more than a slot can be. `--slot nope` and a bare
 * `--slot` both became NaN, and `worktree env` then printed `PORT=NaN` and
 * `NEXTLY_TEST_DB=nextly_test_wNaN` and exited 0. Sourcing that output leaves
 * the servers on their slot-0 defaults while the integration lanes look for a
 * database that cannot exist and self-skip — which reads as a pass. Both
 * halves of the isolation are gone and nothing says so.
 *
 * Digits only, so `-1`, `1.5`, `1e3` and `0x2` are all refused rather than
 * silently truncated into a slot that exists.
 */
export function parseSlot(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const slot = Number(value);
  return slot < MAX_SLOTS ? slot : null;
}

/** The ports a slot owns. Slot 0 is the documented defaults, verbatim. */
export function portsFor(slot) {
  if (slot === 0) return { ...DEFAULT_PORTS };
  const base = SLOT_PORT_BASE + (slot - 1) * PORTS_PER_SLOT;
  return Object.fromEntries(PORT_NAMES.map((name, index) => [name, base + index]));
}

/** Everything a slot decides, as environment variables. */
export function slotEnv(slot) {
  const ports = portsFor(slot);
  return {
    NEXTLY_WORKTREE_SLOT: String(slot),
    // The DATABASE, not a URL. Each dialect leg keeps its own port — postgres15
    // is on 5434 and postgres17 on 5435 — so a single TEST_POSTGRES_URL in the
    // environment would silently point the `:postgres15` leg at the 17
    // container and report a pass for a version it never ran against.
    NEXTLY_TEST_DB: databaseFor(slot),
    ...Object.fromEntries(Object.entries(ports).map(([k, v]) => [k, String(v)])),
  };
}

/**
 * Run git with the hook environment cleared.
 *
 * Git exports GIT_DIR into every hook, and in a linked worktree it names that
 * worktree's admin directory rather than a plain `.git`. This script is run
 * from a terminal today, but nothing stops a hook calling it, and this
 * repository has already lost time to a turbo invocation that inherited that
 * pointer and never returned. Clearing it costs nothing: with no GIT_DIR set,
 * git discovers the repository from the working directory.
 */
function git(args, cwd = root) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
}

/**
 * Git's worktree listing, as records rather than a list of paths.
 *
 * 🔴 Removal used to match a branch by testing whether a checkout's PATH ended
 * with the branch name, and a path suffix is not a branch: asking to remove
 * `feature` matched a checkout of `fix-feature` and force-deleted the wrong
 * one. The porcelain output states the branch outright, so read it.
 */
export function worktreeRecords(porcelain) {
  const records = [];
  let current = null;
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = { path: line.slice("worktree ".length), branch: null };
      records.push(current);
    } else if (line.startsWith("branch ") && current) {
      current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
    } else if (current && (line === "locked" || line.startsWith("locked "))) {
      // Set only when present, so a record reads as before for every caller
      // that never asks. `sweep` never removes a locked or prunable checkout.
      current.locked = true;
    } else if (current && (line === "prunable" || line.startsWith("prunable "))) {
      current.prunable = true;
    }
  }
  return records;
}

/** Kept for callers that only need the paths. */
export function worktreePaths(porcelain) {
  return worktreeRecords(porcelain).map(record => record.path);
}

/**
 * The checkout a removal target names — by exact branch, or by exact path.
 *
 * Returns null rather than a best guess. A removal that destroys a checkout is
 * not a place for fuzzy matching.
 */
export function findWorktree(records, target, resolvePath = resolve) {
  const byBranch = records.filter(record => record.branch === target);
  if (byBranch.length === 1) return byBranch[0];
  const wanted = resolvePath(target);
  const byPath = records.filter(record => resolvePath(record.path) === wanted);
  return byPath.length === 1 ? byPath[0] : null;
}

/** Where slot claims live: the shared admin directory, so every worktree agrees. */
export function claimDir(commonDir) {
  return join(commonDir, "nextly-worktree-slots");
}

/**
 * Whether a claim no longer describes anything, and may be taken over.
 *
 * `pendingCleanup` is the important case. A removal whose databases could NOT
 * be dropped leaves the claim behind deliberately, so the slot is not reissued
 * while a populated `nextly_test_w<n>` still exists — reissuing it would hand
 * the next checkout another run's system tables, which is the collision this
 * whole mechanism exists to prevent.
 */
export function isReclaimable(claim, exists = existsSync) {
  // 🔴 An unreadable claim used to read as reclaimable, and that is the
  // dangerous direction. A claim being written, or one truncated by a crash,
  // parses as null — so a concurrent run could unlink it and take a slot its
  // owner believed it held. "I cannot tell who owns this" is not "nobody owns
  // this"; the ambiguous case keeps the slot, and `worktree sweep` is where a
  // genuinely orphaned one is cleared deliberately.
  if (claim === null) return false;
  if (claim.pendingCleanup) return false;
  return !exists(claim.path);
}

function readClaim(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Take the lowest free slot, atomically.
 *
 * 🔴 The first version read the worktree list, picked the lowest free number,
 * and then wrote the settings file — three steps with nothing holding between
 * them. Two agents running `worktree new` at the same time both read the same
 * list and both chose the same slot, so the two checkouts got identical ports
 * and an identical database. That is exactly the collision the slot mechanism
 * exists to prevent, arriving through the mechanism itself.
 *
 * The claim is now the CREATE. `openSync(file, "wx")` fails with EEXIST when
 * the file already exists, and the filesystem decides that — so two processes
 * racing for one slot cannot both succeed, without a lock to acquire, hold or
 * leak. It is the same boundary-rather-than-a-look argument the repository's
 * `whole-file-writes` rule makes about `set -o noclobber`.
 */
export function claimSlot(dir, record, { maxSlots = MAX_SLOTS } = {}) {
  mkdirSync(dir, { recursive: true });
  for (let slot = 0; slot < maxSlots; slot += 1) {
    const file = join(dir, `${slot}.json`);
    const body = `${JSON.stringify({ slot, ...record, claimedAt: new Date().toISOString() }, null, 2)}\n`;

    // 🔴 `openSync(file, "wx")` creates the claim EMPTY and fills it after, so
    // between those two calls the file exists and parses as nothing. A
    // concurrent run reading it there saw an unowned slot. Writing a scratch
    // file first and LINKING it into place removes that window: `linkSync`
    // fails with EEXIST when the name is taken, and the name only ever appears
    // already complete.
    const scratch = join(dir, `.${slot}.${process.pid}.tmp`);
    writeFileSync(scratch, body);
    try {
      linkSync(scratch, file);
      return slot;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (isReclaimable(readClaim(file))) {
        // Another run may reclaim the same stale claim, so losing this race is
        // ordinary rather than exceptional: the slot is simply taken now.
        try {
          unlinkSync(file);
        } catch (unlinkError) {
          if (unlinkError.code !== "ENOENT") throw unlinkError;
        }
        slot -= 1; // retry this slot, which is free unless someone beat us
      }
    } finally {
      try {
        unlinkSync(scratch);
      } catch {
        // Linked into place, or never created.
      }
    }
  }
  throw new Error(`worktree: every slot below ${maxSlots} is claimed`);
}

/** Every claim on disk, newest field shape tolerated. */
export function readClaims(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(name => name.endsWith(".json"))
    .map(name => readClaim(join(dir, name)))
    .filter(claim => claim !== null)
    .sort((a, b) => a.slot - b.slot);
}

/** Whether a named container is up right now. */
function containerRunning(container) {
  try {
    const state = execFileSync("docker", ["inspect", "-f", "{{.State.Running}}", container], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return state === "true";
  } catch {
    // No such container, or no docker at all. Either way it is not running,
    // and that is a different fact from a command failing against one that is.
    return false;
  }
}

/**
 * The MySQL client every statement here runs inside the container, logged in
 * over TCP rather than the socket.
 *
 * The suites log in from the host as root@'%', without TLS, through mysql2.
 * MySQL 8's caching_sha2_password needs either TLS or the server's RSA key for
 * a login its cache does not hold yet, as after every start of this
 * tmpfs-backed container, and mysql2 3.26 no longer fetches that key over a
 * plain connection. Over the socket this client logs in as root@'localhost',
 * a different account, and root@'%' stays uncached. Over TCP it logs in as
 * root@'%', with TLS, which the client negotiates by default and the server
 * offers. That full login puts root@'%' in the cache, so the suites' logins
 * after it succeed. Nothing about the account or its plugin changes.
 */
const MYSQL_CLIENT = ["mysql", "-h", "127.0.0.1", "-uroot", "-proot"];

function sqlArgs(engine, container, statement) {
  return engine === "postgres"
    ? ["exec", container, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-c", statement]
    : ["exec", container, ...MYSQL_CLIENT, "-e", statement];
}

/**
 * Create the slot's database in each running container.
 *
 * 🔴 The first version wrapped the whole thing in one catch that reported
 * every failure as "container not running", and `new` then succeeded anyway.
 * A permission error, a bad password or a full disk therefore left a checkout
 * whose `NEXTLY_TEST_DB` names a database that does not exist — and the
 * integration suites SELF-SKIP when they cannot connect, so the next run went
 * green having tested nothing. Two outcomes that need opposite responses were
 * rendered identically.
 *
 * Now the container is probed separately, so "not running" is established
 * rather than inferred from a failure, and a command that fails against a
 * container that IS running is an error the caller must see.
 */
export function provisionDatabases(
  slot,
  { run = execFileSync, willProvision = () => {}, isRunning = containerRunning } = {}
) {
  const name = databaseFor(slot);
  const results = [];
  for (const { container, engine } of TEST_DATABASES) {
    if (!isRunning(container)) {
      results.push({ container, state: "skipped", detail: "container not running" });
      continue;
    }
    // 🔴 Recorded BEFORE the container is touched, never after.
    //
    // Recording the OUTCOME meant an interrupted run left a record that was
    // short by whatever it had just done. A removal taken later, while that
    // container happened to be stopped, read the skip as "nothing was ever
    // created here", released the slot, and the next worktree inherited a
    // populated database.
    //
    // The record only has to be a SUPERSET of the containers holding the
    // database. Every drop is `IF EXISTS`, so naming one that never received
    // it costs a single statement, while missing one costs the isolation this
    // whole script exists for. Over-recording is the safe direction.
    willProvision(container);
    try {
      // IF NOT EXISTS is not portable to Postgres's CREATE DATABASE, so the
      // existence check is separate and the create is guarded by it.
      const exists = engine === "postgres"
        ? run("docker", ["exec", container, "psql", "-U", "postgres", "-tAc",
            `SELECT 1 FROM pg_database WHERE datname='${name}'`],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
        : run("docker", ["exec", container, ...MYSQL_CLIENT, "-Nse",
            `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='${name}'`],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (exists) {
        results.push({ container, state: "present", detail: name });
        continue;
      }
      const create = engine === "postgres"
        ? `CREATE DATABASE ${name}`
        : `CREATE DATABASE \`${name}\``;
      run("docker", sqlArgs(engine, container, create), { stdio: ["ignore", "ignore", "pipe"] });
      results.push({ container, state: "created", detail: name });
    } catch (error) {
      // The container is up and the command still failed. That is a real
      // error, and reporting it as a skip is how a broken setup reads as a
      // working one.
      results.push({ container, state: "failed", detail: String(error.message ?? error).split("\n")[0] });
    }
  }
  return results;
}

/**
 * The integration suite's per-worker databases for a slot's database on one
 * container: `<name>_pool<n>`, which its global setup creates for a run on more
 * than one worker (`packages/nextly/src/__tests__/worker-database-guard.ts`).
 * A run that ends normally drops them; one killed mid-way leaves them, so a
 * removal has to look. Matched by an anchored pattern, never `LIKE`, where `_`
 * is a wildcard and slot 7's query would also find slot 70's.
 */
function workerDatabasesOf(engine, container, name, run) {
  const pattern = `^${name}_pool[0-9]+$`;
  const listed = engine === "postgres"
    ? run("docker", ["exec", container, "psql", "-U", "postgres", "-tAc",
        `SELECT datname FROM pg_database WHERE datname ~ '${pattern}'`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    : run("docker", ["exec", container, ...MYSQL_CLIENT, "-Nse",
        `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME REGEXP '${pattern}'`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  // Checked again here, so only a name of exactly that shape is ever put into
  // a DROP statement, whatever the server answered.
  const shape = new RegExp(pattern);
  return String(listed).split("\n").map(line => line.trim()).filter(line => shape.test(line));
}

/**
 * Drop the slot's databases: its own, and any per-worker databases an
 * integration run left beside it.
 *
 * Slot 0's database is shared by the primary checkout and every unallocated
 * one, so it is never a removal's to drop. Returning null rather than guarding
 * at the call site keeps the decision in one place and testable.
 */
export function databaseToDrop(slot) {
  return slot === 0 ? null : databaseFor(slot);
}

export function dropDatabases(slot, { run = execFileSync, isRunning = containerRunning } = {}) {
  const name = databaseToDrop(slot);
  if (name === null) {
    return [{ container: "(all)", state: "kept", detail: "slot 0 is the shared default" }];
  }
  const results = [];
  for (const { container, engine } of TEST_DATABASES) {
    if (!isRunning(container)) {
      results.push({ container, state: "skipped", detail: "container not running" });
      continue;
    }
    try {
      for (const each of [...workerDatabasesOf(engine, container, name, run), name]) {
        const drop = engine === "postgres"
          ? `DROP DATABASE IF EXISTS ${each}`
          : `DROP DATABASE IF EXISTS \`${each}\``;
        run("docker", sqlArgs(engine, container, drop), { stdio: ["ignore", "ignore", "pipe"] });
        results.push({ container, state: "dropped", detail: each });
      }
    } catch (error) {
      // Postgres refuses to drop a database with a live connection, which is
      // the ordinary case when a test run is still finishing. Treating that as
      // done is what let a later worktree inherit a populated database.
      results.push({ container, state: "failed", detail: String(error.message ?? error).split("\n")[0] });
    }
  }
  return results;
}

/**
 * Whether a teardown left anything behind.
 *
 * Both a failure and a skip mean the database still exists: one because the
 * drop was refused, the other because nothing was asked. The slot must stay
 * reserved in either case, so they answer the same question here even though
 * they print differently.
 */
export function teardownIncomplete(results, provisioned = null) {
  return results.some(result => {
    if (result.state === "failed") return true;
    if (result.state !== "skipped") return false;
    // A container that never received this slot's database has nothing to
    // drop, so skipping it leaves nothing behind. Without this every removal
    // taken while the containers are down reserved its slot forever, and
    // clearing it meant starting every container to drop databases that were
    // never created — friction with no safety behind it.
    //
    // `null` means the claim predates this record, and then a skip is
    // unaccounted for and the slot is held. Unknown is not empty.
    if (provisioned === null) return true;
    return provisioned.includes(result.container);
  });
}

/**
 * The base snapshots fallow's audit keeps, and the checkout each belongs to.
 *
 * `fallow audit` keeps a copy of the base in the system temporary directory
 * for each checkout it audits, about 230 MB for this repository, and reuses it
 * while that checkout lives. fallow reclaims one whose checkout is gone only
 * after `audit.cacheMaxAgeDays` without use: 30 days by default, counted in
 * whole days. A worktree per pull request outruns that. Where `/tmp` is a
 * 4.9 GB tmpfs, eighteen snapshots filled it in an afternoon: shell writes
 * failed, and the snapshot being written was cut short, so the verdict read
 * from it could not be trusted.
 *
 * The owner is read from the record fallow writes beside each snapshot, a
 * `.last-used` file holding the checkout's path. The snapshot's own name is a
 * hash fallow chose, and its shape has changed between fallow's versions, so
 * recomputing it here would be a second copy of fallow's rule, free to drift
 * from the first.
 */
export const FALLOW_SNAPSHOT_PREFIX = "fallow-audit-base-cache-";
const OWNER_RECORD = ".last-used";

/**
 * The directory fallow puts its snapshots in, which is Rust's
 * `std::env::temp_dir()` and not Node's `os.tmpdir()`: on Unix Rust reads
 * `TMPDIR` alone, while Node also reads `TMP` and `TEMP`, so with only those
 * set the two name different directories. Without `TMPDIR`, Rust falls back to
 * `/tmp`, except on macOS, where it asks the system for the user's own
 * temporary directory, the one `getconf DARWIN_USER_TEMP_DIR` prints. On
 * Windows Rust asks `GetTempPath2`, which reads `TMP`, then `TEMP`, then
 * `USERPROFILE`.
 */
export function fallowTempDir(env = process.env, platform = process.platform, darwinTemp = darwinTempDir) {
  if (platform === "win32") return windowsTempDir(env);
  return env.TMPDIR || (platform === "darwin" ? darwinTemp() : "/tmp");
}

function windowsTempDir(env) {
  return env.TMP || env.TEMP || env.USERPROFILE || tmpdir();
}

/** What Rust falls back to on macOS, or `/tmp` where the system cannot say, as Rust does. */
function darwinTempDir() {
  try {
    const dir = execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return dir.trim() || "/tmp";
  } catch {
    return "/tmp";
  }
}

/** Every snapshot in `tempDir` that records an owner, with that owner. */
export function fallowSnapshots(tempDir) {
  let names;
  try {
    names = readdirSync(tempDir);
  } catch {
    return [];
  }
  return names
    .filter(name => name.startsWith(FALLOW_SNAPSHOT_PREFIX) && name.endsWith(OWNER_RECORD))
    .map(name => ({
      path: join(tempDir, name.slice(0, -OWNER_RECORD.length)),
      owner: recordedOwner(join(tempDir, name)),
    }))
    .filter(snapshot => snapshot.owner !== null);
}

/**
 * The path a snapshot's record names, or null: for a record written by a
 * fallow too old to name its owner, one that is not a plain file of this
 * user's, or one that cannot be read. fallow applies the same trust rule to
 * the record before believing it, and nothing here removes a snapshot whose
 * owner it cannot name.
 */
function recordedOwner(file) {
  try {
    if (!trustedRecord(lstatSync(file))) return null;
    return readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** A plain file, owned by this user where the platform has users to own it. */
function trustedRecord(info) {
  return info.isFile() && (typeof process.getuid !== "function" || info.uid === process.getuid());
}

/**
 * The snapshots `checkout` owns. Both paths are compared resolved, so a
 * checkout reached through a link still finds its own; ask while the checkout
 * exists, since a path that is gone can no longer be resolved.
 */
export function snapshotsOwnedBy(snapshots, checkout) {
  const wanted = canonical(checkout);
  return snapshots.filter(snapshot => canonical(snapshot.owner) === wanted);
}

/**
 * The snapshots whose checkout no longer exists, whichever repository it was
 * a checkout of. Nothing can use one again: fallow reclaims the same ones
 * itself, only 30 days later.
 */
export function abandonedSnapshots(snapshots, exists = existsSync) {
  return snapshots.filter(snapshot => !exists(snapshot.owner));
}

function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Remove one snapshot in the order fallow rebuilds one. The `.sha` record that
 * marks it ready goes first, so an interrupted removal is never taken for a
 * usable snapshot; then the snapshot, then its owner record.
 *
 * The snapshot links the checkout's `node_modules` into itself. `rmSync`
 * removes a link without following it, and a test holds that, because
 * following it would empty a live checkout's dependencies.
 *
 * fallow takes that `.lock` before it reuses, rebuilds or reclaims a snapshot,
 * and this does not, because the only audit that uses a snapshot is one of the
 * checkout it is named for: fallow keys the snapshot by that checkout's root.
 * It is removed only once that checkout is gone, `remove` after git has
 * removed it and `sweep` when its path no longer exists, so an audit still
 * running there has already lost its own files. A fallow sweep reclaiming the
 * same snapshot at once is harmless, since each tolerates the other's
 * deletions. Node also has no portable way to take the lock.
 *
 * The empty `.lock` stays, as fallow leaves it. Another process may hold a
 * lock on that file, and removing it would let the next one lock a new file at
 * the same path, so two processes would each hold "the" lock.
 */
export function removeSnapshot(snapshot) {
  rmSync(`${snapshot.path}.sha`, { force: true });
  rmSync(snapshot.path, { recursive: true, force: true });
  rmSync(`${snapshot.path}${OWNER_RECORD}`, { force: true });
}

/**
 * Remove each snapshot and report each one, or print `none` when there are
 * none, so the output says the question was asked. Returns how many could not
 * be removed.
 */
function removeSnapshots(snapshots, indent, none) {
  if (snapshots.length === 0) console.log(`${indent}${none}`);
  return snapshots.filter(snapshot => !removedAndReported(snapshot, indent)).length;
}

/** Remove one snapshot and say so; returns whether it is gone. */
function removedAndReported(snapshot, indent) {
  try {
    removeSnapshot(snapshot);
    console.log(`${indent}fallow base snapshot removed: ${snapshot.path}`);
    return true;
  } catch (error) {
    console.log(`${indent}fallow base snapshot NOT removed: ${snapshot.path} (${error.code ?? error.message})`);
    console.log(`${indent}  once the cause is fixed, \`pnpm worktree sweep\` removes it`);
    return false;
  }
}

/** Merge the slot's env into a checkout's local settings, keeping the rest. */
export function settingsWithEnv(existing, env) {
  const current = existing ?? {};
  return { ...current, env: { ...(current.env ?? {}), ...env } };
}

function writeSettings(path, env) {
  const dir = join(path, ".claude");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "settings.local.json");
  const existing = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  writeFileSync(file, `${JSON.stringify(settingsWithEnv(existing, env), null, 2)}\n`);
  return file;
}

function commonDir() {
  return resolve(root, git(["rev-parse", "--git-common-dir"]));
}

/** The primary checkout holds slot 0, whether or not anything recorded it. */
function ensurePrimaryClaim(dir) {
  const file = join(dir, "0.json");
  if (existsSync(file)) return;
  mkdirSync(dir, { recursive: true });
  // 🔴 git is asked BEFORE the claim exists. Creating the file first and then
  // shelling out left an empty `0.json` whenever that call threw: `existsSync`
  // short-circuits every later call, the empty file parses as nothing, and the
  // next `worktree new` took slot 0 — the primary checkout's ports and its
  // shared `nextly_test` database, which is the collision this module exists
  // to prevent.
  const primary = worktreeRecords(git(["worktree", "list", "--porcelain"]))[0];
  const body = `${JSON.stringify({ slot: 0, path: primary?.path ?? root, branch: primary?.branch ?? null, primary: true }, null, 2)}\n`;
  const scratch = join(dir, `.0.${process.pid}.primary.tmp`);
  writeFileSync(scratch, body);
  try {
    linkSync(scratch, file);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    try {
      unlinkSync(scratch);
    } catch {
      // Linked into place, or never created.
    }
  }
}

/** Merge the list of containers holding this slot's database into its claim. */
export function recordProvisioned(dir, slot, containers) {
  const file = join(dir, `${slot}.json`);
  let claim;
  try {
    claim = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return; // No readable claim to annotate.
  }
  const merged = [...new Set([...(claim.provisioned ?? []), ...containers])];
  writeFileSync(file, `${JSON.stringify({ ...claim, provisioned: merged }, null, 2)}\n`);
}

/**
 * Provision a slot's databases and record each container as it is reached.
 *
 * 🔴 The two callers used to wire this themselves, which meant a test could
 * supply its own `willProvision` and pass whether the CLAIM FILE was written
 * at all. Either caller could have stopped recording and every test stayed
 * green. The wiring is the thing that has to hold, so it lives here and both
 * commands call it.
 */
export function provisionAndRecord(dir, slot, options = {}) {
  return provisionDatabases(slot, {
    ...options,
    willProvision: container => recordProvisioned(dir, slot, [container]),
  });
}

function report(results, indent = "    ") {
  for (const { container, state, detail } of results) {
    console.log(`${indent}${container}: ${state}${detail ? ` — ${detail}` : ""}`);
  }
}

function commandNew(branch, from, worktreeRoot) {
  const dir = claimDir(commonDir());
  ensurePrimaryClaim(dir);

  const target = join(worktreeRoot, `${basename(root)}-${branch.split("/").join("-")}`);
  if (existsSync(target)) {
    console.error(`worktree: ${target} already exists — refusing to write into it`);
    process.exit(2);
  }

  // Claimed BEFORE the checkout is created, so a concurrent run cannot take
  // the same number in the window between choosing and recording it.
  const slot = claimSlot(dir, { path: target, branch });

  try {
    git(["worktree", "add", "-b", branch, target, from]);
  } catch (error) {
    // The claim describes a checkout that was never created, so release it
    // rather than leaking the slot.
    try {
      unlinkSync(join(dir, `${slot}.json`));
    } catch {
      // Already gone is the outcome we wanted.
    }
    throw error;
  }

  const env = slotEnv(slot);
  const settings = writeSettings(target, env);
  // The record is written per container as provisioning reaches it, so an
  // interrupted run leaves a record that is never short of what exists.
  const provisioned = provisionAndRecord(dir, slot);
  const failed = provisioned.filter(result => result.state === "failed");

  console.log(`worktree: ${target}`);
  console.log(`  branch ${branch} from ${from}, slot ${slot}`);
  console.log(`  ports ${PORT_NAMES.map(name => `${name}=${env[name]}`).join(" ")}`);
  console.log(`  test database ${databaseFor(slot)}`);
  report(provisioned);
  console.log(`  ${settings} carries the env, so Claude Code sessions there pick it up`);

  if (failed.length > 0) {
    console.error(
      `\nworktree: ${failed.length} database(s) could not be created against a RUNNING container.`
    );
    console.error("  The checkout exists but its integration lanes would self-skip, which reads");
    console.error("  as a pass. Fix the cause and run `pnpm worktree provision` in that checkout.");
    process.exit(1);
  }
  if (provisioned.some(result => result.state === "skipped")) {
    console.log("\n  Some containers are down, so their databases do not exist yet.");
    console.log("  After `docker start ...`, run `pnpm worktree provision` in that checkout.");
  }
}

function commandRemove(target, { keepBranch, force }) {
  const records = worktreeRecords(git(["worktree", "list", "--porcelain"]));
  const match = findWorktree(records, target);

  if (!match) {
    console.error(`worktree: no checkout matches '${target}' by branch or path.`);
    console.error("  `pnpm worktree list` shows them. Removal matches exactly, never by prefix.");
    process.exit(2);
  }
  if (resolve(match.path) === root) {
    console.error("worktree: refusing to remove the checkout this command is running in");
    process.exit(2);
  }

  const dir = claimDir(commonDir());
  const claims = readClaims(dir);
  const claim = claims.find(entry => resolve(entry.path) === resolve(match.path));
  const slot = claim?.slot ?? 0;

  const file = claim ? join(dir, `${slot}.json`) : null;

  // 🔴 The databases used to be dropped FIRST, so a checkout git then refused
  // to remove — a dirty one, which is exactly the case the non-force default
  // exists to protect — kept its files while every running container lost its
  // database. A routine cleanup partially destroyed the environment it was
  // meant to preserve.
  //
  // Git goes first now. The slot cannot be reissued in the meantime because
  // the claim is marked BEFORE the checkout disappears: `isReclaimable`
  // refuses a claim carrying `pendingCleanup`, so the window where the path is
  // gone but the claim is not yet resolved is not a window anyone can take.
  if (file) {
    writeFileSync(file, `${JSON.stringify({ ...claim, pendingCleanup: true }, null, 2)}\n`);
  }

  // Chosen before git removes the checkout, since a path that is gone can no
  // longer be resolved to compare with the one fallow recorded. Removed only
  // once git has removed the checkout, so a refused removal changes nothing.
  // One that cannot be removed is reported and left for `sweep`, as a slot
  // whose databases cannot be dropped is: the checkout is gone either way, and
  // `sweep` is the command that retries, and exits 1 while something is left.
  const snapshots = snapshotsOwnedBy(fallowSnapshots(fallowTempDir()), match.path);

  const removeArgs = ["worktree", "remove", match.path];
  if (force) removeArgs.splice(2, 0, "--force");
  try {
    git(removeArgs);
  } catch (error) {
    // `--force` used to be unconditional, which discards uncommitted work from
    // a routine cleanup command. Refusing is the safe default; the message
    // says how to proceed once the work is dealt with. Nothing has been
    // dropped at this point, so the checkout is exactly as it was.
    if (file) {
      writeFileSync(file, `${JSON.stringify(claim, null, 2)}\n`);
    }
    console.error(`worktree: refusing to remove ${match.path}`);
    console.error(`  ${String(error.message ?? error).split("\n").filter(Boolean).slice(-1)[0]}`);
    console.error("  Commit or stash the work, or pass --force to discard it.");
    console.error("  Its databases are untouched.");
    process.exit(1);
  }

  const dropped = dropDatabases(slot);
  const incomplete = teardownIncomplete(dropped, claim?.provisioned ?? null) && slot !== 0;

  let branchState = "kept";
  if (!keepBranch && match.branch) {
    // `-d` refuses an unmerged branch; `-D` deletes it regardless. The first
    // version used `-D` while its comment claimed git would decline, so a
    // routine cleanup silently destroyed unpushed commits.
    try {
      git(["branch", force ? "-D" : "-d", match.branch]);
      branchState = force ? "force-deleted" : "deleted";
    } catch {
      branchState = "kept (unmerged — delete it yourself, or re-run with --force)";
    }
  }

  console.log(`worktree: removed ${match.path}`);
  report(dropped);
  console.log(`  branch ${match.branch ?? "(detached)"}: ${branchState}`);
  removeSnapshots(snapshots, "  ", "fallow base snapshot: none recorded for this checkout");

  if (!file) {
    console.log(`  no slot claim recorded for this checkout; nothing to release`);
    return;
  }
  if (incomplete) {
    // Retain the reservation. Releasing a slot whose database still exists is
    // how the next checkout inherits another run's tables.
    writeFileSync(file, `${JSON.stringify({ ...claim, pendingCleanup: true, path: match.path }, null, 2)}\n`);
    console.log(`  slot ${slot} RESERVED, not released — its databases still exist`);
    console.log("  start the test containers and run `pnpm worktree sweep` to release it");
  } else {
    try {
      unlinkSync(file);
    } catch {
      // Already gone is the outcome we wanted.
    }
    console.log(`  slot ${slot} released`);
  }
}

/** Retry database creation for the checkout this runs in. */
function commandProvision() {
  const env = existsSync(join(root, ".claude", "settings.local.json"))
    ? JSON.parse(readFileSync(join(root, ".claude", "settings.local.json"), "utf8")).env ?? {}
    : {};
  // The same unvalidated conversion `worktree env` carried: a hand-edited
  // settings file with a nonsense slot provisioned `nextly_test_wNaN` and
  // reported success.
  const slot = parseSlot(String(env.NEXTLY_WORKTREE_SLOT ?? 0));
  if (slot === null) {
    console.error(
      `worktree: .claude/settings.local.json sets NEXTLY_WORKTREE_SLOT=` +
        `${env.NEXTLY_WORKTREE_SLOT}, which is not a slot from 0 to ${MAX_SLOTS - 1}`
    );
    process.exit(2);
  }
  const dir = claimDir(commonDir());
  const results = provisionAndRecord(dir, slot);
  console.log(`worktree: provisioning slot ${slot} (${databaseFor(slot)})`);
  report(results, "  ");
  const failed = results.filter(result => result.state === "failed");
  const skipped = results.filter(result => result.state === "skipped");
  if (failed.length > 0) process.exit(1);
  if (skipped.length > 0) {
    // Every container `provisionDatabases` checks, so following this and
    // retrying actually clears the skip. Naming a subset left postgres15
    // skipped and the retry exited 1 again with no new information.
    console.log(
      `\n  Start the containers first: docker start ${TEST_DATABASES.map(entry => entry.container).join(" ")}`
    );
    process.exit(1);
  }
}

/**
 * Clear what outlived its checkout: fallow base snapshots, and slots whose
 * databases survived removal. Then report what idle live checkouts hold that
 * could go, removing it only with `--apply`. Exits 1 while something it set
 * out to remove is left.
 */
async function commandSweep(options) {
  const unremoved = sweepSnapshots();
  const stuck = releaseReservedSlots(claimDir(commonDir()));
  const failed = await reclaimIdle(options);
  if (unremoved > 0 || stuck > 0 || failed > 0) process.exit(1);
}

/**
 * With `--stale` and `--builds`, the stale checkouts and the build output of
 * idle ones, in that order: removing a stale checkout frees its builds too,
 * so build output is not offered for one already on its way out. Each
 * candidate passes the in-use gate or is skipped with its reasons, and is
 * asked again just before it goes. The primary checkout and the one this runs
 * in are never offered. Returns how many removals failed.
 *
 * The base snapshots fallow keeps for live checkouts are not offered: fallow
 * locks one while an audit reads it, and Node has no portable way to take that
 * lock, so removing one could pull it from under a running audit. Snapshots
 * of checkouts that are gone are cleared above, as before.
 */
async function reclaimIdle(options) {
  const kinds = SWEEP_KINDS.filter(kind => options[kind.flag]);
  if (kinds.length === 0) return printSweepHint();
  const context = sweepContext();
  const words = SWEEP_WORDS[String(options.apply)];
  const tally = { freed: 0, unknown: 0, failed: 0 };
  console.log(words.header);
  for (const kind of kinds) await reportKind(kind, await kind.candidates(context), { apply: options.apply, tally, kind, context });
  console.log(describeFreed(words.freed, tally));
  return tally.failed;
}

const SWEEP_WORDS = {
  true: { header: "worktree sweep --apply: removing what no one is using", freed: "freed" },
  false: { header: "worktree sweep: a report — nothing below is removed; --apply removes it", freed: "would free" },
};

const SWEEP_KINDS = [
  {
    flag: "stale",
    title: `stale checkouts, idle ${IDLE_DAYS.stale}+ d (--stale)`,
    log: "checkout",
    candidates: staleCandidates,
    remove: candidate => removedThroughRemove(candidate.path),
  },
  {
    flag: "builds",
    title: `build output in checkouts idle ${IDLE_DAYS.builds}+ d (--builds)`,
    log: "build",
    candidates: buildCandidates,
    remove: candidate => moveAsideAndRemove(candidate.path),
  },
];

function printSweepHint() {
  console.log("worktree sweep: --stale and --builds report what idle checkouts hold; --apply removes it");
  return 0;
}

/**
 * What every kind reads once per run to find its candidates: the checkouts
 * and the in-use facts. Those facts are minutes old by the time a removal
 * comes, so `recheck` reads them again just before each one.
 */
function sweepContext() {
  const records = worktreeRecords(git(["worktree", "list", "--porcelain"]));
  const common = commonDir();
  const claims = readClaims(claimDir(common));
  const facts = currentFacts();
  // When this run last removed something in each checkout, so its own
  // removals do not read as someone using the checkout.
  const ownRemovals = new Map();
  return {
    common,
    now: facts.now,
    others: records.slice(1).filter(record => resolve(record.path) !== root),
    gate: inUseGate(claims, facts),
    recheck: recheckGate(claims, currentFacts, ownRemovals),
    ownRemovals,
    leaving: new Set(),
  };
}

function currentFacts() {
  return { processCwds: processCwds(), heldCwds: heldCwds(), now: Date.now() };
}

/**
 * The gate asked again for the candidate about to go, with every fact read at
 * that moment and nothing remembered from an earlier candidate: a shell that
 * entered the checkout a millisecond after the last removal must stop the
 * next one. A candidate's own late reasons, such as build output written
 * since it was found, are read again too.
 */
export function recheckGate(claims, readFacts = currentFacts, ownRemovals = new Map()) {
  return async candidate => {
    const lastActive = candidate.readLastActive(ownRemovals.get(candidate.checkout) ?? 0);
    const reasons = await inUseGate(claims, readFacts())(candidate.checkout, candidate.idleDays, lastActive);
    return [...reasons, ...candidate.lateReasons()];
  };
}

/** The gate for one checkout, asking its slot's ports when it holds a slot. */
function inUseGate(claims, facts) {
  return async (checkout, idleDays, lastActive) => {
    const claim = claims.find(entry => resolve(entry.path) === resolve(checkout));
    const answering = claim ? await answeringPorts(Object.values(portsFor(claim.slot))) : [];
    return inUseReasons(checkout, { ...facts, answering, lastActive, idleDays });
  };
}

/** What `recheck` needs to ask about a candidate again: its checkout, its threshold, and its own late reasons. */
function owned(checkout, idleDays, lateReasons) {
  return { checkout, idleDays, readLastActive: ownUntil => lastActivity(checkout, ownUntil), lateReasons };
}

async function staleCandidates(context) {
  const candidates = [];
  for (const record of context.others) {
    // Read before anything else runs git there.
    const lastActive = lastActivity(record.path);
    const classifier = outputClassifier(record.path);
    const late = () => [...staleReasons(record.path), ...ignoredReasons(record.path, classifier, Date.now())];
    const reasons = [
      ...recordReasons(record),
      ...late(),
      ...(await context.gate(record.path, IDLE_DAYS.stale, lastActive)),
    ];
    if (reasons.length === 0) context.leaving.add(record.path);
    candidates.push({ ...owned(record.path, IDLE_DAYS.stale, late), path: record.path, reasons });
  }
  return candidates;
}

/**
 * What its ignored files say about a stale checkout: whether any of them may
 * be work, which `git worktree remove` would delete even without `--force`,
 * and whether its build output was written lately.
 */
function ignoredReasons(checkout, classifier, now) {
  const ignored = listedIgnored(checkout, classifier);
  if (ignored === null) return ["cannot list its ignored files"];
  return [
    ignoredWorkReason(checkout, ignored, { isOwnSettings, isRegenerated: classifier.isRegenerated }),
    buildActivityReason(checkout, buildOutputOf(ignored, classifier.isBuildOutput), IDLE_DAYS.stale, now),
  ].filter(Boolean);
}

/** Whether `file` is the settings file `worktree new` wrote, exactly as it wrote it. */
function isOwnSettings(file) {
  if (!file.endsWith(join(".claude", "settings.local.json"))) return false;
  try {
    return isWrittenForSlot(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return false;
  }
}

/**
 * Whether settings are exactly what `worktree new` writes for the slot they
 * name: every one of the slot's variables, each with the slot's value, and
 * nothing else. A changed port, a missing variable or an added key is
 * someone's configuration, and it keeps the checkout.
 */
export function isWrittenForSlot(settings) {
  const slot = parseSlot(String(settings?.env?.NEXTLY_WORKTREE_SLOT));
  return slot !== null && JSON.stringify(settings) === JSON.stringify(settingsWithEnv(null, slotEnv(slot)));
}

function recordReasons(record) {
  return [
    record.locked && "it is locked",
    record.prunable && "git reports it prunable; `git worktree prune` is the tool for that",
  ].filter(Boolean);
}

async function buildCandidates(context) {
  const candidates = [];
  for (const record of context.others.filter(entry => !context.leaving.has(entry.path))) {
    candidates.push(...(await buildCandidatesIn(record, context)));
  }
  return candidates;
}

/**
 * One checkout's build output, held to the gate and to when the output itself
 * was last written. A checkout in use is one line, not one per directory.
 */
async function buildCandidatesIn(record, { gate, now }) {
  const lastActive = lastActivity(record.path);
  const classifier = outputClassifier(record.path);
  const ignored = listedIgnored(record.path, classifier);
  if (ignored === null) return [{ path: record.path, reasons: ["cannot list its ignored files"] }];
  const found = buildOutputOf(ignored, classifier.isBuildOutput);
  if (found.length === 0) return [];
  // Only the outputs still there: one this run has already removed has no
  // time to read, and reading it would answer "cannot tell".
  const remaining = () => found.filter(relative => existsSync(join(record.path, relative)));
  const late = (at = Date.now()) => [buildActivityReason(record.path, remaining(), IDLE_DAYS.builds, at)].filter(Boolean);
  const reasons = [...(await gate(record.path, IDLE_DAYS.builds, lastActive)), ...late(now)];
  if (reasons.length > 0) return [{ path: record.path, what: `${found.length} build output path(s)`, reasons }];
  return found.map(relative => ({ ...owned(record.path, IDLE_DAYS.builds, late), path: join(record.path, relative), reasons }));
}

function listedIgnored(checkout, classifier) {
  try {
    return ignoredIn(checkout, classifier.isRegenerated);
  } catch {
    return null;
  }
}

/**
 * Print one kind's candidates, and with `apply` remove the ones the gate let
 * through. Sizes come from one `du` run per kind, taken before anything goes.
 */
async function reportKind(kind, candidates, run) {
  console.log(`${kind.title}:`);
  if (candidates.length === 0) return console.log("  none");
  const sizes = diskUsage(candidates.filter(isFree).map(candidate => candidate.path));
  for (const candidate of candidates) {
    await settle(candidate, sizes.get(candidate.path), run);
  }
}

function isFree(candidate) {
  return candidate.reasons.length === 0;
}

function settle(candidate, bytes, run) {
  if (!isFree(candidate)) return console.log(`  skipped ${candidate.path}${aside(candidate)}: ${candidate.reasons.join("; ")}`);
  if (!run.apply) return offer(candidate, bytes, run.tally);
  return removeOne(candidate, bytes, run);
}

function aside(candidate) {
  return candidate.what ? ` (${candidate.what})` : "";
}

function offer(candidate, bytes, tally) {
  countFreed(tally, bytes);
  console.log(`  would remove ${candidate.path} (${formatBytes(bytes)})${aside(candidate)}`);
}

async function removeOne(candidate, bytes, { tally, kind, context }) {
  const outcome = await removeIfStillFree(candidate, { recheck: context.recheck, remove: kind.remove });
  if (outcome.skipped) return console.log(`  skipped ${candidate.path}: ${outcome.reason}`);
  if (!outcome.removed) {
    tally.failed += 1;
    return console.log(`  NOT removed ${candidate.path}: ${outcome.reason}`);
  }
  logRemoval(context.common, kind.log, candidate.path, bytes);
  // A millisecond past now, since the directory's time can carry a fraction.
  context.ownRemovals.set(candidate.checkout, Date.now() + 1);
  countFreed(tally, bytes);
  console.log(`  removed ${candidate.path} (${formatBytes(bytes)})`);
}

/**
 * Remove a stale checkout through `worktree remove` itself, never `--force`:
 * git's refusal to remove a dirty checkout protects uncommitted work, and the
 * slot, databases and snapshot are given back as for any removal. Git deletes
 * ignored files even so, which is why a stale checkout holding ignored files
 * that may be work is never offered. Its report goes straight to this run's
 * output.
 */
function removedThroughRemove(checkout) {
  const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "remove", checkout], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
  });
  return run.status === 0 ? { removed: true } : { removed: false, reason: "`worktree remove` refused it" };
}

/**
 * Remove the fallow base snapshots whose checkout is gone, however it went:
 * `remove` takes a checkout's own, but a checkout deleted any other way leaves
 * its snapshot behind. Returns how many could not be removed.
 */
function sweepSnapshots() {
  const abandoned = abandonedSnapshots(fallowSnapshots(fallowTempDir()));
  return removeSnapshots(abandoned, "", "worktree: no fallow base snapshot has outlived its checkout");
}

/**
 * Release the slots in `dir` whose databases could not be dropped at removal
 * time, dropping them with `drop`; returns how many stay reserved. `drop` is a
 * parameter so a test can stand in for the containers.
 */
export function releaseReservedSlots(dir, { drop = dropDatabases } = {}) {
  const pending = readClaims(dir).filter(claim => claim.pendingCleanup);
  if (pending.length === 0) {
    console.log("worktree: no slot is waiting on database cleanup");
    return 0;
  }
  // One at a time, in order, as each prints its own report.
  return pending.filter(claim => stillReserved(dir, claim, drop)).length;
}

/** Drop one reserved slot's databases, and release the slot once none is left; returns whether it stays reserved. */
function stillReserved(dir, claim, drop) {
  const results = drop(claim.slot);
  console.log(`slot ${claim.slot} (${databaseFor(claim.slot)}):`);
  report(results, "  ");
  if (teardownIncomplete(results, claim.provisioned ?? null)) {
    console.log(`  still reserved`);
    return true;
  }
  try {
    unlinkSync(join(dir, `${claim.slot}.json`));
  } catch {
    // Already gone is the outcome we wanted.
  }
  console.log(`  released`);
  return false;
}

/**
 * Every checkout and the slot it holds; with `--sizes`, the disk each one
 * takes, from one `du` run so a file hard-linked into several checkouts (as
 * pnpm links its store) is counted once, under the first listed.
 */
function commandList({ sizes }) {
  const records = worktreeRecords(git(["worktree", "list", "--porcelain"]));
  const dir = claimDir(commonDir());
  const claims = readClaims(dir);
  const usage = sizes ? diskUsage(records.map(record => record.path)) : null;
  for (const record of records) {
    const claim = claims.find(entry => resolve(entry.path) === resolve(record.path));
    const slot = claim?.slot ?? 0;
    const env = slotEnv(slot);
    const size = usage ? `${formatBytes(usage.get(record.path)).padStart(12)}  ` : "";
    console.log(
      `slot ${String(slot).padEnd(3)} ${PORT_NAMES.map(n => env[n]).join("/")}  ` +
        `${databaseFor(slot).padEnd(18)} ${size}${record.branch ?? "(detached)"}  ${record.path}`
    );
  }
  for (const claim of claims.filter(c => c.pendingCleanup)) {
    console.log(`slot ${String(claim.slot).padEnd(3)} RESERVED — databases from ${claim.path} were never dropped`);
  }
  if (usage) console.log("sizes count a file hard-linked into several checkouts once, under the first listed");
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = name => {
    const at = rest.indexOf(`--${name}`);
    return at === -1 ? null : rest[at + 1];
  };

  if (command === "new") {
    const branch = rest[0];
    if (!branch || branch.startsWith("--")) {
      console.error("worktree: new <branch> [--from <ref>] [--root <dir>]");
      process.exit(2);
    }
    return commandNew(branch, flag("from") ?? INTEGRATION_BASE, resolve(flag("root") ?? join(root, "..")));
  }
  if (command === "remove") {
    const target = rest[0];
    if (!target || target.startsWith("--")) {
      console.error("worktree: remove <branch|path> [--keep-branch] [--force]");
      process.exit(2);
    }
    return commandRemove(target, {
      keepBranch: rest.includes("--keep-branch"),
      force: rest.includes("--force"),
    });
  }
  if (command === "list") return commandList({ sizes: rest.includes("--sizes") });
  if (command === "provision") return commandProvision();
  if (command === "sweep") {
    return commandSweep({
      apply: rest.includes("--apply"),
      builds: rest.includes("--builds"),
      stale: rest.includes("--stale"),
    });
  }
  if (command === "env") {
    // `flag` returns null when the option is absent and undefined when it is
    // present with nothing after it, and those mean different things here: no
    // `--slot` is the primary checkout, a `--slot` with no value is a typo.
    const raw = flag("slot");
    const slot = raw === null ? 0 : parseSlot(raw);
    if (slot === null) {
      console.error(`worktree: --slot needs an integer from 0 to ${MAX_SLOTS - 1}`);
      process.exit(2);
    }
    const env = slotEnv(slot);
    for (const [key, value] of Object.entries(env)) console.log(`export ${key}=${value}`);
    return;
  }
  console.error("worktree: new | list | remove | provision | sweep | env");
  process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]).endsWith("worktree.mjs")) {
  main();
}
