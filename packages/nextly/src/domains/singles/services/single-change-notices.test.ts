/**
 * `tellSingleChange` runs the handlers registered for the change's kind and
 * holds the event for the commit.
 *
 * The separating properties: a handler for another kind of change is never
 * run; a suspended plugin's handler is left out; unregistering takes away the
 * caller's own handler only; `onCall` counts exactly the handlers run; and the
 * event goes through the adapter's after-commit hold, so a change that never
 * commits emits nothing.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it } from "vitest";

import { getEventBus, resetEventBus } from "../../../events/event-bus";
import { SingleEvents } from "../../../events/event-names";
import {
  HookRegistry,
  setActiveHookRegistry,
} from "../../../hooks/hook-registry";
import type { SingleChange, SingleChangeRunner } from "../../../hooks/types";
import type { AfterCommitAdapter } from "../../../shared/lib/run-adapter-transaction";

import { tellSingleChange } from "./single-change-notices";

const TX = {} as TransactionContext;

/** An adapter that holds each effect until `commit`, as a transaction does. */
function holdingAdapter(): AfterCommitAdapter & {
  commit: () => Promise<void>;
} {
  const held: (() => unknown)[] = [];
  return {
    afterCommit: async effect => {
      held.push(effect);
    },
    commit: async () => {
      for (const effect of held.splice(0)) await effect();
    },
  };
}

/** A runner for one kind that records what it was handed. */
function recorder(
  kind: SingleChange["kind"],
  into: string[],
  name: string
): SingleChangeRunner {
  return {
    kind,
    inTransaction: async (change, tx) => {
      expect(tx).toBe(TX);
      into.push(`${name}:${change.kind}`);
    },
  };
}

afterEach(() => {
  setActiveHookRegistry(undefined);
  resetEventBus();
});

describe("tellSingleChange", () => {
  it("runs only the handlers of the change's kind, in order, and counts each", async () => {
    const registry = new HookRegistry();
    setActiveHookRegistry(registry);
    const ran: string[] = [];
    registry.registerSingleChange(recorder("created", ran, "a"), "plugin:a");
    registry.registerSingleChange(recorder("deleted", ran, "a"), "plugin:a");
    registry.registerSingleChange(recorder("created", ran, "b"), "plugin:b");
    let calls = 0;

    await tellSingleChange(
      { kind: "created", slug: "home" },
      TX,
      holdingAdapter(),
      () => {
        calls += 1;
      }
    );

    expect(ran).toEqual(["a:created", "b:created"]);
    expect(calls).toBe(2);
  });

  it("leaves out a suspended plugin's handler", async () => {
    const registry = new HookRegistry();
    setActiveHookRegistry(registry);
    const ran: string[] = [];
    registry.registerSingleChange(recorder("deleted", ran, "a"), "plugin:a");
    registry.registerSingleChange(recorder("deleted", ran, "b"), "plugin:b");
    registry.setSuspendedOwners(["plugin:a"]);

    await tellSingleChange(
      { kind: "deleted", slug: "home" },
      TX,
      holdingAdapter()
    );

    expect(ran).toEqual(["b:deleted"]);
  });

  it("unregistering takes away only the caller's own handler", async () => {
    const registry = new HookRegistry();
    setActiveHookRegistry(registry);
    const ran: string[] = [];
    const shared = recorder("renamed", ran, "x");
    registry.registerSingleChange(shared, "plugin:a");
    registry.registerSingleChange(shared, "plugin:b");

    registry.unregisterSingleChange(shared, "plugin:a");
    await tellSingleChange(
      {
        kind: "renamed",
        slug: { from: "home", to: "home" },
        label: { from: "Home", to: "Front" },
      },
      TX,
      holdingAdapter()
    );

    expect(ran).toEqual(["x:renamed"]);
    expect(registry.singleChangeEntries().map(e => e.owner)).toEqual([
      "plugin:b",
    ]);
  });

  it("emits the event only once the adapter commits, with its payload", async () => {
    setActiveHookRegistry(new HookRegistry());
    const heard: unknown[] = [];
    getEventBus().on(SingleEvents.Renamed, event => {
      heard.push(event.payload);
    });
    const adapter = holdingAdapter();

    await tellSingleChange(
      {
        kind: "renamed",
        slug: { from: "old", to: "new" },
        label: { from: "Old", to: "New" },
      },
      TX,
      adapter
    );
    expect(heard).toEqual([]);

    await adapter.commit();
    expect(heard).toEqual([
      { slug: { from: "old", to: "new" }, label: { from: "Old", to: "New" } },
    ]);
  });

  it("tells a first save with the Single's slug and its document's id", async () => {
    const registry = new HookRegistry();
    setActiveHookRegistry(registry);
    const ran: string[] = [];
    registry.registerSingleChange(recorder("firstSaved", ran, "a"), "plugin:a");
    registry.registerSingleChange(recorder("created", ran, "a"), "plugin:a");
    const heard: unknown[] = [];
    getEventBus().on(SingleEvents.FirstSaved, event => {
      heard.push(event.payload);
    });
    const adapter = holdingAdapter();

    await tellSingleChange(
      { kind: "firstSaved", slug: "home", id: "d1" },
      TX,
      adapter
    );
    await adapter.commit();

    expect(ran).toEqual(["a:firstSaved"]);
    expect(heard).toEqual([{ slug: "home", id: "d1" }]);
  });
});
