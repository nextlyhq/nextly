/**
 * What a slot decides, and the ways allocating one has gone wrong.
 *
 * Every case below is a defect that shipped and was caught in review. They are
 * kept as tests rather than as comments because each one reads as correct code:
 * a suffix match looks like a match, a force flag looks like thoroughness, and
 * a catch that reports "container not running" looks like tolerance.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_PORTS,
  PORT_NAMES,
  claimSlot,
  databaseFor,
  MAX_SLOTS,
  TEST_DATABASES,
  databaseToDrop,
  dropDatabases,
  findWorktree,
  isReclaimable,
  parseSlot,
  portsFor,
  provisionAndRecord,
  provisionDatabases,
  readClaims,
  releaseReservedSlots,
  settingsWithEnv,
  slotEnv,
  teardownIncomplete,
  worktreePaths,
  worktreeRecords,
} from "./worktree.mjs";

describe("the ports a slot owns", () => {
  /*
   * Slot 0 is the primary checkout. AGENTS.md, playwright.config.ts and
   * playwright.production.config.ts all name these numbers, so changing them
   * would invalidate every one of those at once.
   */
  it("leaves slot 0 exactly as the repository documents it", () => {
    expect(portsFor(0)).toEqual({ PORT: 3000, E2E_PORT: 3100, E2E_PROD_PORT: 3101 });
  });

  /*
   * 🔴 The defect this file exists for. The first version gave each port its
   * own arithmetic series — playground at 3000 + 10n, e2e at 3100 + 10n — and
   * the series INTERSECT: slot 10's playground port was 3100, which is slot 0's
   * e2e port. Independent series look separated at the slots anyone tries by
   * hand, so no amount of spot-checking finds it.
   */
  it("allocates 64 slots without a single port collision", () => {
    const seen = new Map();
    for (let slot = 0; slot < 64; slot += 1) {
      for (const [name, port] of Object.entries(portsFor(slot))) {
        expect(seen.has(port), `${port} taken by ${seen.get(port)} and slot ${slot}.${name}`).toBe(
          false
        );
        seen.set(port, `slot ${slot}.${name}`);
      }
    }
    expect(seen.size).toBe(64 * PORT_NAMES.length);
  });

  it("never lets an allocated slot reach a documented default", () => {
    const defaults = new Set(Object.values(DEFAULT_PORTS));
    for (let slot = 1; slot < 64; slot += 1) {
      for (const port of Object.values(portsFor(slot))) {
        expect(defaults.has(port)).toBe(false);
      }
    }
  });

  /*
   * A port absent from the slot environment is a port nobody allocates, and
   * nothing says so — the collision simply happens. E2E_PROD_PORT was missing.
   */
  it("covers every server port the repository binds", () => {
    expect(PORT_NAMES).toContain("E2E_PROD_PORT");
    const env = slotEnv(3);
    for (const name of PORT_NAMES) expect(env[name]).toBeDefined();
  });

  /*
   * A single TEST_POSTGRES_URL cannot serve both Postgres legs: 15 is on 5434
   * and 17 on 5435, so an environment carrying a whole URL would point the
   * `:postgres15` lane at the 17 container and pass for a version it never ran.
   */
  it("carries a database name rather than a connection URL", () => {
    for (const value of Object.values(slotEnv(4))) expect(value).not.toMatch(/:\/\//);
  });
});

describe("the database a slot owns", () => {
  it("gives each slot above 0 its own", () => {
    expect(databaseFor(0)).toBe("nextly_test");
    expect(new Set([0, 1, 2, 3].map(databaseFor)).size).toBe(4);
  });

  /*
   * Slot 0's database is shared by the primary checkout and every unallocated
   * one, so a removal that dropped it would break everyone else's test run —
   * from a command whose whole purpose is tidying up.
   */
  it("never drops the shared default", () => {
    expect(databaseToDrop(0)).toBeNull();
    expect(databaseToDrop(2)).toBe("nextly_test_w2");
  });
});

describe("dropping a slot's databases", () => {
  /**
   * A stand-in for the test containers: the databases each one holds, the
   * listing queries answered from them, and DROP removing from them. The
   * integration suite's per-worker databases (`<slot database>_pool<n>`, made
   * by its global setup) are planted beside the slot's own.
   */
  function servers(held) {
    const databases = new Map(Object.entries(held).map(([c, names]) => [c, new Set(names)]));
    const run = (_cmd, args) => {
      const container = args[1];
      const statement = args[args.length - 1];
      const held = databases.get(container);
      const listing = /'\^(.+)\$'/.exec(statement);
      if (/^SELECT/.test(statement) && listing) {
        const pattern = new RegExp(`^${listing[1]}$`);
        return [...held].filter(name => pattern.test(name)).join("\n");
      }
      const drop = /^DROP DATABASE IF EXISTS `?(\w+)`?$/.exec(statement);
      if (drop) {
        held.delete(drop[1]);
        return "";
      }
      throw new Error(`unexpected statement: ${statement}`);
    };
    return { databases, run, isRunning: () => true };
  }

  it("drops the slot's per-worker databases with its own, on every container", () => {
    const { databases, run, isRunning } = servers({
      "nextly-postgres17-test": ["nextly_test_w7", "nextly_test_w7_pool1", "nextly_test_w7_pool2", "nextly_test_w70_pool1"],
      "nextly-postgres15-test": ["nextly_test_w7"],
      "nextly-mysql-test": ["nextly_test_w7", "nextly_test_w7_pool1"],
    });
    const results = dropDatabases(7, { run, isRunning });

    expect([...databases.get("nextly-postgres17-test")]).toEqual(["nextly_test_w70_pool1"]);
    expect([...databases.get("nextly-postgres15-test")]).toEqual([]);
    expect([...databases.get("nextly-mysql-test")]).toEqual([]);
    expect(results.filter(r => r.state === "dropped").map(r => r.detail)).toContain("nextly_test_w7_pool2");
    expect(teardownIncomplete(results)).toBe(false);
  });
});

describe("how provisioning and removal log in to MySQL", () => {
  /*
   * The suites log in from the host as root@'%' through mysql2, which since
   * 3.26 cannot finish a caching_sha2_password login the server has not cached
   * yet without TLS, and the cache is empty after every `docker start`. A
   * client login over the socket is root@'localhost' and caches nothing for
   * root@'%'; one over TCP is root@'%', over TLS, and does. So after a start,
   * `pnpm worktree provision` logging in over TCP is what lets the suites in.
   */
  const overTcp = args => {
    const host = args.indexOf("-h");
    return args[0] === "mysql" && host !== -1 && args[host + 1] === "127.0.0.1";
  };
  /** The client arguments of every statement `act` runs in the MySQL container. */
  function mysqlLogins(act) {
    const logins = [];
    act((_cmd, args) => {
      if (args[1] === "nextly-mysql-test") logins.push(args.slice(2));
      return "";
    });
    return logins;
  }

  it("provisions over TCP, not the socket", () => {
    const logins = mysqlLogins(run => provisionDatabases(3, { run, isRunning: () => true }));
    // The existence check and the create: both reached, so an empty list of
    // socket logins below is not a list of no logins at all.
    expect(logins).toHaveLength(2);
    expect(logins.filter(args => !overTcp(args))).toEqual([]);
  });

  it("drops over TCP as well", () => {
    const logins = mysqlLogins(run => dropDatabases(3, { run, isRunning: () => true }));
    // The per-worker listing and the drop.
    expect(logins).toHaveLength(2);
    expect(logins.filter(args => !overTcp(args))).toEqual([]);
  });
});

describe("reading git's worktree listing", () => {
  const porcelain = [
    "worktree /repo",
    "HEAD abc",
    "branch refs/heads/main",
    "",
    "worktree /tmp/repo-fix-feature",
    "HEAD def",
    "branch refs/heads/fix-feature",
  ].join("\n");

  it("reads the branch, not just the path", () => {
    expect(worktreeRecords(porcelain)).toEqual([
      { path: "/repo", branch: "main" },
      { path: "/tmp/repo-fix-feature", branch: "fix-feature" },
    ]);
  });

  it("still answers with paths for callers that only need those", () => {
    expect(worktreePaths(porcelain)).toEqual(["/repo", "/tmp/repo-fix-feature"]);
  });

  it("reads nothing out of an empty listing rather than inventing a record", () => {
    expect(worktreeRecords("")).toEqual([]);
  });
});

describe("choosing which checkout a removal names", () => {
  const records = [
    { path: "/repo", branch: "main" },
    { path: "/tmp/repo-fix-feature", branch: "fix-feature" },
  ];

  it("matches an exact branch", () => {
    expect(findWorktree(records, "fix-feature", p => p)?.path).toBe("/tmp/repo-fix-feature");
  });

  /*
   * 🔴 Removal used to select the first checkout whose PATH ended with the
   * requested name, and a path suffix is not a branch: asking to remove
   * `feature` matched the `fix-feature` checkout and then force-deleted it.
   * A removal is not a place for a near-miss.
   */
  it("refuses a name that is only a suffix of another branch", () => {
    expect(findWorktree(records, "feature", p => p)).toBeNull();
  });

  it("matches an exact path", () => {
    expect(findWorktree(records, "/repo", p => p)?.branch).toBe("main");
  });

  it("returns nothing rather than guessing when the target is unknown", () => {
    expect(findWorktree(records, "no-such-branch", p => p)).toBeNull();
  });
});

describe("whether a slot claim may be taken over", () => {
  it("takes over a claim whose checkout is gone", () => {
    expect(isReclaimable({ slot: 1, path: "/gone" }, () => false)).toBe(true);
  });

  it("leaves a claim whose checkout still exists", () => {
    expect(isReclaimable({ slot: 1, path: "/here" }, () => true)).toBe(false);
  });

  /*
   * 🔴 A removal whose databases could not be dropped keeps its claim. Reissuing
   * that slot would hand the next checkout another run's fixed-name system
   * tables — `nextly_schema_events` and its neighbours cannot be prefixed —
   * which is the collision the whole mechanism exists to prevent.
   */
  it("never takes over a slot whose databases were never dropped", () => {
    expect(isReclaimable({ slot: 1, path: "/gone", pendingCleanup: true }, () => false)).toBe(false);
  });

  /*
   * 🔴 An unreadable claim used to read as reclaimable, and that is the
   * dangerous direction. A claim mid-write, or truncated by a crash, parses as
   * null — so a concurrent run could unlink it and take a slot its owner
   * believed it held. "I cannot tell who owns this" is not "nobody owns this".
   */
  it("keeps a slot whose claim cannot be read, rather than assuming it is free", () => {
    expect(isReclaimable(null, () => false)).toBe(false);
  });
});

describe("claiming a slot", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nextly-slots-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /*
   * The checkout paths must EXIST. A claim naming a directory that is gone is
   * reclaimable by design, so fake paths make every claim instantly stale and
   * the test asks nothing of the allocator — which is how the first version of
   * these cases passed zero of three.
   */
  const claim = name => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    return claimSlot(dir, { path, branch: name });
  };

  it("hands out the lowest free slot", () => {
    expect(claim("a")).toBe(0);
    expect(claim("b")).toBe(1);
  });

  /*
   * 🔴 The first version read the worktree list, picked the lowest free number,
   * and only then wrote the settings file — three steps with nothing holding
   * between them. Two agents running `worktree new` at once both read the same
   * list and both chose the same slot, giving two checkouts identical ports and
   * an identical database.
   *
   * The claim is now the CREATE: `openSync(file, "wx")` fails with EEXIST when
   * the file exists, and the filesystem decides that. Claiming twice in a row
   * without anything releasing in between must never return the same number,
   * which is the property a racing pair would violate.
   */
  it("never issues the same slot twice", () => {
    const issued = new Set();
    for (let i = 0; i < 12; i += 1) {
      const slot = claim(`w${i}`);
      expect(issued.has(slot), `slot ${slot} issued twice`).toBe(false);
      issued.add(slot);
    }
    expect(issued.size).toBe(12);
  });

  it("records what holds the slot, so a later run can tell whether it is stale", () => {
    claim("feature");
    const [recorded] = readClaims(dir);
    expect(recorded.path).toBe(join(dir, "feature"));
    expect(recorded.branch).toBe("feature");
  });

  it("reuses a slot whose checkout has vanished", () => {
    claim("stays");
    claimSlot(dir, { path: "/definitely/gone", branch: "went" });
    // Slot 1 names a checkout that does not exist, so the next claim takes it
    // back rather than climbing to 2 and leaking the number.
    expect(claim("next")).toBe(1);
  });

  it("refuses rather than looping forever when every slot is held", () => {
    expect(() => {
      for (let i = 0; i < 5; i += 1) {
        const path = join(dir, `held${i}`);
        mkdirSync(path, { recursive: true });
        claimSlot(dir, { path, branch: `b${i}` }, { maxSlots: 3 });
      }
    }).toThrow(/every slot below 3 is claimed/);
  });

  /*
   * 🔴 The claim used to be created EMPTY by `openSync(file, "wx")` and filled
   * afterwards, so between those calls the file existed and parsed as nothing.
   * A concurrent run reading it there saw an unowned slot and took it. The
   * claim is written to a scratch file and LINKED into place now, so the name
   * only ever appears already complete — this asserts the shape that made the
   * race possible cannot occur.
   */
  it("never leaves a claim file that parses as nothing", () => {
    claim("a");
    for (const name of readdirSync(dir).filter(entry => entry.endsWith(".json"))) {
      const body = readFileSync(join(dir, name), "utf8");
      expect(body.length, `${name} is empty`).toBeGreaterThan(0);
      expect(() => JSON.parse(body), `${name} is not valid JSON`).not.toThrow();
    }
  });

  it("leaves no scratch files behind", () => {
    claim("a");
    claim("b");
    expect(readdirSync(dir).filter(name => name.includes(".tmp"))).toEqual([]);
  });

  it("does not take over a slot whose claim it cannot read", () => {
    writeFileSync(join(dir, "0.json"), "{ not json");
    // Unreadable is treated as owned, so allocation moves past it.
    expect(claimSlot(dir, { path: "/a", branch: "a" })).toBe(1);
  });
});

describe("deciding whether teardown finished, given what was provisioned", () => {
  const results = [
    { container: "pg17", state: "dropped" },
    { container: "mysql", state: "skipped" },
  ];

  /*
   * A container that never received this slot's database has nothing to drop,
   * so skipping it leaves nothing behind. Without this, every removal taken
   * while the containers were down reserved its slot forever, and clearing it
   * meant starting every container to drop databases that were never created.
   */
  it("does not hold a slot for a container that never held its database", () => {
    expect(teardownIncomplete(results, ["pg17"])).toBe(false);
  });

  it("holds the slot when a container that DID hold it was skipped", () => {
    expect(teardownIncomplete(results, ["pg17", "mysql"])).toBe(true);
  });

  /*
   * A claim predating this record cannot say what it provisioned, and unknown
   * is not empty — the conservative answer is to hold the slot.
   */
  it("holds the slot when nothing is recorded, because unknown is not empty", () => {
    expect(teardownIncomplete(results, null)).toBe(true);
  });

  it("holds the slot on a failure whatever was provisioned", () => {
    expect(teardownIncomplete([{ container: "pg17", state: "failed" }], ["pg17"])).toBe(true);
    expect(teardownIncomplete([{ container: "pg17", state: "failed" }], [])).toBe(true);
  });
});

describe("deciding whether teardown finished", () => {
  /*
   * A failure and a skip mean the same thing about the world — the database
   * still exists — even though they print differently. Treating a skip as done
   * is what let a later worktree inherit a populated database.
   */
  it.each([
    [[{ state: "dropped" }, { state: "dropped" }], false],
    [[{ state: "dropped" }, { state: "failed" }], true],
    [[{ state: "dropped" }, { state: "skipped" }], true],
  ])("%j -> incomplete=%s", (results, expected) => {
    expect(teardownIncomplete(results)).toBe(expected);
  });
});

describe("writing the slot into a checkout's local settings", () => {
  it("keeps settings the file already carried", () => {
    expect(
      settingsWithEnv({ permissions: { allow: ["Bash(ls:*)"] }, env: { EDITOR: "vim" } }, { PORT: "3200" })
    ).toEqual({ permissions: { allow: ["Bash(ls:*)"] }, env: { EDITOR: "vim", PORT: "3200" } });
  });

  it("creates the env block when the file had none", () => {
    expect(settingsWithEnv(null, { PORT: "3200" })).toEqual({ env: { PORT: "3200" } });
  });
});

describe("reading the slot off a --slot argument", () => {
  /*
   * 🔴 `Number(flag("slot") ?? 0)` accepted anything. `worktree env --slot abc`
   * printed `PORT=NaN` and `NEXTLY_TEST_DB=nextly_test_wNaN` and exited 0, and
   * sourcing that leaves the servers on their slot-0 defaults while the
   * integration lanes look for a database that cannot exist and self-skip —
   * which reads as a pass. Both halves of the isolation gone, silently.
   */
  it("reads a slot in range", () => {
    expect(parseSlot("0")).toBe(0);
    expect(parseSlot("7")).toBe(7);
    expect(parseSlot(String(MAX_SLOTS - 1))).toBe(MAX_SLOTS - 1);
  });

  it.each(["abc", "-1", "1.5", "1e3", "0x2", "", " 3", "+1"])(
    "refuses what is not a slot: %j",
    value => {
      expect(parseSlot(value)).toBe(null);
    }
  );

  it("refuses a slot past the last one that can be claimed", () => {
    expect(parseSlot(String(MAX_SLOTS))).toBe(null);
  });

  it("refuses a --slot given no value at all", () => {
    // `flag()` returns undefined for `worktree env --slot` with nothing after
    // it, which the old `?? 0` quietly turned into the primary checkout.
    expect(parseSlot(undefined)).toBe(null);
  });
});

describe("recording what a slot was provisioned into", () => {
  const containers = TEST_DATABASES.map(entry => entry.container);

  /*
   * 🔴 The record used to be written from the OUTCOME, after every container
   * had been visited. An interrupted `provision` therefore left a record short
   * by whatever it had just done, and a removal taken later while that
   * container happened to be stopped read the skip as "nothing was ever
   * created here", released the slot, and handed the next worktree a populated
   * database.
   *
   * The invariant that makes an interruption safe is an ORDERING one: nothing
   * is touched before it is recorded. Then a kill at any point leaves a record
   * that is a superset of what exists, and every drop is `IF EXISTS`.
   */
  it("records a container before running anything against it", () => {
    const recorded = [];
    const atStatement = [];
    provisionDatabases(3, {
      isRunning: () => true,
      willProvision: container => recorded.push(container),
      run: (_cmd, args) => {
        atStatement.push({ container: args[1], recorded: [...recorded] });
        return "";
      },
    });

    expect(atStatement.length).toBeGreaterThan(0);
    for (const { container, recorded: soFar } of atStatement) {
      expect(soFar).toContain(container);
    }
    expect(recorded).toEqual(containers);
  });

  it("leaves a stopped container out of the record", () => {
    const recorded = [];
    const results = provisionDatabases(3, {
      isRunning: container => container !== "nextly-mysql-test",
      willProvision: container => recorded.push(container),
      run: () => "",
    });

    expect(recorded).not.toContain("nextly-mysql-test");
    expect(results.find(r => r.container === "nextly-mysql-test").state).toBe("skipped");
  });

  it("holds the slot when a container it reached is stopped at removal", () => {
    const recorded = [];
    provisionDatabases(3, {
      isRunning: () => true,
      willProvision: container => recorded.push(container),
      run: (_cmd, args) => {
        if (args[1] === "nextly-mysql-test") throw new Error("interrupted");
        return "";
      },
    });

    // The removal that used to release the slot.
    const dropped = [
      { container: "nextly-postgres17-test", state: "dropped" },
      { container: "nextly-postgres15-test", state: "dropped" },
      { container: "nextly-mysql-test", state: "skipped", detail: "container not running" },
    ];
    expect(teardownIncomplete(dropped, recorded)).toBe(true);

    // The control: the record the OLD code would have written, holding only
    // what completed, releases it.
    expect(teardownIncomplete(dropped, ["nextly-postgres17-test", "nextly-postgres15-test"]))
      .toBe(false);
  });
});

describe("the provisioning wiring, through the function both commands call", () => {
  /*
   * 🔴 The tests above supply their own `willProvision` and then hand the
   * array they built to `teardownIncomplete`, so the CLAIM FILE is never
   * observed. Either command could stop recording and every one of them would
   * still pass. This exercises the wiring itself and reads the file off disk.
   */
  it("persists a container to the claim BEFORE it runs a statement against it", () => {
    const dir = mkdtempSync(join(tmpdir(), "nextly-slots-"));
    try {
      writeFileSync(join(dir, "3.json"), JSON.stringify({ slot: 3, path: "/gone" }));
      const onDiskAtStatement = [];

      provisionAndRecord(dir, 3, {
        isRunning: () => true,
        run: (_cmd, args) => {
          const claim = JSON.parse(readFileSync(join(dir, "3.json"), "utf8"));
          onDiskAtStatement.push({ container: args[1], provisioned: claim.provisioned ?? [] });
          return "";
        },
      });

      expect(onDiskAtStatement.length).toBeGreaterThan(0);
      for (const { container, provisioned } of onDiskAtStatement) {
        expect(provisioned).toContain(container);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves the claim naming every container it reached", () => {
    const dir = mkdtempSync(join(tmpdir(), "nextly-slots-"));
    try {
      writeFileSync(join(dir, "5.json"), JSON.stringify({ slot: 5, path: "/gone" }));
      provisionAndRecord(dir, 5, {
        isRunning: container => container !== "nextly-mysql-test",
        run: () => "",
      });

      const claim = JSON.parse(readFileSync(join(dir, "5.json"), "utf8"));
      expect(claim.provisioned).toEqual([
        "nextly-postgres17-test",
        "nextly-postgres15-test",
      ]);
      // A stopped container holds no database, so recording it would reserve
      // the slot for a drop that has nothing to do.
      expect(claim.provisioned).not.toContain("nextly-mysql-test");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sweep releasing the slots a removal left reserved", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "worktree-sweep-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const claim = (slot, extra) =>
    writeFileSync(join(dir, `${slot}.json`), JSON.stringify({ slot, path: `/gone/${slot}`, branch: `b${slot}`, ...extra }));

  /*
   * The databases are stood in for, so no container is asked: a real drop
   * against slot numbers a developer's own checkouts may hold is exactly what
   * a test must not do.
   */
  it("drops each reserved slot's databases, and releases only those with nothing left", () => {
    claim(5, { pendingCleanup: true, provisioned: [] });
    claim(6, { pendingCleanup: true, provisioned: ["nextly-postgres17-test"] });
    claim(7, { pendingCleanup: true, provisioned: [] });
    claim(8, {});
    const asked = [];
    const drop = slot => {
      asked.push(slot);
      return TEST_DATABASES.map(({ container }) => ({
        container,
        state: slot === 7 && container === "nextly-mysql-test" ? "failed" : "skipped",
      }));
    };

    expect(releaseReservedSlots(dir, { drop })).toBe(2);
    // 5 never received a database, so skipping every container leaves nothing;
    // 6 did on a container that was skipped, and 7's drop failed. 8 is live.
    expect(asked).toEqual([5, 6, 7]);
    expect(readdirSync(dir).sort()).toEqual(["6.json", "7.json", "8.json"]);
  });

  it("drops nothing when no slot is reserved", () => {
    claim(8, {});
    const asked = [];
    const drop = slot => {
      asked.push(slot);
      return [];
    };
    expect(releaseReservedSlots(dir, { drop })).toBe(0);
    expect(asked).toEqual([]);
  });
});
