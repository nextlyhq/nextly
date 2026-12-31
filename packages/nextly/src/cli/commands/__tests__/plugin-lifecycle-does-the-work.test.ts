/**
 * `plugins install` and `plugins uninstall` have to DO the database work they
 * report.
 *
 * All three callbacks that perform it were optional, and the one runner that
 * calls these commands passed none. So an install recorded the plugin as
 * installed and printed success while applying no migrations and running no
 * `onInstall`, and a confirmed uninstall logged every module as reverted and
 * recorded the plugin uninstalled while its tables and their data stayed in
 * the database.
 *
 * They are required now, which is the half a test cannot express: the type
 * refuses a caller that omits them. These cover the other half — that the
 * commands actually call them, in the right order.
 */
import { describe, expect, it, vi, beforeAll } from "vitest";

import { ownerRowsToRecord } from "../../../domains/schema/ownership/kept-elements";
import type { PluginLifecycleRecord } from "../../../domains/schema/ownership/plugin-lifecycle-state";
import {
  previewPluginInstall,
  previewPluginInstallAll,
  previewPluginUninstall,
  runPluginInstallAllCommand,
  runPluginInstallCommand,
  runPluginUninstallCommand,
  type LifecyclePlugin,
  type PluginLifecycleDeps,
} from "../plugin-lifecycle";
import { loadDialectTables } from "../../../database/dialect-tables";
import { resolveDataLossConsent } from "../../../domains/schema/migrate/data-loss-consent";

// The postgresql tables this file reads; the unit setup loads only
// the run's own dialect, as an app's adapter would.
beforeAll(async () => {
  await Promise.all(["postgresql"].map(d => loadDialectTables(d)));
});

/** The data-loss consent given without targets, as `--accept-data-loss` alone gives it. */
const EVERY_DELETION = resolveDataLossConsent({ flag: true, env: {} });

const plugin: LifecyclePlugin = {
  name: "@acme/fx",
  version: "1.0.0",
  enabled: true,
  dependsOn: [],
  requires: [],
  optionallyRequires: [],
  declaredModules: ["0001_init", "0002_more"],
  modules: [
    { name: "0001_init", reversible: true },
    { name: "0002_more", reversible: true },
  ],
  unshippedModules: [],
};

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  debug: vi.fn(),
};

/**
 * A database whose tables exist until a DOWN runs, and are gone after it:
 * what an uninstall checks before it records the plugin uninstalled.
 */
function droppedByDowns(
  runDown: PluginLifecycleDeps["runDown"] = async () => 1
): Pick<PluginLifecycleDeps, "liveTables" | "runDown"> {
  let dropped = false;
  return {
    liveTables: async tables => new Set(dropped ? [] : tables),
    runDown: async (plugin, down) => {
      dropped = true;
      return runDown(plugin, down);
    },
  };
}

function deps(over: Partial<PluginLifecycleDeps> = {}): PluginLifecycleDeps {
  const given = depsWithout(over);
  return {
    // Each live table as its own, unchanged one: a test that changes a
    // table's identity says so; one that drops or renames a table does it
    // through `liveTables`, which this reads.
    tableIdentities: async tables =>
      new Map(
        [...(await given.liveTables(tables))].map(table => [table, table])
      ),
    // The same schema before and after any hook: a test whose hook changes
    // it says so.
    schemaVersion: async () => 1,
    ...given,
  };
}

function depsWithout(
  over: Partial<PluginLifecycleDeps>
): Omit<PluginLifecycleDeps, "tableIdentities" | "schemaVersion"> &
  Partial<Pick<PluginLifecycleDeps, "tableIdentities" | "schemaVersion">> {
  return {
    adapter: {} as never,
    // The owner registry reads through this. `read()` awaits the builder
    // itself when it filters nothing, so the builder has to BE the empty row
    // list as well as carry `.where`. An empty result is a plugin with
    // nothing recorded yet, which is what a first install looks like.
    db: {
      select: () => ({
        from: () => Object.assign([], { where: () => [] }),
      }),
    } as never,
    dialect: "sqlite",
    plugins: [plugin],
    logger: logger as never,
    applyMigrations: vi.fn(async () => {}),
    // One prepared DOWN per module, carrying its name, in the order asked.
    prepareDowns: vi.fn(async (_plugin, moduleNames: readonly string[]) =>
      moduleNames.map(moduleName => ({
        moduleName,
        filename: `plugin:@acme/fx/${moduleName}`,
        // The first module created the plugin's table, so its DOWN drops it.
        statements: [
          moduleName === "0001_init"
            ? "DROP TABLE IF EXISTS fx__notes"
            : `DROP TABLE IF EXISTS fx__${moduleName}`,
        ],
        transaction: true,
        deletions: [
          {
            kind: "table" as const,
            table:
              moduleName === "0001_init" ? "fx__notes" : `fx__${moduleName}`,
          },
        ],
      }))
    ),
    runDown: vi.fn(async () => 2),
    underMigrateLock: async <T>(work: () => Promise<T>) => work(),
    runLifecycleHook: vi.fn(async () => {}),
    readAppliedModules: vi.fn(async () => new Set<string>()),
    // Every recorded table still exists, as after an ordinary install.
    liveTables: vi.fn(async (tables: readonly string[]) => new Set(tables)),
    // Nothing other owners built on the schema, unless a test says so.
    schemaDependents: vi.fn(async () => []),
    forgetPlugin: vi.fn(async () => undefined),
    // Nothing the plugin added to another owner's table is left, unless a
    // test says so.
    liveElements: vi.fn(async () => new Map()),
    // The dependency recorded installed, and `@acme/fx` not yet: an install
    // of it is a first install, which runs `onInstall` and records the event.
    // A test of a repeat install records `@acme/fx` itself.
    readLifecycle: vi.fn(
      async () => new Map([["@acme/core", { state: "installed" as const }]])
    ),
    recordLifecycle: vi.fn(async () => {}),
    // No pending module deletes data, unless a test says so.
    installDeletions: vi.fn(async () => []),
    ...over,
  };
}

describe("plugins install over a pending module that deletes data", () => {
  // The modules an install applies are judged as `nextly migrate` judges
  // them, one run, before anything changes.
  const pruning = () =>
    vi.fn(async () => [
      {
        label: "plugin:@acme/fx/0002_prune",
        text: "DELETE FROM fx__notes",
        deletions: [{ kind: "rows" as const, table: "fx__notes" }],
      },
    ]);
  const watchedInstall = (over: Partial<PluginLifecycleDeps> = {}) => {
    const reached: string[] = [];
    const d = deps({
      installDeletions: pruning(),
      interactive: false,
      underMigrateLock: async <T>(work: () => Promise<T>) => {
        reached.push("lock");
        return work();
      },
      ...over,
    });
    return { reached, d };
  };

  it("is refused without consent before the lock, naming the module and its deletion, and applies nothing", async () => {
    const { reached, d } = watchedInstall();
    await expect(runPluginInstallCommand("@acme/fx", d)).rejects.toMatchObject({
      publicMessage: expect.stringMatching(
        /plugin:@acme\/fx\/0002_prune[\s\S]*fx__notes/
      ),
    });
    expect(reached).toEqual([]);
    expect(d.applyMigrations).not.toHaveBeenCalled();
  });

  it("applies with consent covering the deletion, judged again under the lock", async () => {
    const { reached, d } = watchedInstall();
    await runPluginInstallCommand("@acme/fx", d, {
      consent: resolveDataLossConsent({ flag: "fx__notes", env: {} }),
    });
    expect(reached).toEqual(["lock"]);
    expect(d.applyMigrations).toHaveBeenCalledWith(plugin);
    expect(d.installDeletions).toHaveBeenCalledTimes(2);
  });

  it("stops with nothing changed when the person at the terminal declines", async () => {
    const askToDelete = vi.fn(async () => false);
    const { reached, d } = watchedInstall({ interactive: true, askToDelete });
    await expect(runPluginInstallCommand("@acme/fx", d)).rejects.toMatchObject({
      code: "DATA_LOSS_DECLINED",
    });
    expect(askToDelete).toHaveBeenCalledTimes(1);
    expect(reached).toEqual([]);
  });
});

describe("an install of every plugin over pending modules that delete data", () => {
  const second: LifecyclePlugin = { ...plugin, name: "@acme/gx" };
  /** Each plugin's pending module, removing rows of its own table. */
  const pruningEach = () =>
    vi.fn(async (asked: LifecyclePlugin) => {
      const prefix = asked.name === second.name ? "gx" : "fx";
      return [
        {
          label: `plugin:${asked.name}/0002_prune`,
          text: `DELETE FROM ${prefix}__notes`,
          deletions: [{ kind: "rows" as const, table: `${prefix}__notes` }],
        },
      ];
    });
  const everyInstall = (over: Partial<PluginLifecycleDeps> = {}) =>
    deps({
      plugins: [plugin, second],
      installDeletions: pruningEach(),
      interactive: false,
      // Both recorded installed, so neither waits on a dependency.
      readLifecycle: vi.fn(
        async () =>
          new Map([
            ["@acme/core", { state: "installed" as const }],
            [plugin.name, { state: "installed" as const }],
            [second.name, { state: "installed" as const }],
          ])
      ),
      ...over,
    });

  it("refuses before installing any, naming every plugin's module and deletion and the one consent", async () => {
    const d = everyInstall();
    await expect(
      // Consent for the first plugin's deletion alone: the first is not
      // installed while the second's is left out.
      runPluginInstallAllCommand(d, {
        consent: resolveDataLossConsent({ flag: "fx__notes", env: {} }),
      })
    ).rejects.toMatchObject({
      publicMessage: expect.stringMatching(
        /plugin:@acme\/gx\/0002_prune[\s\S]*gx__notes[\s\S]*--accept-data-loss=fx__notes,gx__notes/
      ),
    });
    expect(d.applyMigrations).not.toHaveBeenCalled();

    const none = everyInstall();
    await expect(runPluginInstallAllCommand(none)).rejects.toMatchObject({
      publicMessage: expect.stringMatching(
        /plugin:@acme\/fx\/0002_prune[\s\S]*plugin:@acme\/gx\/0002_prune[\s\S]*--accept-data-loss=fx__notes,gx__notes/
      ),
    });
    expect(none.applyMigrations).not.toHaveBeenCalled();
  });

  it("asks the person at the terminal once for every plugin, and installs each with what was agreed", async () => {
    const askToDelete = vi.fn(async () => true);
    const d = everyInstall({ interactive: true, askToDelete });
    await runPluginInstallAllCommand(d);
    expect(askToDelete).toHaveBeenCalledTimes(1);
    expect(d.applyMigrations).toHaveBeenCalledTimes(2);
  });

  it("refuses a deletion that appears after the question, under the plugin's lock, rather than asking again", async () => {
    const askToDelete = vi.fn(async () => true);
    const installDeletions = pruningEach();
    const d = everyInstall({
      interactive: true,
      askToDelete,
      installDeletions,
    });
    // Once the first plugin is installed, the second's module reads as
    // deleting from another table too.
    (d.applyMigrations as ReturnType<typeof vi.fn>).mockImplementationOnce(
      async () => {
        installDeletions.mockImplementation(async asked => [
          {
            label: `plugin:${asked.name}/0002_prune`,
            text: "DELETE FROM gx__notes",
            deletions: [
              { kind: "rows" as const, table: "gx__notes" },
              { kind: "rows" as const, table: "gx__replies" },
            ],
          },
        ]);
      }
    );
    await expect(runPluginInstallAllCommand(d)).rejects.toMatchObject({
      publicMessage: expect.stringMatching(/gx__replies/),
    });
    expect(askToDelete).toHaveBeenCalledTimes(1);
    expect(d.applyMigrations).toHaveBeenCalledTimes(1);
  });

  it("refuses before installing any, and asks nobody, when a later plugin cannot be installed", async () => {
    // The second plugin requires one that is configured after it and not
    // installed, so its own install would refuse it.
    const required: LifecyclePlugin = {
      ...plugin,
      name: "@acme/hx",
      declaredModules: ["0001_hx"],
    };
    const askToDelete = vi.fn(async () => true);
    const d = everyInstall({
      plugins: [plugin, { ...second, requires: [required.name] }, required],
      interactive: true,
      askToDelete,
      readLifecycle: vi.fn(
        async () => new Map([[plugin.name, { state: "installed" as const }]])
      ),
    });
    await expect(runPluginInstallAllCommand(d)).rejects.toMatchObject({
      publicMessage: expect.stringContaining(required.name),
    });
    expect(askToDelete).not.toHaveBeenCalled();
    expect(d.applyMigrations).not.toHaveBeenCalled();
  });

  it("reads a plugin as installable once the plugins before it in the run are installed", async () => {
    // The control for the refusal above: the required plugin comes first.
    const required: LifecyclePlugin = {
      ...plugin,
      name: "@acme/hx",
      declaredModules: ["0001_hx"],
    };
    const applied = new Set<string>();
    const lifecycle = new Map([[plugin.name, { state: "installed" as const }]]);
    const d = everyInstall({
      plugins: [required, { ...second, requires: [required.name] }],
      installDeletions: vi.fn(async () => []),
      readAppliedModules: vi.fn(async () => applied),
      readLifecycle: vi.fn(async () => lifecycle),
      // Each install leaves its module applied and itself recorded.
      applyMigrations: vi.fn(async (installed: LifecyclePlugin) => {
        for (const module of installed.declaredModules) {
          applied.add(`plugin:${installed.name}/${module}`);
        }
        lifecycle.set(installed.name, { state: "installed" as const });
      }),
    });
    await runPluginInstallAllCommand(d);
    expect(d.applyMigrations).toHaveBeenCalledTimes(2);
  });

  it("refuses before installing any when a later plugin's modules cannot be read", async () => {
    const unreadable = new Error("the modules could not be read");
    const installDeletions = vi.fn(async (asked: LifecyclePlugin) => {
      if (asked.name === second.name) throw unreadable;
      return [];
    });
    const d = everyInstall({ installDeletions });
    await expect(runPluginInstallAllCommand(d)).rejects.toBe(unreadable);
    expect(d.applyMigrations).not.toHaveBeenCalled();
  });

  it("plans no change in a dry run a later plugin's refusal ends, as the real run makes none", async () => {
    const required: LifecyclePlugin = {
      ...plugin,
      name: "@acme/hx",
      declaredModules: ["0001_hx"],
    };
    const disabled: LifecyclePlugin = {
      ...plugin,
      name: "@acme/off",
      enabled: false,
    };
    const d = everyInstall({
      plugins: [
        disabled,
        plugin,
        { ...second, requires: [required.name] },
        required,
      ],
      readLifecycle: vi.fn(
        async () => new Map([[plugin.name, { state: "installed" as const }]])
      ),
    });
    const plan = await previewPluginInstallAll(d);
    expect(plan.refusals).toEqual([expect.stringContaining(required.name)]);
    // The first plugin's module and its deletion are not listed as planned.
    expect(plan.changes).toEqual([]);
    expect(plan.notes).toEqual([]);

    // The control: with the refused plugin away, the first plugin's module is planned.
    const planned = await previewPluginInstallAll(
      everyInstall({ plugins: [disabled, plugin] })
    );
    expect(planned.refusals ?? []).toEqual([]);
    expect(planned.notes).toContainEqual(
      expect.stringContaining("@acme/off is switched off")
    );
    expect(planned.changes).toContainEqual({
      action: "run",
      target: "plugin module plugin:@acme/fx/0002_prune",
    });
  });

  it("names in a dry run the one consent that covers every plugin's deletions", async () => {
    const plan = await previewPluginInstallAll(everyInstall());
    expect(
      (plan.notes ?? []).filter(note => note.includes("--accept-data-loss"))
    ).toEqual([
      expect.stringContaining("--accept-data-loss=fx__notes,gx__notes"),
    ]);
  });
});

describe("plugins install", () => {
  it("applies the plugin's migrations", async () => {
    const applyMigrations = vi.fn(async () => {});
    await runPluginInstallCommand("@acme/fx", deps({ applyMigrations }));

    expect(applyMigrations).toHaveBeenCalledWith(plugin);
  });

  it("applies them BEFORE onInstall", async () => {
    // `onInstall` is documented as running against the plugin's own tables, so
    // a hook that seeds a row cannot do it into a table no migration made.
    const order: string[] = [];
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        applyMigrations: vi.fn(async () => {
          order.push("migrations");
        }),
        runLifecycleHook: vi.fn(async () => {
          order.push("onInstall");
        }),
      })
    );

    expect(order).toEqual(["migrations", "onInstall"]);
  });

  it("runs onInstall, rather than reporting an install that ran no hook", async () => {
    const runLifecycleHook = vi.fn(async () => {});
    await runPluginInstallCommand("@acme/fx", deps({ runLifecycleHook }));

    expect(runLifecycleHook).toHaveBeenCalledWith(plugin, "onInstall", {
      keepData: false,
    });
  });
});

describe("plugins install holds the migrate lock throughout", () => {
  it("applies the modules and runs onInstall inside one lock", async () => {
    // Released between them, an uninstall could roll the new modules back
    // and mark the plugin uninstalled, and the install would then mark it
    // active again over tables that were gone.
    const order: string[] = [];
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        underMigrateLock: async <T>(work: () => Promise<T>) => {
          order.push("lock");
          const result = await work();
          order.push("unlock");
          return result;
        },
        applyMigrations: vi.fn(async () => {
          order.push("apply");
        }),
        runLifecycleHook: vi.fn(async () => {
          order.push("hook");
        }),
      })
    );
    expect(order).toEqual(["lock", "apply", "hook", "unlock"]);
  });
});

describe("what uninstall tells the operator to do next", () => {
  const row = {
    tableName: "fx__notes",
    elementKind: "table",
    elementName: "",
    ownerKind: "plugin",
    ownerId: "@acme/fx",
    migratedBy: "plugin:@acme/fx",
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
  const ownsTable = {
    select: () => ({
      from: () => Object.assign([row], { where: () => [row] }),
    }),
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
    insert: () => ({ values: () => Promise.resolve() }),
  };

  async function lastInfo(
    opts: { keepData: boolean },
    over: Partial<PluginLifecycleDeps>
  ): Promise<string> {
    const info = vi.fn();
    await runPluginUninstallCommand(
      "@acme/fx",
      { ...opts, yes: false, consent: EVERY_DELETION },
      deps({
        logger: { ...logger, info } as never,
        ...droppedByDowns(),
        ...over,
      })
    );
    return String(info.mock.calls.at(-1)?.[0]);
  }

  // Every uninstall is recorded, so the boot refuses the plugin while it is
  // configured: after a full uninstall, after --keep-data, and for a plugin
  // that owns no schema, which has no owner rows to carry any state.
  it.each([
    ["a full uninstall", { keepData: false }, { db: ownsTable as never }],
    ["--keep-data", { keepData: true }, { db: ownsTable as never }],
    ["a plugin that owns no schema", { keepData: false }, {}],
  ])(
    "says boot refuses until the plugin leaves the config, after %s",
    async (_case, opts, over) => {
      expect(await lastInfo(opts, over)).toMatch(
        /from your config to finish\. Until you do, boot will refuse to start/
      );
    }
  );
});

describe("plugins uninstall over a DOWN that leaves a table", () => {
  it("refuses to record the plugin uninstalled while the table exists", async () => {
    const row = {
      tableName: "fx__notes",
      elementKind: "table",
      elementName: "",
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "active",
    };
    const updates: unknown[] = [];
    const db = {
      select: () => ({
        from: () => Object.assign([row], { where: () => [row] }),
      }),
      update: () => ({
        set: (values: unknown) => {
          updates.push(values);
          return { where: () => Promise.resolve() };
        },
      }),
      insert: () => ({ values: () => Promise.resolve() }),
    };
    // Every DOWN runs without error, and the table is still there after.
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        deps({ db: db as never })
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "tables-left-by-down", tables: ["fx__notes"] },
    });
    expect(updates).toEqual([]);
  });
});

describe("plugins uninstall over a DOWN that leaves what it added to another owner's table", () => {
  const base = {
    ownerKind: "plugin",
    ownerId: "@acme/fx",
    migratedBy: "plugin:@acme/fx",
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
  // Its table, and an index it added to the app's table.
  const rows = [
    { ...base, tableName: "fx__notes", elementKind: "table", elementName: "" },
    {
      ...base,
      tableName: "app_notes",
      elementKind: "index",
      elementName: "fx_idx",
    },
  ];
  const db = {
    select: () => ({
      from: () => Object.assign([...rows], { where: () => [...rows] }),
    }),
    insert: () => ({ values: () => Promise.resolve() }),
  };
  const uninstallWith = (over: Partial<PluginLifecycleDeps>) =>
    runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({ db: db as never, ...droppedByDowns(), ...over })
    );

  it("keeps its records, and is not recorded uninstalled, while the element is still there", async () => {
    const forgetPlugin = vi.fn(async () => undefined);
    const states: string[] = [];
    await expect(
      uninstallWith({
        forgetPlugin,
        // Read under another case than the record's, as a database that
        // folds names returns it: still the same index.
        liveElements: vi.fn(
          async () =>
            new Map([
              ["APP_NOTES", [{ kind: "index" as const, name: "FX_IDX" }]],
            ])
        ),
        recordLifecycle: vi.fn(async (_plugin, record) => {
          states.push(record.state);
        }),
      })
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: {
        reason: "elements-left-by-down",
        elements: [{ table: "app_notes", kind: "index", name: "fx_idx" }],
      },
    });
    expect(forgetPlugin).not.toHaveBeenCalled();
    expect(states).toEqual(["uninstalling"]);
  });

  it("CONTROL: forgets it once the element is gone, or is one of another kind", async () => {
    const forgetPlugin = vi.fn(async () => undefined);
    const liveElements = vi.fn(
      async () =>
        // A column of the same name is not the index.
        new Map([["app_notes", [{ kind: "column" as const, name: "fx_idx" }]]])
    );
    await uninstallWith({ forgetPlugin, liveElements });
    expect(liveElements).toHaveBeenCalledWith(["app_notes"]);
    expect(forgetPlugin).toHaveBeenCalled();
  });
});

describe("plugins uninstall asks again what depends on it once the hook's boot is done", () => {
  const dependent = {
    kind: "relationship field",
    name: "note",
    table: 'collection "posts"',
    owner: "its schema",
  };
  /** A hook path that boots, then hands over to the hook. */
  const booting = (order: string[]) =>
    vi.fn(
      async (
        _plugin: LifecyclePlugin,
        _hook: "onInstall" | "onUninstall",
        _opts: { keepData: boolean },
        beforeHook?: () => Promise<void>
      ) => {
        order.push("boot");
        await beforeHook?.();
        order.push("onUninstall");
      }
    );

  it("refuses before the hook and any DOWN when the boot brought a dependent in, recording nothing", async () => {
    const order: string[] = [];
    // Nothing depends on it at either decision; the boot syncs a field in.
    let reads = 0;
    const schemaDependents = vi.fn(async () =>
      ++reads > 2 ? [dependent] : []
    );
    const runDown = vi.fn(async () => 1);
    const states: string[] = [];
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        deps({
          schemaDependents,
          runDown,
          runLifecycleHook: booting(order),
          recordLifecycle: vi.fn(async (_plugin, record) => {
            states.push(record.state);
          }),
        })
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_WOULD_DROP_OTHERS",
      publicMessage: expect.stringContaining('"note"'),
    });
    expect(order).toEqual(["boot"]);
    expect(runDown).not.toHaveBeenCalled();
    // Found installed, and nothing has changed: nothing is recorded, so the
    // operator may keep the data instead.
    expect(states).toEqual([]);
  });

  it("records nothing when it found no record and the boot brought a dependent in", async () => {
    // Its modules applied by a plain migrate, so no install was recorded.
    let reads = 0;
    const states: string[] = [];
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        deps({
          readLifecycle: vi.fn(async () => new Map()),
          schemaDependents: vi.fn(async () => (++reads > 2 ? [dependent] : [])),
          runLifecycleHook: booting([]),
          recordLifecycle: vi.fn(async (_plugin, record) => {
            states.push(record.state);
          }),
        })
      )
    ).rejects.toMatchObject({ code: "PLUGIN_UNINSTALL_WOULD_DROP_OTHERS" });
    // No `uninstalling` left behind, which would refuse --keep-data as an
    // unfinished uninstall resumed the other way.
    expect(states).toEqual([]);
  });

  it("CONTROL: runs on when the boot brought nothing in, and asks nothing when keeping the data", async () => {
    const order: string[] = [];
    const schemaDependents = vi.fn(async () => []);
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({ schemaDependents, runLifecycleHook: booting(order) })
    );
    expect(order).toEqual(["boot", "onUninstall"]);
    expect(schemaDependents).toHaveBeenCalledTimes(3);

    schemaDependents.mockClear();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: true, yes: false },
      deps({ schemaDependents, runLifecycleHook: booting([]) })
    );
    expect(schemaDependents).not.toHaveBeenCalled();
  });
});

describe("plugins uninstall decides again over what the hook's boot left", () => {
  const base = {
    ownerKind: "plugin",
    ownerId: "@acme/fx",
    migratedBy: "plugin:@acme/fx",
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
  const tableRow = (tableName: string) => ({
    ...base,
    tableName,
    elementKind: "table",
    elementName: "",
  });

  /**
   * A database recording fx__notes as the plugin's, whose hook path boots,
   * creating `created` and recording it the plugin's, then runs the hook.
   */
  function bootCreating(created: string) {
    const rows = [tableRow("fx__notes")];
    const db = {
      select: () => ({
        from: () => Object.assign([...rows], { where: () => [...rows] }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
    };
    const order: string[] = [];
    const runLifecycleHook = vi.fn(
      async (
        _plugin: LifecyclePlugin,
        _hook: "onInstall" | "onUninstall",
        _opts: { keepData: boolean },
        beforeHook?: () => Promise<void>
      ) => {
        order.push("boot");
        rows.push(tableRow(created));
        await beforeHook?.();
        order.push("onUninstall");
      }
    );
    const dropped = droppedByDowns(async (_plugin, down) => {
      order.push(`down:${down.moduleName}`);
      return 1;
    });
    const liveTables = vi.fn(dropped.liveTables);
    return {
      order,
      liveTables,
      deps: (over: Partial<PluginLifecycleDeps> = {}) =>
        deps({
          db: db as never,
          runLifecycleHook,
          runDown: dropped.runDown,
          liveTables,
          ...over,
        }),
    };
  }

  it("refuses before the hook and any DOWN when the boot created a table no DOWN drops, recording nothing", async () => {
    const boot = bootCreating("fx__extra");
    const forgetPlugin = vi.fn(async () => undefined);
    const states: string[] = [];
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        boot.deps({
          forgetPlugin,
          recordLifecycle: vi.fn(async (_plugin, record) => {
            states.push(record.state);
          }),
        })
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "down-leaves-tables", tables: ["fx__extra"] },
    });
    expect(boot.order).toEqual(["boot"]);
    expect(forgetPlugin).not.toHaveBeenCalled();
    expect(states).toEqual([]);
  });

  it("checks a table the boot created, and its DOWN drops, is gone before forgetting the plugin", async () => {
    // 0002's DOWN drops fx__0002_more (see `prepareDowns` above).
    const boot = bootCreating("fx__0002_more");
    const forgetPlugin = vi.fn(async () => undefined);
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      boot.deps({ forgetPlugin })
    );
    expect(boot.order).toEqual([
      "boot",
      "onUninstall",
      "down:0002_more",
      "down:0001_init",
    ]);
    // The check after the DOWNs read the rebuilt plan's tables.
    expect(boot.liveTables.mock.calls.at(-1)?.[0]).toEqual([
      "fx__notes",
      "fx__0002_more",
    ]);
    expect(forgetPlugin).toHaveBeenCalled();
  });
});

describe("plugins uninstall with nothing applied to undo what it added elsewhere", () => {
  // A development push added an index to the app's table and recorded it the
  // plugin's; no module of the plugin is applied.
  const row = {
    tableName: "app_notes",
    elementKind: "index",
    elementName: "fx_idx",
    ownerKind: "plugin",
    ownerId: "@acme/fx",
    migratedBy: "plugin:@acme/fx",
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
  const db = {
    select: () => ({
      from: () => Object.assign([row], { where: () => [row] }),
    }),
    insert: () => ({ values: () => Promise.resolve() }),
  };
  const nothingApplied = deps({}).plugins.map(p => ({ ...p, modules: [] }));

  it("refuses before the hook and before recording anything while the element is there", async () => {
    const runLifecycleHook = vi.fn(async () => {});
    const recordLifecycle = vi.fn(async () => {});
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        deps({
          db: db as never,
          plugins: nothingApplied,
          runLifecycleHook,
          recordLifecycle,
          liveElements: vi.fn(
            async () =>
              new Map([
                ["app_notes", [{ kind: "index" as const, name: "fx_idx" }]],
              ])
          ),
        })
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      publicMessage: expect.stringContaining(
        "1 element(s) on other owners' tables"
      ),
      logContext: {
        reason: "no-applied-module",
        elements: [{ table: "app_notes", kind: "index", name: "fx_idx" }],
      },
    });
    expect(runLifecycleHook).not.toHaveBeenCalled();
    expect(recordLifecycle).not.toHaveBeenCalled();
  });

  it("CONTROL: forgets it once the element is gone", async () => {
    const forgetPlugin = vi.fn(async () => undefined);
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({ db: db as never, plugins: nothingApplied, forgetPlugin })
    );
    expect(forgetPlugin).toHaveBeenCalled();
  });
});

describe("plugins uninstall over what it added to a collection's table, which the app's migrations carry", () => {
  // What a push records for a plugin's hidden column and index on a collection's table: the
  // plugin's, carried by the app's migrations, which is why no DOWN of the plugin drops either.
  const carriedByTheApp = ownerRowsToRecord(
    [
      {
        table: "dc_posts",
        elementKind: "column",
        elementName: "fx_score",
        owner: { kind: "plugin", id: "@acme/fx" },
      },
      {
        table: "dc_posts",
        elementKind: "index",
        elementName: "dc_posts_fx_idx",
        owner: { kind: "plugin", id: "@acme/fx" },
      },
    ],
    new Set(["fx__notes"]),
    []
  );
  const reading = (rows: readonly unknown[]) =>
    ({
      select: () => ({
        from: () => Object.assign([...rows], { where: () => [...rows] }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
    }) as never;
  /** Both are there throughout, as no step of the uninstall removes them. */
  const stillThere = () =>
    vi.fn(
      async () =>
        new Map([
          [
            "dc_posts",
            [
              { kind: "column" as const, name: "fx_score" },
              { kind: "index" as const, name: "dc_posts_fx_idx" },
            ],
          ],
        ])
    );

  it("FIXTURE: the rows name the plugin, and the app's stream", () => {
    expect(carriedByTheApp.map(row => [row.ownerId, row.migratedBy])).toEqual([
      ["@acme/fx", "app"],
      ["@acme/fx", "app"],
    ]);
  });

  it("finishes and forgets the plugin, leaving both in place, where no module is applied", async () => {
    const forgetPlugin = vi.fn(async () => undefined);
    const states: string[] = [];
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: reading(carriedByTheApp),
        plugins: deps({}).plugins.map(p => ({ ...p, modules: [] })),
        forgetPlugin,
        liveElements: stillThere(),
        recordLifecycle: vi.fn(async (_plugin, record) => {
          states.push(record.state);
        }),
      })
    );
    expect(forgetPlugin).toHaveBeenCalledTimes(1);
    expect(states).toEqual(["uninstalling", "uninstalled"]);
  });

  it("finishes and forgets the plugin, leaving both in place, where its DOWNs drop its own tables", async () => {
    const forgetPlugin = vi.fn(async () => undefined);
    const runDown = vi.fn(async () => 1);
    const states: string[] = [];
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: reading([
          {
            tableName: "fx__notes",
            elementKind: "table",
            elementName: "",
            ownerKind: "plugin",
            ownerId: "@acme/fx",
            migratedBy: "plugin:@acme/fx",
            ownerVersion: null,
            schemaVersion: null,
            state: "active",
          },
          ...carriedByTheApp,
        ]),
        ...droppedByDowns(runDown),
        forgetPlugin,
        liveElements: stillThere(),
        recordLifecycle: vi.fn(async (_plugin, record) => {
          states.push(record.state);
        }),
      })
    );
    expect(runDown).toHaveBeenCalled();
    expect(forgetPlugin).toHaveBeenCalledTimes(1);
    expect(states).toEqual(["uninstalling", "uninstalled"]);
  });

  it("names each part it leaves in place, after it finishes and in its dry run", async () => {
    const said = () =>
      [...logger.info.mock.calls, ...logger.warn.mock.calls]
        .map(call => String(call[0]))
        .join("\n");
    const leftLine =
      /L(?:eft|eaves) in place[^\n]*column "fx_score" on dc_posts[^\n]*index "dc_posts_fx_idx" on dc_posts/;
    logger.info.mockClear();
    logger.warn.mockClear();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: reading(carriedByTheApp),
        plugins: deps({}).plugins.map(p => ({ ...p, modules: [] })),
        liveElements: stillThere(),
      })
    );
    expect(said()).toMatch(leftLine);

    const { notes } = await previewPluginUninstall(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: reading(carriedByTheApp),
        plugins: deps({}).plugins.map(p => ({ ...p, modules: [] })),
        liveElements: stillThere(),
      })
    );
    expect((notes ?? []).join("\n")).toMatch(leftLine);
  });

  it("CONTROL: names nothing left where the app's migrations carry nothing of it", async () => {
    logger.info.mockClear();
    logger.warn.mockClear();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({ plugins: deps({}).plugins.map(p => ({ ...p, modules: [] })) })
    );
    expect(
      [...logger.info.mock.calls, ...logger.warn.mock.calls]
        .map(call => String(call[0]))
        .join("\n")
    ).not.toContain("Left in place");
  });

  it("asks no consent for the column, which no DOWN drops", async () => {
    const { changes } = await previewPluginUninstall(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: reading([
          {
            tableName: "fx__notes",
            elementKind: "table",
            elementName: "",
            ownerKind: "plugin",
            ownerId: "@acme/fx",
            migratedBy: "plugin:@acme/fx",
            ownerVersion: null,
            schemaVersion: null,
            state: "active",
          },
          ...carriedByTheApp,
        ]),
        liveElements: stillThere(),
      })
    );
    const targets = changes.map(change => change.target).join("\n");
    // CONTROL: the plan is the uninstall's, its own table's deletion among it.
    expect(targets).toContain("fx__notes");
    expect(targets).not.toContain("fx_score");
  });
});

describe("plugins uninstall run again once it has finished", () => {
  const uninstalled = vi.fn(
    async () =>
      new Map([
        ["@acme/fx", { state: "uninstalled" as const }],
        ["@acme/core", { state: "installed" as const }],
      ])
  );

  it("reports it done and changes nothing, booting nothing, when nothing is left to undo", async () => {
    const runLifecycleHook = vi.fn(async () => {});
    const recordLifecycle = vi.fn(async () => {});
    const forgetPlugin = vi.fn(async () => undefined);
    const success = vi.fn();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        plugins: deps({}).plugins.map(p => ({ ...p, modules: [] })),
        readLifecycle: uninstalled,
        runLifecycleHook,
        recordLifecycle,
        forgetPlugin,
        logger: { ...logger, success } as never,
      })
    );
    expect(runLifecycleHook).not.toHaveBeenCalled();
    expect(recordLifecycle).not.toHaveBeenCalled();
    expect(forgetPlugin).not.toHaveBeenCalled();
    expect(success).toHaveBeenCalledWith(
      "@acme/fx is already uninstalled; nothing was changed."
    );
  });

  it("undoes modules a later migrate applied with the DOWNs alone, booting nothing", async () => {
    const row = {
      tableName: "fx__notes",
      elementKind: "table",
      elementName: "",
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "active",
    };
    const db = {
      select: () => ({
        from: () => Object.assign([row], { where: () => [row] }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
    };
    const runLifecycleHook = vi.fn(async () => {});
    const runDown = vi.fn(async () => 1);
    const forgetPlugin = vi.fn(async () => undefined);
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: db as never,
        readLifecycle: uninstalled,
        runLifecycleHook,
        forgetPlugin,
        ...droppedByDowns(runDown),
      })
    );
    expect(runLifecycleHook).not.toHaveBeenCalled();
    expect(runDown).toHaveBeenCalledTimes(2);
    expect(forgetPlugin).toHaveBeenCalled();
  });
});

describe("what install reports", () => {
  it("counts tables, not owner rows", async () => {
    // One table, with an index row on it and a column the plugin added to
    // another owner's table: three rows, one table.
    const base = {
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "active",
    };
    const rows = [
      {
        ...base,
        tableName: "fx__notes",
        elementKind: "table",
        elementName: "",
      },
      {
        ...base,
        tableName: "fx__notes",
        elementKind: "index",
        elementName: "i",
      },
      {
        ...base,
        tableName: "dc_posts",
        elementKind: "column",
        elementName: "c",
      },
    ];
    const success = vi.fn();
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        logger: { ...logger, success } as never,
        db: {
          select: () => ({
            from: () => Object.assign(rows, { where: () => rows }),
          }),
          update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
        } as never,
      })
    );
    expect(success).toHaveBeenCalledWith(
      "@acme/fx installed (1 table(s) recorded)."
    );
  });
});

describe("plugins install of a plugin already recorded installed", () => {
  // What the ledger says once an earlier install finished.
  const alreadyInstalled = () =>
    vi.fn(
      async () =>
        new Map<string, PluginLifecycleRecord>([
          ["@acme/fx", { state: "installed" }],
          ["@acme/core", { state: "installed" }],
        ])
    );

  it("applies its pending modules, writes its access with no event, and runs no onInstall", async () => {
    const order: string[] = [];
    const recordLifecycle = vi.fn(
      async (
        _plugin: LifecyclePlugin,
        record: PluginLifecycleRecord,
        options?: { recordEvent?: boolean }
      ) => {
        order.push(`record:${record.state}:${String(options?.recordEvent)}`);
      }
    );
    const runLifecycleHook = vi.fn(async () => {
      order.push("onInstall");
    });
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        readLifecycle: alreadyInstalled(),
        applyMigrations: vi.fn(async () => {
          order.push("migrations");
        }),
        recordLifecycle,
        runLifecycleHook,
      })
    );

    // The modules first, so access a new module's table needs is written
    // after it exists; then the access, without the event.
    expect(order).toEqual(["migrations", "record:installed:false"]);
    expect(runLifecycleHook).not.toHaveBeenCalled();
  });

  it("says the plugin was already installed rather than reporting an install", async () => {
    const success = vi.fn();
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        readLifecycle: alreadyInstalled(),
        logger: { ...logger, success } as never,
      })
    );
    expect(success).toHaveBeenCalledWith(
      expect.stringContaining("@acme/fx is already installed")
    );
  });

  it("reads the record under the lock, so an uninstall finished before it was taken runs the full install", async () => {
    // Installed when the command starts; uninstalled by the time it holds the
    // lock. The record read under the lock is the one that decides.
    let locked = false;
    const runLifecycleHook = vi.fn(async () => {});
    const recordLifecycle = vi.fn(async () => {});
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        underMigrateLock: async <T>(work: () => Promise<T>) => {
          locked = true;
          return work();
        },
        readLifecycle: vi.fn(
          async () =>
            new Map<string, PluginLifecycleRecord>([
              [
                "@acme/fx",
                locked ? { state: "uninstalled" } : { state: "installed" },
              ],
              ["@acme/core", { state: "installed" }],
            ])
        ),
        runLifecycleHook,
        recordLifecycle,
      })
    );
    expect(runLifecycleHook).toHaveBeenCalledWith(plugin, "onInstall", {
      keepData: false,
    });
    expect(recordLifecycle).toHaveBeenCalledWith(plugin, {
      state: "installed",
    });
  });

  it.each([
    ["finished uninstalling", { state: "uninstalled" as const }],
    ["never installed", undefined],
  ])(
    "runs onInstall and records the event for a plugin %s",
    async (_case, record) => {
      const runLifecycleHook = vi.fn(async () => {});
      const recordLifecycle = vi.fn(async () => {});
      await runPluginInstallCommand(
        "@acme/fx",
        deps({
          readLifecycle: vi.fn(
            async () =>
              new Map<string, PluginLifecycleRecord>([
                ...(record ? [["@acme/fx", record] as const] : []),
                ["@acme/core", { state: "installed" }],
              ])
          ),
          runLifecycleHook,
          recordLifecycle,
        })
      );
      expect(runLifecycleHook).toHaveBeenCalledTimes(1);
      // No options: the event is written.
      expect(recordLifecycle).toHaveBeenCalledWith(plugin, {
        state: "installed",
      });
    }
  );

  it("settles the consent of a pending module that deletes data before writing any access", async () => {
    const recordLifecycle = vi.fn(async () => {});
    const applyMigrations = vi.fn(async () => {});
    await expect(
      runPluginInstallCommand(
        "@acme/fx",
        deps({
          readLifecycle: alreadyInstalled(),
          interactive: false,
          installDeletions: vi.fn(async () => [
            {
              label: "plugin:@acme/fx/0003_prune",
              text: "DELETE FROM fx__notes",
              deletions: [{ kind: "rows" as const, table: "fx__notes" }],
            },
          ]),
          applyMigrations,
          recordLifecycle,
        })
      )
    ).rejects.toMatchObject({
      publicMessage: expect.stringMatching(
        /plugin:@acme\/fx\/0003_prune[\s\S]*fx__notes/
      ),
    });
    expect(applyMigrations).not.toHaveBeenCalled();
    expect(recordLifecycle).not.toHaveBeenCalled();
  });

  it("plans only its pending modules in a dry run, saying no event is recorded and onInstall does not run", async () => {
    const plan = await previewPluginInstall(
      "@acme/fx",
      deps({
        readLifecycle: alreadyInstalled(),
        installDeletions: vi.fn(async () => [
          { label: "plugin:@acme/fx/0003_more", text: "", deletions: [] },
        ]),
      })
    );
    expect(plan.changes).toEqual([
      { action: "run", target: "plugin module plugin:@acme/fx/0003_more" },
    ]);
    expect(plan.notes).toEqual([
      expect.stringContaining("records no new lifecycle event"),
    ]);
  });

  it("plans the lifecycle record in a dry run of a first install", async () => {
    // The control for the plan above.
    const plan = await previewPluginInstall("@acme/fx", deps());
    expect(plan.changes).toContainEqual({
      action: "record",
      target: "@acme/fx as installed",
    });
  });
});

describe("plugins uninstall judges what its DOWNs drop before running them", () => {
  const row = {
    tableName: "fx__notes",
    elementKind: "table",
    elementName: "",
    ownerKind: "plugin",
    ownerId: "@acme/fx",
    migratedBy: "plugin:@acme/fx",
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
  const ownsNotes = {
    select: () => ({
      from: () => Object.assign([row], { where: () => [row] }),
    }),
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  };
  /** A SQLite rebuild of fx__notes, as the pipeline writes one. */
  const rebuild = [
    'CREATE TABLE "__new_fx__notes" ("id" text PRIMARY KEY)',
    'INSERT INTO "__new_fx__notes" ("id") SELECT "id" FROM "fx__notes"',
    'DROP TABLE "fx__notes"',
    'ALTER TABLE "__new_fx__notes" RENAME TO "fx__notes"',
  ];

  /** A registry holding these owner rows, as `ownsNotes` holds `row`. */
  const owning = (rows: (typeof row)[]) => ({
    select: () => ({
      from: () => Object.assign(rows, { where: () => rows }),
    }),
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  });

  async function uninstallWith(
    statements: string[][],
    db: unknown = ownsNotes,
    over: Partial<PluginLifecycleDeps> = {}
  ) {
    const runDown = vi.fn(async () => 1);
    const runLifecycleHook = vi.fn(async () => {});
    const run = runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: db as never,
        runLifecycleHook,
        ...droppedByDowns(runDown),
        prepareDowns: vi.fn(async (_plugin, moduleNames: readonly string[]) =>
          moduleNames.map((moduleName, at) => ({
            moduleName,
            filename: `plugin:@acme/fx/${moduleName}`,
            statements: statements[at] ?? [],
            transaction: true,
            // Covered by EVERY_DELETION whatever it names.
            deletions: [{ kind: "table" as const, table: "fx__notes" }],
          }))
        ),
        ...over,
      })
    );
    return { run, runDown, runLifecycleHook };
  }

  it("refuses when no DOWN drops a table the plugin owns, running nothing", async () => {
    const { run, runDown, runLifecycleHook } = await uninstallWith([
      ["DROP TABLE IF EXISTS fx__other"],
      [],
    ]);
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "down-leaves-tables", tables: ["fx__notes"] },
    });
    expect(runLifecycleHook).not.toHaveBeenCalled();
    expect(runDown).not.toHaveBeenCalled();
  });

  it("counts a table a DOWN only rebuilds as left in place", async () => {
    // A rebuild drops the table and renames its copy into the name.
    const { run, runDown } = await uninstallWith([rebuild, []]);
    await expect(run).rejects.toMatchObject({
      logContext: { reason: "down-leaves-tables" },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("counts a table another is renamed into after its drop as left in place", async () => {
    // The drop is read, but a table stands under the name once the DOWN ends.
    const { run, runDown } = await uninstallWith([
      ["DROP TABLE fx__notes", "ALTER TABLE fx__archive RENAME TO fx__notes"],
      [],
    ]);
    await expect(run).rejects.toMatchObject({
      logContext: { reason: "down-leaves-tables", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("follows a table renamed away, so a drop of its old name does not count", async () => {
    // The drop names fx__notes, which no longer holds anything: the table and
    // its rows are under fx__backup.
    const { run, runDown } = await uninstallWith([
      [
        "ALTER TABLE fx__notes RENAME TO fx__backup",
        "DROP TABLE IF EXISTS fx__notes",
      ],
      [],
    ]);
    await expect(run).rejects.toMatchObject({
      logContext: { reason: "down-leaves-tables", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("counts a table created again under IF NOT EXISTS after its drop as left in place", async () => {
    const { run, runDown } = await uninstallWith([
      [
        "DROP TABLE fx__notes",
        "CREATE TABLE IF NOT EXISTS fx__notes (id text)",
      ],
      [],
    ]);
    await expect(run).rejects.toMatchObject({
      logContext: { reason: "down-leaves-tables", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a temporary table of the same name, created and dropped",
      ["CREATE TEMP TABLE fx__notes (id text)", "DROP TABLE fx__notes"],
    ],
    [
      "a temporary table dropped by name",
      ["DROP TEMPORARY TABLE IF EXISTS fx__notes"],
    ],
    [
      "a rebuild's twin dropped on its own",
      ['DROP TABLE IF EXISTS "__new_fx__notes"'],
    ],
  ])("counts a table left in place under %s", async (_case, statements) => {
    // Each drop reaches some other table: a temporary one shadowing the
    // plugin's, or the twin, which the guard names by the table it stands
    // in for.
    const { run, runDown } = await uninstallWith([statements, []]);
    await expect(run).rejects.toMatchObject({
      logContext: { reason: "down-leaves-tables", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a savepoint rolled back over the drop",
      ["SAVEPOINT s", "DROP TABLE fx__notes", "ROLLBACK TO s", "RELEASE s"],
    ],
    [
      "a view taking the name after the drop",
      ["DROP TABLE fx__notes", "CREATE VIEW fx__notes AS SELECT 1 AS id"],
    ],
    [
      "a virtual table taking the name after the drop",
      [
        "DROP TABLE fx__notes",
        "CREATE VIRTUAL TABLE fx__notes USING fts5(body)",
      ],
    ],
    ["a drop through the temp schema", ["DROP TABLE IF EXISTS temp.fx__notes"]],
  ])(
    "counts every table left when a DOWN holds %s, which the reading does not model",
    async (_case, statements) => {
      const { run, runDown } = await uninstallWith([statements, []]);
      await expect(run).rejects.toMatchObject({
        logContext: { reason: "down-leaves-tables", tables: ["fx__notes"] },
      });
      expect(runDown).not.toHaveBeenCalled();
    }
  );

  it("counts an owned table whose stored name keeps upper case as left on PostgreSQL", async () => {
    // `"Fx__Notes"` survives an unquoted drop of fx__notes there.
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      owning([{ ...row, tableName: "Fx__Notes" }]),
      { dialect: "postgresql" }
    );
    await expect(run).rejects.toMatchObject({
      logContext: { reason: "down-leaves-tables", tables: ["Fx__Notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("drops a table whose stored name keeps upper case on SQLite, where names ignore case", async () => {
    // The control: the same uninstall where a lower-cased drop reaches it.
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      owning([{ ...row, tableName: "Fx__Notes" }])
    );
    await run;
    expect(runDown).toHaveBeenCalledTimes(2);
  });

  it("refuses to run any DOWN once onUninstall has renamed a table away", async () => {
    // The DOWNs were judged with fx__notes in place. The hook renamed it, so
    // the drop they were approved for now reaches nothing.
    let hookRan = false;
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      {
        runLifecycleHook: vi.fn(async () => {
          hookRan = true;
        }),
        liveTables: vi.fn(
          async (tables: readonly string[]) => new Set(hookRan ? [] : tables)
        ),
      }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "tables-changed-by-hook", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  /**
   * A database in which onUninstall renames fx__notes away and creates a new
   * fx__notes: the name is still there, but its table is another one.
   */
  function replacedByHook() {
    let hookRan = false;
    return {
      runLifecycleHook: vi.fn(async () => {
        hookRan = true;
      }),
      liveTables: vi.fn(async (tables: readonly string[]) => new Set(tables)),
      tableIdentities: vi.fn(
        async (tables: readonly string[]) =>
          new Map(tables.map(table => [table, hookRan ? "t2" : "t1"]))
      ),
    };
  }

  it("refuses to run any DOWN once onUninstall has put another table under a name", async () => {
    // Renamed away and replaced: a check of the name alone passes, and the
    // approved drop then takes the replacement while the original and its
    // rows survive under the other name.
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      replacedByHook()
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "tables-changed-by-hook", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("refuses before the hook and the record when a table's identity cannot be read", async () => {
    // An identity the database does not report cannot show the table is the
    // one the DOWNs were judged against, so the uninstall cannot succeed.
    // Refused before anything changes: run past here, the hook ran and the
    // plugin was recorded uninstalling, and every run again did the same.
    const recordLifecycle = vi.fn(async () => {});
    const { run, runDown, runLifecycleHook } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      {
        recordLifecycle,
        tableIdentities: vi.fn(
          async (tables: readonly string[]) =>
            new Map(tables.map(table => [table, null]))
        ),
      }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: {
        reason: "table-identity-unreadable",
        tables: ["fx__notes"],
      },
    });
    expect(runLifecycleHook).not.toHaveBeenCalled();
    expect(recordLifecycle).not.toHaveBeenCalled();
    expect(runDown).not.toHaveBeenCalled();
  });

  /** A hook that runs after its boot, with the baseline read between them. */
  const afterBoot = (onBoot: () => void, onHook: () => void) =>
    vi.fn(
      async (
        _plugin: unknown,
        _hook: unknown,
        _opts: unknown,
        beforeHook?: () => Promise<void>
      ) => {
        onBoot();
        await beforeHook?.();
        onHook();
      }
    );

  it("refuses on SQLite once onUninstall has replaced a table on its own root page", async () => {
    // Renamed away, VACUUM, created again: the replacement gets the root page
    // the original moved off, so its identity reads the same.
    let hookRan = false;
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      {
        dialect: "sqlite",
        runLifecycleHook: afterBoot(
          () => {},
          () => {
            hookRan = true;
          }
        ),
        tableIdentities: vi.fn(
          async (tables: readonly string[]) =>
            new Map(tables.map(table => [table, "4"]))
        ),
        schemaVersion: vi.fn(async () => (hookRan ? 6 : 3)),
      }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "schema-changed-by-hook", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  /**
   * A SQLite database whose runtime boot, before the hook, changes the
   * schema (code-first sync creates a table); the hook changes it too, or
   * not.
   */
  function schemaChangedByTheBoot(hookChangesIt: boolean) {
    let booted = false;
    let hookRan = false;
    return {
      dialect: "sqlite" as const,
      runLifecycleHook: afterBoot(
        () => {
          booted = true;
        },
        () => {
          hookRan = true;
        }
      ),
      schemaVersion: vi.fn(
        async () => 3 + (booted ? 1 : 0) + (hookRan && hookChangesIt ? 1 : 0)
      ),
    };
  }

  it("does not count a schema change the runtime boot made as the hook's", async () => {
    // The baseline is read after the boot, right before onUninstall: read
    // before it, what the boot's sync did read as the hook's doing.
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      schemaChangedByTheBoot(false)
    );
    await run;
    expect(runDown).toHaveBeenCalledTimes(2);
  });

  it("still refuses a schema change the hook made after a boot that made one", async () => {
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      schemaChangedByTheBoot(true)
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "schema-changed-by-hook" },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("refuses on SQLite once onUninstall has changed the schema, whatever names and root pages read", async () => {
    // The hook drops another table on a lower page, renames fx__notes into
    // its name, runs VACUUM and creates fx__notes again: afterwards every
    // table's name and root page read as before, and only the schema
    // version shows the schema changed.
    let hookRan = false;
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      {
        dialect: "sqlite",
        runLifecycleHook: afterBoot(
          () => {},
          () => {
            hookRan = true;
          }
        ),
        schemaVersion: vi.fn(async () => (hookRan ? 7 : 3)),
      }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: {
        reason: "schema-changed-by-hook",
        tables: ["fx__notes"],
      },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("judges the tables against what they were before the hook's boot", async () => {
    // The boot runs every enabled plugin's init(), which could rename
    // fx__notes away and create another in its place: judged against the
    // tables as the boot left them, the replacement would pass for the one
    // the DOWNs were judged against.
    let booted = false;
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      {
        runLifecycleHook: afterBoot(
          () => {
            booted = true;
          },
          () => {}
        ),
        tableIdentities: vi.fn(
          async (tables: readonly string[]) =>
            new Map(tables.map(table => [table, booted ? "t2" : "t1"]))
        ),
      }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "tables-changed-by-hook", tables: ["fx__notes"] },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("refuses on SQLite before the hook when the schema version cannot be read after the boot", async () => {
    // Read again once the boot is done; unreadable there, the comparison
    // after the hook could only refuse, so the hook is not run at all.
    let booted = false;
    let hookRan = false;
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      {
        dialect: "sqlite",
        runLifecycleHook: afterBoot(
          () => {
            booted = true;
          },
          () => {
            hookRan = true;
          }
        ),
        schemaVersion: vi.fn(async () => (booted ? null : 3)),
      }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: {
        reason: "table-identity-unreadable",
        tables: ["the schema version"],
      },
    });
    expect(hookRan).toBe(false);
    expect(runDown).not.toHaveBeenCalled();
  });

  it("refuses on SQLite before the hook when the schema version cannot be read", async () => {
    const { run, runDown, runLifecycleHook } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      { dialect: "sqlite", schemaVersion: vi.fn(async () => null) }
    );
    await expect(run).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: {
        reason: "table-identity-unreadable",
        tables: ["the schema version"],
      },
    });
    expect(runLifecycleHook).not.toHaveBeenCalled();
    expect(runDown).not.toHaveBeenCalled();
  });

  it("runs the DOWNs on SQLite when onUninstall changes no schema (control)", async () => {
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      { dialect: "sqlite", schemaVersion: vi.fn(async () => 3) }
    );
    await run;
    expect(runDown).toHaveBeenCalledTimes(2);
  });

  it("runs the DOWNs when onUninstall leaves each table as it was (control)", async () => {
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE IF EXISTS fx__notes"], []],
      ownsNotes,
      {
        tableIdentities: vi.fn(
          async (tables: readonly string[]) =>
            new Map(tables.map(table => [table, "t1"]))
        ),
      }
    );
    await run;
    expect(runDown).toHaveBeenCalledTimes(2);
  });

  it("counts two owned tables whose names differ only in case as left", async () => {
    // Read lower-cased, the one drop could be either table's.
    const { run, runDown } = await uninstallWith(
      [["DROP TABLE fx__notes"], []],
      owning([row, { ...row, tableName: "FX__Notes" }])
    );
    await expect(run).rejects.toMatchObject({
      logContext: {
        reason: "down-leaves-tables",
        tables: ["fx__notes", "FX__Notes"],
      },
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("allows a table renamed away and dropped under its new name", async () => {
    const { run, runDown } = await uninstallWith([
      ["ALTER TABLE fx__notes RENAME TO fx__backup", "DROP TABLE fx__backup"],
      [],
    ]);
    await run;
    expect(runDown).toHaveBeenCalledTimes(2);
  });

  it("allows a table rebuilt by one DOWN and dropped by a later one", async () => {
    // The control: newest first, so 0002's rebuild runs before 0001's drop.
    const { run, runDown } = await uninstallWith([
      rebuild,
      ['DROP TABLE "fx__notes"'],
    ]);
    await run;
    expect(runDown).toHaveBeenCalledTimes(2);
  });
});

describe("plugins install over a dependency that is not installed", () => {
  // `@acme/fx` requires `@acme/core`, which declares a module the ledger does
  // not show applied: its install never happened on this database.
  const dependent: LifecyclePlugin = { ...plugin, requires: ["@acme/core"] };
  const dependency: LifecyclePlugin = {
    name: "@acme/core",
    version: "1.0.0",
    enabled: true,
    dependsOn: [],
    requires: [],
    optionallyRequires: [],
    declaredModules: ["0001_core"],
    modules: [],
    unshippedModules: [],
  };

  it("refuses before running migrations, owner activation or onInstall", async () => {
    // One EXISTING owner row for the dependent, so an owner activation that
    // slipped past the refusal would show up as a write.
    const writes: string[] = [];
    const row = {
      tableName: "fx__notes",
      elementKind: "table",
      elementName: "",
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "uninstalled",
    };
    const registryDb = {
      select: () => ({
        from: () => Object.assign([row], { where: () => [row] }),
      }),
      update: () => ({
        set: (values: { state?: string }) => ({
          where: () => {
            writes.push(`state:${values.state ?? "?"}`);
            return Promise.resolve();
          },
        }),
      }),
      insert: () => ({
        values: () => {
          writes.push("insert");
          return Promise.resolve();
        },
      }),
    };
    const applyMigrations = vi.fn(async () => {});
    const runLifecycleHook = vi.fn(async () => {});

    await expect(
      runPluginInstallCommand(
        "@acme/fx",
        deps({
          db: registryDb as never,
          plugins: [dependent, dependency],
          applyMigrations,
          runLifecycleHook,
        })
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_DEPENDENCY_NOT_INSTALLED",
      publicMessage: expect.stringContaining(
        "nextly plugins install @acme/core"
      ),
    });

    expect(applyMigrations).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(runLifecycleHook).not.toHaveBeenCalled();
  });

  it("proceeds once the dependency's modules are applied", async () => {
    // The control: the same fixture with the ledger showing the dependency
    // installed, so the refusal above is about the dependency and nothing else.
    const applyMigrations = vi.fn(async () => {});
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        plugins: [dependent, dependency],
        applyMigrations,
        readAppliedModules: vi.fn(
          async () => new Set(["plugin:@acme/core/0001_core"])
        ),
      })
    );
    expect(applyMigrations).toHaveBeenCalledWith(dependent);
  });
});

describe("plugins uninstall", () => {
  it("runs DOWN for every module it reports as reverted", async () => {
    const runDown = vi.fn(async () => 3);
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({ runDown })
    );

    // Both modules, not just the newest: the log claims each one.
    expect(
      runDown.mock.calls.map(
        c => (c as unknown as [unknown, { moduleName: string }])[1].moduleName
      )
    ).toEqual(["0002_more", "0001_init"]);
  });

  it("runs onUninstall BEFORE the DOWN statements", async () => {
    // The hook is documented as running while the plugin's tables are still
    // readable — after the first DOWN, some of them are not.
    const order: string[] = [];
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        runLifecycleHook: vi.fn(async () => {
          order.push("onUninstall");
        }),
        runDown: vi.fn(async () => {
          order.push("down");
          return 1;
        }),
      })
    );

    expect(order).toEqual(["onUninstall", "down", "down"]);
  });

  it("runs no DOWN when onUninstall fails", async () => {
    // The hook fails when what it set off had not finished: dropping the
    // plugin's tables then would cut that work off part way.
    const runDown = vi.fn(async () => 1);
    const states: string[] = [];
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        deps({
          // The boot is done and the hook fails.
          runLifecycleHook: vi.fn(
            async (
              _plugin: LifecyclePlugin,
              _hook: "onInstall" | "onUninstall",
              _opts: { keepData: boolean },
              beforeHook?: () => Promise<void>
            ) => {
              await beforeHook?.();
              throw new Error("hook failed");
            }
          ),
          runDown,
          recordLifecycle: vi.fn(async (_plugin, record) => {
            states.push(record.state);
          }),
        })
      )
    ).rejects.toThrow("hook failed");
    expect(runDown).not.toHaveBeenCalled();
    // Left as it stopped: `uninstalling`, which running the command again
    // finishes.
    expect(states).toEqual(["uninstalling"]);
  });

  it("tells the hook which kind of uninstall this is", async () => {
    // `keepData` decides what onUninstall can still do: with the tables kept,
    // an external deregistration may be wanted; without, this is the last
    // moment anything can read them.
    const runLifecycleHook = vi.fn(async () => {});
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: true, yes: false },
      deps({ runLifecycleHook })
    );

    // The fourth argument is the read right before the hook, not the hook's.
    expect(runLifecycleHook).toHaveBeenCalledWith(
      plugin,
      "onUninstall",
      { keepData: true },
      expect.any(Function)
    );
  });

  it("clears the uninstalled mark BEFORE the hook boots", async () => {
    // The reinstall case. After a full uninstall the owner rows survive marked
    // `uninstalled`, and boot refuses an `uninstalled` owner that is still
    // listed in config — so a hook booting before the reset could never
    // complete a reinstall of a plugin declaring `onInstall`.
    const order: string[] = [];

    // One EXISTING row for this plugin, so `setState` has something to write:
    // with no rows it returns early and the ordering under test never happens.
    const row = {
      tableName: "fx__notes",
      elementKind: "table",
      elementName: "",
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "uninstalled",
    };
    const registryDb = {
      select: () => ({
        from: () => Object.assign([row], { where: () => [row] }),
      }),
      update: () => ({
        set: (values: { state?: string }) => ({
          where: () => {
            order.push(`state:${values.state ?? "?"}`);
            return Promise.resolve();
          },
        }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
    };

    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        db: registryDb as never,
        applyMigrations: vi.fn(async () => {
          order.push("migrations");
        }),
        runLifecycleHook: vi.fn(async () => {
          order.push("hook");
        }),
      })
    );

    // Migrations first (the hook reads the plugin's own tables), then the
    // state reset, and only then the boot that would have rejected it.
    expect(order).toEqual(["migrations", "state:active", "hook"]);
  });

  it("reports the statement count it actually ran", async () => {
    // The log used to omit the count entirely when nothing ran, which read
    // identically to a module that had been reverted.
    logger.info.mockClear();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({ runDown: vi.fn(async () => 7) })
    );

    const reverted = logger.info.mock.calls
      .map(c => String(c[0]))
      .filter(line => line.startsWith("Reverted"));
    expect(reverted.every(line => line.includes("7 statement(s)"))).toBe(true);
  });
});

describe("plugins uninstall over a DOWN that drops a column", () => {
  // No owner row, so the plan drops no table: what loses data here is a DOWN
  // dropping a column, such as one the plugin added to a dependency's table.
  const prepared = (destructive: boolean) =>
    vi.fn(async (_plugin, moduleNames: readonly string[]) =>
      moduleNames.map(moduleName => ({
        moduleName,
        filename: `plugin:@acme/fx/${moduleName}`,
        statements: destructive
          ? ["ALTER TABLE dep__notes DROP COLUMN fx_flag"]
          : [],
        transaction: true,
        // What the reader names the DOWN's drop as.
        deletions: destructive
          ? [
              {
                kind: "column" as const,
                table: "dep__notes",
                column: "fx_flag",
              },
            ]
          : [],
      }))
    );

  it("asks for the data-loss consent before running it, and runs nothing", async () => {
    const runDown = vi.fn(async () => 1);
    const runLifecycleHook = vi.fn(async () => {});
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false },
        deps({ prepareDowns: prepared(true), runDown, runLifecycleHook })
      )
    ).rejects.toMatchObject({ code: "PLUGIN_UNINSTALL_UNCONFIRMED" });
    expect(runLifecycleHook).not.toHaveBeenCalled();
    expect(runDown).not.toHaveBeenCalled();
  });

  it("names a drop no owner row names from the DOWN itself, and takes a consent covering it", async () => {
    // No owner row names the column; the reader names it from the DOWN, so
    // only a consent covering that column, or every deletion, lets it run.
    const runDown = vi.fn(async () => 1);
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        {
          keepData: false,
          yes: false,
          consent: resolveDataLossConsent({ flag: "other__table", env: {} }),
        },
        deps({ prepareDowns: prepared(true), runDown })
      )
    ).rejects.toMatchObject({
      publicMessage: expect.stringContaining("column dep__notes.fx_flag"),
    });
    expect(runDown).not.toHaveBeenCalled();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({ prepareDowns: prepared(true), runDown })
    );
    expect(runDown).toHaveBeenCalledTimes(2);
  });

  it("names a column the plugin added to another owner's table, which consent naming it covers", async () => {
    const column = {
      tableName: "dep__notes",
      elementKind: "column",
      elementName: "fx_flag",
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "active",
    };
    const ownsColumn = {
      select: () => ({
        from: () => Object.assign([column], { where: () => [column] }),
      }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
      insert: () => ({ values: () => Promise.resolve() }),
    };
    const runDown = vi.fn(async () => 1);
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false },
        deps({ db: ownsColumn as never, prepareDowns: prepared(true), runDown })
      )
    ).rejects.toMatchObject({
      publicMessage: expect.stringMatching(
        /column dep__notes\.fx_flag[\s\S]*--accept-data-loss=dep__notes\.fx_flag/
      ),
    });
    await runPluginUninstallCommand(
      "@acme/fx",
      {
        keepData: false,
        yes: false,
        consent: resolveDataLossConsent({
          flag: "dep__notes.fx_flag",
          env: {},
        }),
      },
      deps({ db: ownsColumn as never, prepareDowns: prepared(true), runDown })
    );
    expect(runDown).toHaveBeenCalledTimes(2);

    // Kept, the column is not deleted, so nothing is asked or refused.
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: true, yes: false },
      deps({ db: ownsColumn as never, prepareDowns: prepared(true), runDown })
    );
  });

  it("lists a deletion the DOWN makes beyond what the owner records name, so consent naming those alone does not cover it", async () => {
    const ownTable = {
      tableName: "fx__notes",
      elementKind: "table",
      elementName: null,
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "active",
    };
    const ownsTable = {
      select: () => ({
        from: () => Object.assign([ownTable], { where: () => [ownTable] }),
      }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
      insert: () => ({ values: () => Promise.resolve() }),
    };
    const alsoDeletesUsers = vi.fn(
      async (_plugin, moduleNames: readonly string[]) =>
        moduleNames.map(moduleName => ({
          moduleName,
          filename: `plugin:@acme/fx/${moduleName}`,
          statements: ["DROP TABLE fx__notes", "DELETE FROM users"],
          transaction: true,
          deletions: [
            { kind: "table" as const, table: "fx__notes" },
            { kind: "rows" as const, table: "users" },
          ],
        }))
    );
    const runDown = vi.fn(async () => 1);
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        {
          keepData: false,
          yes: false,
          consent: resolveDataLossConsent({ flag: "fx__notes", env: {} }),
        },
        deps({
          db: ownsTable as never,
          prepareDowns: alsoDeletesUsers,
          runDown,
        })
      )
    ).rejects.toMatchObject({
      publicMessage: expect.stringContaining("rows of users"),
    });
    expect(runDown).not.toHaveBeenCalled();
  });

  it("lists no column whose record outlived it, nor any when no DOWN loses data", async () => {
    // The column an earlier `migrate:down --plugin` already removed: its
    // ownership row stays as history, and the column is gone.
    const column = {
      tableName: "dep__notes",
      elementKind: "column",
      elementName: "fx_flag",
      ownerKind: "plugin",
      ownerId: "@acme/fx",
      migratedBy: "plugin:@acme/fx",
      ownerVersion: null,
      schemaVersion: null,
      state: "active",
    };
    const ownsColumn = {
      select: () => ({
        from: () => Object.assign([column], { where: () => [column] }),
      }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
      insert: () => ({ values: () => Promise.resolve() }),
    };
    const runDown = vi.fn(async () => 1);
    // The DOWN drops another column, so the refusal lists that one only.
    const dropsAnotherColumn = vi.fn(
      async (_plugin, moduleNames: readonly string[]) =>
        moduleNames.map(moduleName => ({
          moduleName,
          filename: `plugin:@acme/fx/${moduleName}`,
          statements: ["ALTER TABLE dep__notes DROP COLUMN fx_other"],
          transaction: true,
          deletions: [
            {
              kind: "column" as const,
              table: "dep__notes",
              column: "fx_other",
            },
          ],
        }))
    );
    // Gone from the table, so the record of fx_flag names nothing to delete.
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false },
        deps({
          db: ownsColumn as never,
          prepareDowns: dropsAnotherColumn,
          runDown,
          liveColumns: async () => new Map([["dep__notes", new Set(["id"])]]),
        })
      )
    ).rejects.toMatchObject({
      publicMessage: expect.not.stringContaining("dep__notes.fx_flag"),
    });
    expect(runDown).not.toHaveBeenCalled();
    // DOWNs that lose no data (dropping an index, say) need no consent at all.
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false },
      deps({ db: ownsColumn as never, prepareDowns: prepared(false), runDown })
    );
    expect(runDown).toHaveBeenCalledTimes(2);
  });

  it("runs a DOWN that loses no data without asking", async () => {
    // The control: the same uninstall, its DOWNs judged not destructive.
    const runDown = vi.fn(async () => 1);
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false },
      deps({ prepareDowns: prepared(false), runDown })
    );
    expect(runDown).toHaveBeenCalledTimes(2);
  });
});

describe("plugins uninstall decides before it takes the lock", () => {
  // One table this plugin owns, so a full uninstall has something to drop
  // and reaches the confirmation.
  const owned = {
    tableName: "fx__notes",
    elementKind: "table",
    elementName: "",
    ownerKind: "plugin",
    ownerId: "@acme/fx",
    migratedBy: "plugin:@acme/fx",
    ownerVersion: null,
    schemaVersion: null,
    state: "active",
  };
  const ownsTable = {
    select: () => ({
      from: () => Object.assign([owned], { where: () => [owned] }),
    }),
    update: () => ({
      set: () => ({ where: () => Promise.resolve() }),
    }),
    insert: () => ({ values: () => Promise.resolve() }),
  };

  /** Deps whose lock, hook and DOWN runner record that they were reached. */
  function watched(over: Partial<PluginLifecycleDeps> = {}) {
    const reached: string[] = [];
    return {
      reached,
      deps: deps({
        db: ownsTable as never,
        underMigrateLock: async <T>(work: () => Promise<T>) => {
          reached.push("lock");
          return work();
        },
        runLifecycleHook: vi.fn(async () => {
          reached.push("hook");
        }),
        ...droppedByDowns(async () => {
          reached.push("down");
          return 1;
        }),
        ...over,
      }),
    };
  }

  it("refuses an unconfirmed drop without taking the lock", async () => {
    // An exit inside the locked work skipped the lock's release; on
    // PostgreSQL that left a lock row blocking every migration until it
    // expired. The refusal is thrown, and before the lock.
    const { reached, deps: d } = watched();
    await expect(
      runPluginUninstallCommand("@acme/fx", { keepData: false, yes: false }, d)
    ).rejects.toMatchObject({ code: "PLUGIN_UNINSTALL_UNCONFIRMED" });
    expect(reached).toEqual([]);
  });

  it("proceeds under the lock once confirmed", async () => {
    // The control: the same fixture with consent takes the lock and runs
    // everything inside it.
    const { reached, deps: d } = watched();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      d
    );
    expect(reached).toEqual(["lock", "hook", "down", "down"]);
  });

  it("does not take --yes as consent to drop the plugin's tables", async () => {
    // `--yes` answers a question; deleting data takes the data-loss consent.
    const { reached, deps: d } = watched();
    await expect(
      runPluginUninstallCommand("@acme/fx", { keepData: false, yes: true }, d)
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_UNCONFIRMED",
      publicMessage: expect.stringMatching(
        /table fx__notes[\s\S]*--accept-data-loss=fx__notes[\s\S]*--yes does not/
      ),
    });
    expect(reached).toEqual([]);
  });

  it("drops them with consent naming the table, listing it first", async () => {
    const { reached, deps: d } = watched();
    const listed = vi.mocked(d.logger.warn);
    listed.mockClear();
    // The owner records name fx__notes; 0002's DOWN also drops fx__0002_more.
    await runPluginUninstallCommand(
      "@acme/fx",
      {
        keepData: false,
        yes: false,
        consent: resolveDataLossConsent({
          flag: "fx__notes,fx__0002_more",
          env: {},
        }),
      },
      d
    );
    expect(reached).toEqual(["lock", "hook", "down", "down"]);
    expect(listed).toHaveBeenCalledWith("  - table fx__notes");
    expect(listed).toHaveBeenCalledWith("  - table fx__0002_more");
  });

  it("refuses consent that names another table, naming the one it leaves out", async () => {
    const { reached, deps: d } = watched();
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        {
          keepData: false,
          yes: false,
          consent: resolveDataLossConsent({ flag: "fx__other", env: {} }),
        },
        d
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_UNCONFIRMED",
      publicMessage: expect.stringMatching(
        /does not cover[\s\S]*table fx__notes[\s\S]*--accept-data-loss=fx__other,fx__notes/
      ),
    });
    expect(reached).toEqual([]);
  });

  it("asks a terminal, and changes nothing when it says no", async () => {
    const askToDelete = vi.fn(async () => false);
    const { reached, deps: d } = watched({ interactive: true, askToDelete });
    await expect(
      runPluginUninstallCommand("@acme/fx", { keepData: false, yes: false }, d)
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_UNCONFIRMED",
      publicMessage: expect.stringContaining("Nothing was changed"),
    });
    expect(askToDelete).toHaveBeenCalledTimes(1);
    expect(reached).toEqual([]);
  });

  it("asks once, though it decides again under the lock", async () => {
    const askToDelete = vi.fn(async () => true);
    const { reached, deps: d } = watched({ interactive: true, askToDelete });
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false },
      d
    );
    expect(askToDelete).toHaveBeenCalledTimes(1);
    expect(reached).toEqual(["lock", "hook", "down", "down"]);
  });

  it("refuses an unknown plugin without taking the lock", async () => {
    const { reached, deps: d } = watched();
    await expect(
      runPluginUninstallCommand(
        "@acme/nope",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        d
      )
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      publicMessage: expect.stringContaining("Configured: @acme/fx"),
    });
    expect(reached).toEqual([]);
  });

  it("refuses tables no applied module can undo without taking the lock", async () => {
    // A development push: owner rows, and no module in the ledger.
    const { reached, deps: d } = watched({
      plugins: [{ ...plugin, modules: [] }],
    });
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        d
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
      logContext: { reason: "no-applied-module" },
    });
    expect(reached).toEqual([]);
  });

  it("judges every module's DOWN before the hook or any DOWN runs", async () => {
    // The older module's DOWN is the refused one. Judged per module as it
    // ran, the newer module's DOWN and the hook would already be done.
    const prepareDowns = vi.fn(async () => {
      throw Object.assign(new Error("refused"), {
        code: "DROP_OF_FOREIGN_TABLE",
      });
    });
    const { reached, deps: d } = watched({ prepareDowns });
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        d
      )
    ).rejects.toMatchObject({ code: "DROP_OF_FOREIGN_TABLE" });
    expect(prepareDowns).toHaveBeenCalledWith(plugin, [
      "0002_more",
      "0001_init",
    ]);
    expect(reached).toEqual([]);
  });

  it("runs the decision made under the lock, from the plan re-read there", async () => {
    // A module applied between the first decision and the lock is part of
    // what the uninstall has to undo.
    const target: LifecyclePlugin = {
      ...plugin,
      modules: [{ name: "0001_init", reversible: true }],
    };
    const runDown = vi.fn(async () => 1);
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        db: ownsTable as never,
        plugins: [target],
        ...droppedByDowns(runDown),
        underMigrateLock: async <T>(work: () => Promise<T>) => {
          target.modules = [
            { name: "0001_init", reversible: true },
            { name: "0002_more", reversible: true },
          ];
          return work();
        },
      })
    );
    expect(
      runDown.mock.calls.map(
        c => (c as unknown as [unknown, { moduleName: string }])[1].moduleName
      )
    ).toEqual(["0002_more", "0001_init"]);
  });
});

describe("plugins install records the plugin installed", () => {
  it("once onInstall has returned, not before", async () => {
    const order: string[] = [];
    await runPluginInstallCommand(
      "@acme/fx",
      deps({
        runLifecycleHook: vi.fn(async () => {
          order.push("onInstall");
        }),
        recordLifecycle: vi.fn(async (_plugin, record) => {
          order.push(`record:${record.state}`);
        }),
      })
    );
    expect(order).toEqual(["onInstall", "record:installed"]);
  });

  it("not when onInstall fails", async () => {
    const recordLifecycle = vi.fn(async () => {});
    await expect(
      runPluginInstallCommand(
        "@acme/fx",
        deps({
          runLifecycleHook: vi.fn(async () => {
            throw new Error("hook failed");
          }),
          recordLifecycle,
        })
      )
    ).rejects.toThrow("hook failed");
    expect(recordLifecycle).not.toHaveBeenCalled();
  });
});

describe("plugins install over a dependency its install never recorded", () => {
  const dependent: LifecyclePlugin = { ...plugin, requires: ["@acme/core"] };
  const core = (declaredModules: string[]): LifecyclePlugin => ({
    ...plugin,
    name: "@acme/core",
    declaredModules,
    modules: [],
  });
  const onlyFx = vi.fn(
    async () => new Map([["@acme/fx", { state: "installed" as const }]])
  );

  it("refuses one whose modules a plain migrate applied", async () => {
    // Its tables are there and its onInstall never ran.
    const applyMigrations = vi.fn(async () => {});
    await expect(
      runPluginInstallCommand(
        "@acme/fx",
        deps({
          plugins: [dependent, core(["0001_core"])],
          readAppliedModules: vi.fn(
            async () => new Set(["plugin:@acme/core/0001_core"])
          ),
          readLifecycle: onlyFx,
          applyMigrations,
        })
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_DEPENDENCY_NOT_INSTALLED",
      publicMessage: expect.stringContaining("has not run on this database"),
    });
    expect(applyMigrations).not.toHaveBeenCalled();
  });

  it("refuses one that owns no schema and was never installed", async () => {
    // No module and no owner row: nothing but the record can show it.
    await expect(
      runPluginInstallCommand(
        "@acme/fx",
        deps({ plugins: [dependent, core([])], readLifecycle: onlyFx })
      )
    ).rejects.toMatchObject({ code: "PLUGIN_DEPENDENCY_NOT_INSTALLED" });
  });

  it("refuses one whose uninstall began", async () => {
    await expect(
      runPluginInstallCommand(
        "@acme/fx",
        deps({
          plugins: [dependent, core([])],
          readLifecycle: vi.fn(
            async () =>
              new Map([
                [
                  "@acme/core",
                  { state: "uninstalling" as const, keepData: false },
                ],
              ])
          ),
        })
      )
    ).rejects.toMatchObject({
      publicMessage: expect.stringContaining("did not finish"),
    });
  });

  it("proceeds once its install is recorded", async () => {
    // The control: the same dependency, recorded installed.
    const applyMigrations = vi.fn(async () => {});
    await runPluginInstallCommand(
      "@acme/fx",
      deps({ plugins: [dependent, core([])], applyMigrations })
    );
    expect(applyMigrations).toHaveBeenCalledWith(dependent);
  });
});

describe("plugins uninstall records how far it got", () => {
  const record = () => {
    const order: string[] = [];
    const recordLifecycle = vi.fn(
      async (_plugin: LifecyclePlugin, value: { state: string }) => {
        order.push(
          "keepData" in value
            ? `record:${value.state}:${String(value.keepData)}`
            : `record:${value.state}`
        );
      }
    );
    return { order, recordLifecycle };
  };

  it("records it begun before the hook and finished after the DOWNs", async () => {
    const { order, recordLifecycle } = record();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        recordLifecycle,
        runLifecycleHook: vi.fn(
          async (
            _plugin: LifecyclePlugin,
            _hook: "onInstall" | "onUninstall",
            _opts: { keepData: boolean },
            beforeHook?: () => Promise<void>
          ) => {
            await beforeHook?.();
            order.push("onUninstall");
          }
        ),
        ...droppedByDowns(async () => {
          order.push("down");
          return 1;
        }),
      })
    );
    expect(order).toEqual([
      "record:uninstalling:false",
      "onUninstall",
      "down",
      "down",
      "record:uninstalled",
    ]);
  });

  it("leaves it recorded begun when a DOWN fails part way", async () => {
    const { order, recordLifecycle } = record();
    let downs = 0;
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        deps({
          recordLifecycle,
          runDown: vi.fn(async () => {
            downs += 1;
            if (downs === 2) throw new Error("connection lost");
            return 1;
          }),
        })
      )
    ).rejects.toThrow("connection lost");
    expect(order).toEqual(["record:uninstalling:false"]);
  });

  it("records an uninstall keeping data as orphaned", async () => {
    const { order, recordLifecycle } = record();
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: true, yes: false },
      deps({ recordLifecycle })
    );
    expect(order).toEqual(["record:uninstalling:true", "record:orphaned"]);
  });
});

describe("plugins uninstall run again after it stopped part way", () => {
  const begun = (keepData: boolean) =>
    vi.fn(
      async () =>
        new Map([["@acme/fx", { state: "uninstalling" as const, keepData }]])
    );

  it("refuses the other --keep-data setting before anything runs", async () => {
    const runLifecycleHook = vi.fn(async () => {});
    const underMigrateLock = vi.fn(<T>(work: () => Promise<T>) => work());
    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: true, yes: false },
        deps({
          readLifecycle: begun(false),
          runLifecycleHook,
          underMigrateLock: underMigrateLock as never,
        })
      )
    ).rejects.toMatchObject({
      code: "PLUGIN_UNINSTALL_UNFINISHED",
      publicMessage: expect.stringContaining("without --keep-data"),
    });
    expect(underMigrateLock).not.toHaveBeenCalled();
    expect(runLifecycleHook).not.toHaveBeenCalled();
  });

  it("finishes when run the way it was begun", async () => {
    const recordLifecycle = vi.fn(async () => {});
    await runPluginUninstallCommand(
      "@acme/fx",
      { keepData: false, yes: false, consent: EVERY_DELETION },
      deps({
        readLifecycle: begun(false),
        recordLifecycle,
        ...droppedByDowns(),
      })
    );
    expect(recordLifecycle).toHaveBeenLastCalledWith(plugin, {
      state: "uninstalled",
    });
  });
});

/**
 * Nothing of a plugin switched off in the config runs, so an install of it
 * applies its modules and runs no hook and records nothing; an uninstall, whose
 * record would describe a hook that did not run, is refused before anything
 * changes.
 */
describe("a plugin switched off in the config", () => {
  const disabled: LifecyclePlugin = { ...plugin, enabled: false };
  const watched = (over: Partial<PluginLifecycleDeps> = {}) => {
    const lines: string[] = [];
    const says = (line: string) => void lines.push(line);
    return {
      lines,
      d: deps({
        plugins: [disabled],
        logger: { ...logger, info: says, warn: says, success: says } as never,
        ...over,
      }),
    };
  };

  it.each([
    [
      "by name",
      (d: PluginLifecycleDeps) => runPluginInstallCommand("@acme/fx", d),
    ],
    [
      "with every plugin",
      (d: PluginLifecycleDeps) => runPluginInstallAllCommand(d),
    ],
  ])(
    "has its modules applied by an install %s, with no hook run and nothing recorded",
    async (_how, install) => {
      const { lines, d } = watched();
      await install(d);
      expect(d.applyMigrations).toHaveBeenCalledExactlyOnceWith(disabled);
      expect(d.runLifecycleHook).not.toHaveBeenCalled();
      expect(d.recordLifecycle).not.toHaveBeenCalled();
      expect(lines).toEqual([
        '@acme/fx is switched off, so it is not installed. 2 migrations ran, so its tables are there. Once it is on, finish with "nextly plugins install @acme/fx".',
      ]);
    }
  );

  it.each([
    [
      "uninstalling",
      { state: "uninstalling", keepData: false },
      "its uninstall was begun",
    ],
    ["uninstalled", { state: "uninstalled" }, "it was uninstalled"],
    [
      "uninstalled with its data kept",
      { state: "orphaned" },
      "it was uninstalled, its data kept",
    ],
    [
      "taken out of the config before",
      { state: "removed-from-code" },
      "it was taken out of the config before",
    ],
  ] as const)(
    "is left as it is where it was %s, and nobody is asked about its deletions",
    async (_how, record, words) => {
      const { lines, d } = watched({
        readLifecycle: vi.fn(async () => new Map([[disabled.name, record]])),
        installDeletions: vi.fn(async () => [
          {
            label: "plugin:@acme/fx/0002_prune",
            text: "DELETE FROM fx__notes",
            deletions: [{ kind: "rows" as const, table: "fx__notes" }],
          },
        ]),
        interactive: false,
      });
      await runPluginInstallCommand("@acme/fx", d);
      await runPluginInstallAllCommand(d);
      expect(d.applyMigrations).not.toHaveBeenCalled();
      expect(lines[0]).toContain(`${words}: nothing was changed.`);
    }
  );

  it("installed before, has its newly declared access written as a repeat install writes it, with no hook and no second record", async () => {
    const { lines, d } = watched({
      readLifecycle: vi.fn(
        async () => new Map([[disabled.name, { state: "installed" as const }]])
      ),
    });
    await runPluginInstallCommand("@acme/fx", d);
    expect(d.applyMigrations).toHaveBeenCalledExactlyOnceWith(disabled);
    expect(d.recordLifecycle).toHaveBeenCalledExactlyOnceWith(
      disabled,
      { state: "installed" },
      { recordEvent: false }
    );
    expect(d.runLifecycleHook).not.toHaveBeenCalled();
    expect(lines).toEqual([
      "@acme/fx is installed, switched off: 2 migrations it was missing ran, and any access it newly declares is recorded. Switching it on needs no other step.",
    ]);
  });

  it("is planned by a dry run as the real run prepares it, with the consent its deletion needs", async () => {
    const d = deps({
      plugins: [disabled],
      installDeletions: vi.fn(async () => [
        {
          label: "plugin:@acme/fx/0002_prune",
          text: "DELETE FROM fx__notes",
          deletions: [{ kind: "rows" as const, table: "fx__notes" }],
        },
      ]),
    });
    for (const plan of [
      await previewPluginInstall("@acme/fx", d),
      await previewPluginInstallAll(d),
    ]) {
      expect(plan.refusals ?? []).toEqual([]);
      expect(plan.changes[0]).toEqual({
        action: "run",
        target: "plugin module plugin:@acme/fx/0002_prune",
      });
      expect(plan.changes).not.toContainEqual(
        expect.objectContaining({ action: "record" })
      );
      expect(plan.notes).toEqual([
        expect.stringContaining("--accept-data-loss=fx__notes"),
        expect.stringContaining(
          "@acme/fx is switched off, so it is not installed. 2 migrations would run"
        ),
      ]);
    }
    expect(d.applyMigrations).not.toHaveBeenCalled();
  });

  it("counts as installed for nobody: a plugin that needs it is still refused", async () => {
    const needing: LifecyclePlugin = {
      ...plugin,
      name: "@acme/gx",
      requires: [disabled.name],
    };
    const { d } = watched({ plugins: [disabled, needing] });
    await expect(runPluginInstallAllCommand(d)).rejects.toMatchObject({
      code: "PLUGIN_DEPENDENCY_NOT_INSTALLED",
    });
    // Settled before anything runs, the plugin switched off included.
    expect(d.applyMigrations).not.toHaveBeenCalled();
  });

  it("refuses to uninstall it, running no DOWN and recording nothing", async () => {
    const runDown = vi.fn(async () => 2);
    const recordLifecycle = vi.fn(async () => {});

    await expect(
      runPluginUninstallCommand(
        "@acme/fx",
        { keepData: false, yes: false, consent: EVERY_DELETION },
        deps({
          plugins: [disabled],
          recordLifecycle,
          ...droppedByDowns(runDown),
        })
      )
    ).rejects.toMatchObject({ code: "PLUGIN_DISABLED" });

    expect(runDown).not.toHaveBeenCalled();
    expect(recordLifecycle).not.toHaveBeenCalled();
  });
});

/*
 * `plugins install --all`: every configured plugin, in the order the config
 * loader resolved. The loader's sort is tested where it lives; what these pin
 * is that the run follows the order it is given, prepares a plugin switched
 * off in its place in it, and stops at the first failure.
 */
describe("plugins install --all", () => {
  const core: LifecyclePlugin = { ...plugin, name: "@acme/core" };
  const fx: LifecyclePlugin = { ...plugin, dependsOn: ["@acme/core"] };

  it("installs every configured plugin, in the order the loader resolved", async () => {
    const applied: string[] = [];
    await runPluginInstallAllCommand(
      deps({
        plugins: [core, fx],
        applyMigrations: vi.fn(async (p: LifecyclePlugin) => {
          applied.push(p.name);
        }),
      })
    );

    expect(applied).toEqual(["@acme/core", "@acme/fx"]);
  });

  it("installs a dependency and records it before its dependent, on a fresh database", async () => {
    // Nothing recorded at the start, as on a database no install has touched.
    // The dependent's install asks whether its dependency is installed, so it
    // succeeds only if the dependency was installed AND recorded first.
    const lifecycle = new Map<string, PluginLifecycleRecord>();
    const recorded: string[] = [];
    await runPluginInstallAllCommand(
      deps({
        plugins: [core, fx],
        readLifecycle: vi.fn(async () => new Map(lifecycle)),
        recordLifecycle: vi.fn(
          async (p: LifecyclePlugin, record: PluginLifecycleRecord) => {
            lifecycle.set(p.name, record);
            recorded.push(p.name);
          }
        ),
      })
    );

    expect(recorded).toEqual(["@acme/core", "@acme/fx"]);
    expect(lifecycle.get("@acme/fx")).toEqual({ state: "installed" });
  });

  it("prepares a plugin switched off in its place, and installs the rest", async () => {
    const applied: string[] = [];
    const recordLifecycle = vi.fn(async () => {});
    await runPluginInstallAllCommand(
      deps({
        plugins: [
          { ...core, enabled: false },
          { ...fx, dependsOn: [] },
        ],
        readLifecycle: vi.fn(async () => new Map()),
        recordLifecycle,
        applyMigrations: vi.fn(async (p: LifecyclePlugin) => {
          applied.push(p.name);
        }),
      })
    );

    expect(applied).toEqual(["@acme/core", "@acme/fx"]);
    expect(recordLifecycle).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "@acme/fx" }),
      { state: "installed" }
    );
  });

  it("stops at the first install that fails, before the plugins after it", async () => {
    const applied: string[] = [];
    await expect(
      runPluginInstallAllCommand(
        deps({
          plugins: [core, fx],
          applyMigrations: vi.fn(async (p: LifecyclePlugin) => {
            applied.push(p.name);
            if (p.name === "@acme/core") throw new Error("disk full");
          }),
        })
      )
    ).rejects.toThrow("disk full");

    expect(applied).toEqual(["@acme/core"]);
  });

  it("installs nothing, and says so, when no plugin is configured", async () => {
    const info = vi.fn();
    const applyMigrations = vi.fn(async () => {});
    await runPluginInstallAllCommand(
      deps({
        plugins: [],
        logger: { ...logger, info } as never,
        applyMigrations,
      })
    );

    expect(applyMigrations).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith("No plugins are configured.");
  });
});
